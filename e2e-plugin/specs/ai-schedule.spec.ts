import { expect, test } from '../fixtures';
import { openTaskChute, reopenTaskChute, rowState, taskRow, todayKey } from '../helpers/taskchute';
import { runningRecords } from '../helpers/vault-files';

// The automatic run needs the plugin's Pro license, which CI has not: this
// checks that the plugin reads the time tco ai schedule writes (its metadata
// cache, which the automatic run's candidate finder reads) and that the board
// keeps the same row, now in the slot of the new time. Nothing is started.

test('tco ai schedule moves an AI task\'s time; Obsidian reads it and the board shows the same row in the new slot', async ({ obsidian, tco }) => {
  const { page, vaultDir } = obsidian;
  const today = await todayKey(page);
  const added = tco.json<{ taskId: string; filePath: string; date: string }>(
    'add', 'Scheduled digest', '--ai', '--time', '09:00', '--prompt', 'Summarize the inbox',
  );
  expect(added.date, 'tco and Obsidian agree on today').toBe(today);

  await openTaskChute(page);
  const row = taskRow(page, added.filePath);
  await expect(row).toBeVisible();
  await expect(row).toHaveAttribute('data-slot', '8:00-12:00');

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

  // The open view draws from the files when it reloads; reopen it to see what the plugin now lists.
  await reopenTaskChute(page);
  const moved = taskRow(page, added.filePath);
  await expect(moved).toBeVisible();
  await expect(moved).toHaveAttribute('data-slot', '16:00-0:00');
  await expect(page.locator(`.taskchute-view-root .task-item[data-task-path="${added.filePath}"]`)).toHaveCount(1);
  await expect.poll(() => rowState(moved)).toBe('idle');

  const listed = tco.json<{ tasks: Array<{ taskId: string; slotKey: string; scheduledTime: string; state: string }> }>('list').tasks;
  expect(listed).toContainEqual(expect.objectContaining({ taskId: added.taskId, slotKey: '16:00-0:00', scheduledTime: '23:59', state: 'idle' }));
  expect(runningRecords(vaultDir)).toEqual([]);
});
