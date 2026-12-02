import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { openTaskChute, reopenTaskChute, rowState, taskRow, todayKey } from '../helpers/taskchute';
import { runningRecords } from '../helpers/vault-files';

// The automatic run needs the plugin's Pro license, which CI has not: this
// checks that the plugin reads the time tco ai schedule writes, both in
// Obsidian's metadata cache (what the candidate finder reads) and in the rows
// the view loads (what runDueAmbientAiTasks reads), and that the board keeps
// the same single row. Nothing is started. The row's slot is not a sign of the
// time: the plugin moves an idle row whose time has passed to the current slot.

/** The scheduled_time of each row the open view loaded for the note at `path`. */
async function loadedTimes(page: Page, path: string): Promise<unknown[]> {
  return page.evaluate(p => {
    const leaves = window.app.workspace.getLeavesOfType('taskchute-view') as Array<{
      view: { taskInstances?: Array<{ task?: { path?: string; frontmatter?: Record<string, unknown> } }> };
    }>;
    const instances = leaves[0]?.view.taskInstances ?? [];
    return instances.filter(i => i.task?.path === p).map(i => i.task?.frontmatter?.scheduled_time);
  }, path);
}

test('tco ai schedule changes an AI task\'s time; Obsidian and the view read it, and the board keeps the same row', async ({ obsidian, tco }) => {
  const { page, vaultDir } = obsidian;
  const today = await todayKey(page);
  const added = tco.json<{ taskId: string; filePath: string; date: string }>(
    'add', 'Scheduled digest', '--ai', '--time', '09:00', '--prompt', 'Summarize the inbox',
  );
  expect(added.date, 'tco and Obsidian agree on today').toBe(today);

  await openTaskChute(page);
  await expect(taskRow(page, added.filePath)).toBeVisible();
  expect(await loadedTimes(page, added.filePath)).toEqual(['09:00']);

  const scheduled = tco.json<{ date: string; scheduledTime: string; changed: boolean }>('ai', 'schedule', added.taskId, '--at', '23:59');
  expect(scheduled).toMatchObject({ date: today, scheduledTime: '23:59', changed: true });

  // What findAiTaskAmbientCandidates reads: metadataCache.getFileCache(file).frontmatter.
  const frontmatter = await page.waitForFunction(({ path, time }) => {
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(path: string): unknown };
      metadataCache: { getFileCache(file: unknown): { frontmatter?: Record<string, unknown> } | null };
    };
    const file = app.vault.getAbstractFileByPath(path);
    const cached = file ? app.metadataCache.getFileCache(file)?.frontmatter : undefined;
    return cached?.scheduled_time === time ? cached : null;
  }, { path: added.filePath, time: '23:59' }).then(handle => handle.jsonValue());
  expect(frontmatter).toMatchObject({ ai_task: true, scheduled_time: '23:59', target_date: today, taskId: added.taskId });

  // The open view draws from the files when it reloads (it does not watch frontmatter); reopen it.
  await reopenTaskChute(page);
  const row = taskRow(page, added.filePath);
  await expect(row).toBeVisible();
  await expect(page.locator(`.taskchute-view-root .task-item[data-task-path="${added.filePath}"]`)).toHaveCount(1);
  await expect.poll(() => rowState(row)).toBe('idle');
  expect(await loadedTimes(page, added.filePath)).toEqual(['23:59']);

  const listed = tco.json<{ tasks: Array<{ taskId: string; scheduledTime: string; state: string }> }>('list').tasks;
  expect(listed).toContainEqual(expect.objectContaining({ taskId: added.taskId, scheduledTime: '23:59', state: 'idle' }));
  expect(runningRecords(vaultDir)).toEqual([]);
});
