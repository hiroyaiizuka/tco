import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test, type Tco } from '../fixtures';
import { type AddedTask, reopenTaskChute, rowState, showTask, taskRow, todayKey } from '../helpers/taskchute';
import { runningRecords, snapshotEntries } from '../helpers/vault-files';

// LEV-474: `tco add --source --source-id` writes external_source / external_id
// at the end of the frontmatter. The plugin lists and runs the task like any
// other, and when Obsidian rewrites the frontmatter (as the plugin's
// ScheduledTimeModal does) the two values stay strings tco finds again.

interface Marked extends AddedTask {
  alreadyExists: boolean;
  scheduledTime?: string;
  externalSource: string;
  externalId: string;
}

/** `tco add <name> --source gcal --source-id <id>` for today; when it wrote a note, waits until Obsidian has indexed it. */
async function addMarked(page: Page, tco: Tco, name: string, id: string): Promise<Marked> {
  const today = await todayKey(page);
  const added = tco.json<Marked>('add', name, '--source', 'gcal', '--source-id', id);
  expect(added.date, 'tco and Obsidian agree on today').toBe(today);
  await page.waitForFunction(p => {
    const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: unknown } | null } };
    return !!app.metadataCache.getCache(p)?.frontmatter;
  }, added.filePath);
  return added;
}

/** The two marker values as Obsidian reads them, with their types. */
function markerInCache(page: Page, filePath: string): Promise<unknown> {
  return page.evaluate(p => {
    const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: Record<string, unknown> } | null } };
    const fm = app.metadataCache.getCache(p)?.frontmatter;
    return fm ? [fm.external_source, typeof fm.external_id, fm.external_id, fm.scheduled_time ?? null] : 'not indexed';
  }, filePath);
}

test('a task tco adds with --source / --source-id shows in today\'s list and runs with ▶ and ■', async ({ obsidian, tco }) => {
  const { page, vaultDir } = obsidian;
  const today = await todayKey(page);
  const added = await addMarked(page, tco, 'Standup', 'evt_20261214T010000Z');
  expect(added).toMatchObject({ alreadyExists: false, externalSource: 'gcal', externalId: 'evt_20261214T010000Z' });
  expect(await markerInCache(page, added.filePath)).toEqual(['gcal', 'string', 'evt_20261214T010000Z', null]);

  const row = await showTask(page, added);
  await row.locator('.play-stop-button').click();
  await expect.poll(() => rowState(row)).toBe('running');
  await expect.poll(() => runningRecords(vaultDir).map(record => record.taskPath)).toEqual([added.filePath]);
  await row.locator('.play-stop-button').click();
  await expect.poll(() => rowState(row)).toBe('done');
  await expect.poll(() => runningRecords(vaultDir)).toEqual([]);
  await expect.poll(() => snapshotEntries(vaultDir, today).map(entry => entry.taskPath)).toEqual([added.filePath]);

  // The same event again: tco answers with the task the plugin ran and writes nothing.
  const again = tco.json<Marked>('add', 'Standup', '--source', 'gcal', '--source-id', 'evt_20261214T010000Z');
  expect(again).toMatchObject({ alreadyExists: true, taskId: added.taskId, filePath: added.filePath });
  const shown = tco.json<{ externalSource: string; externalId: string; instances: Array<{ state: string }> }>('show', added.taskId);
  expect(shown).toMatchObject({ externalSource: 'gcal', externalId: 'evt_20261214T010000Z' });
  expect(shown.instances.map(instance => instance.state)).toEqual(['done']);
});

test('after Obsidian rewrites the frontmatter the marker is the same strings, and tco still finds each task', async ({ obsidian, tco }) => {
  const { page } = obsidian;
  // IDs a YAML writer would turn into a number, a date, a boolean or null unless it keeps the quotes, and IDs that
  // only YAML 1.1 reads as numbers (Obsidian writes them back without quotes).
  const ids = ['12345', '2026-12-14', 'true', 'null', '0x1F', 'evt: 1 #2', '123_456', '1_000', '0b101'];
  const added: Marked[] = [];
  for (const [i, id] of ids.entries()) added.push(await addMarked(page, tco, `Event ${i}`, id));

  // What the plugin's ScheduledTimeModal does to a note: processFrontMatter with setScheduledTime(preferNew).
  const rewritten = await page.evaluate(async paths => {
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(p: string): unknown; read(file: unknown): Promise<string> };
      fileManager: { processFrontMatter(file: unknown, fn: (fm: Record<string, unknown>) => void): Promise<void> };
    };
    const markerLines = (text: string) => text.split('\n').filter(line => line.startsWith('external_'));
    const result: Array<{ before: string[]; after: string[] }> = [];
    for (const p of paths) {
      const file = app.vault.getAbstractFileByPath(p);
      const before = markerLines(await app.vault.read(file));
      await app.fileManager.processFrontMatter(file, fm => {
        fm.scheduled_time = '11:00';
        delete fm['開始時刻'];
      });
      result.push({ before, after: markerLines(await app.vault.read(file)) });
    }
    return result;
  }, added.map(task => task.filePath));
  for (const [i, lines] of rewritten.entries()) {
    expect(lines.before, ids[i]).toHaveLength(2);
    expect(lines.after, ids[i]).toHaveLength(2);
  }

  for (const [i, task] of added.entries()) {
    await expect.poll(() => markerInCache(page, task.filePath), ids[i]).toEqual(['gcal', 'string', ids[i], '11:00']);
    const again = tco.json<Marked>('add', `Event ${i}`, '--source', 'gcal', '--source-id', ids[i]);
    expect(again, ids[i]).toMatchObject({ alreadyExists: true, taskId: task.taskId, scheduledTime: '11:00', externalId: ids[i] });
  }

  // The rewritten tasks are still on today's list.
  const row = await showTask(page, added[0]);
  await expect(row).toBeVisible();
});

test('a task whose target_date the plugin cleared stays on the day its note was made, and tco answers a re-import with it (LEV-516)', async ({ obsidian, tco }) => {
  const { page, vaultDir } = obsidian;
  const today = await todayKey(page);
  const added = await addMarked(page, tco, 'Review', 'evt_cleared');
  const notePath = path.join(vaultDir, added.filePath);

  // What Obsidian's adapter.stat calls ctime, the time shouldShowNonRoutineTask takes the day from: the birth time,
  // not Node's ctime (the last change to the inode, which a chmod moves on).
  const mode = fs.statSync(notePath).mode & 0o777;
  await new Promise(resolve => setTimeout(resolve, 50));
  fs.chmodSync(notePath, 0o600);
  fs.chmodSync(notePath, mode);
  const node = fs.statSync(notePath);
  expect(node.birthtimeMs, 'the file system keeps birth times').toBeGreaterThan(0);
  expect(Math.round(node.ctimeMs)).toBeGreaterThan(Math.round(node.birthtimeMs));
  const reported = await page.evaluate(p => {
    const app = window.app as unknown as { vault: { adapter: { stat(path: string): Promise<{ ctime: number; mtime: number } | null> } } };
    return app.vault.adapter.stat(p);
  }, added.filePath);
  expect(reported).toMatchObject({ ctime: Math.round(node.birthtimeMs), mtime: Math.round(node.mtimeMs) });

  // TaskScheduleController.clearTaskTargetDate, the plugin's "Clear destination".
  await page.evaluate(async p => {
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(p: string): unknown };
      fileManager: { processFrontMatter(file: unknown, fn: (fm: Record<string, unknown>) => void): Promise<void> };
    };
    await app.fileManager.processFrontMatter(app.vault.getAbstractFileByPath(p), fm => {
      if (fm.target_date) delete fm.target_date;
    });
  }, added.filePath);
  await expect.poll(() => fs.readFileSync(notePath, 'utf8').includes('target_date')).toBe(false);
  await page.waitForFunction(p => {
    const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: Record<string, unknown> } | null } };
    const fm = app.metadataCache.getCache(p)?.frontmatter;
    return !!fm && !('target_date' in fm);
  }, added.filePath);
  expect(fs.statSync(notePath).birthtimeMs, 'processFrontMatter writes the file in place').toBe(node.birthtimeMs);

  await reopenTaskChute(page);
  await expect(taskRow(page, added.filePath)).toBeVisible();

  const listed = tco.json<{ tasks: Array<{ taskId: string }> }>('list', today);
  expect(listed.tasks.map(task => task.taskId)).toContain(added.taskId);
  const note = fs.readFileSync(notePath);
  const names = fs.readdirSync(path.dirname(notePath)).sort();
  const again = tco.json<Marked>('add', 'Review', '--source', 'gcal', '--source-id', 'evt_cleared');
  expect(again).toMatchObject({ alreadyExists: true, taskId: added.taskId, filePath: added.filePath, date: today });
  expect(fs.readdirSync(path.dirname(notePath)).sort()).toEqual(names);
  expect(fs.readFileSync(notePath).equals(note)).toBe(true);
});
