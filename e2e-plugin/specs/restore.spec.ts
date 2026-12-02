import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '../fixtures';
import { addTask, reopenTaskChute, showTask, taskRow, todayKey } from '../helpers/taskchute';

// The plugin deletes a routine from one day by writing tombstones into the
// month's state file (deletedInstances and a path-level hiddenRoutines entry).
// tco restore stamps restoredAt on both; the plugin watches the file and
// merges the newer stamp, so the row comes back without a poke.

test('a routine deleted in Obsidian comes back on the board with tco restore', async ({ obsidian, tco }) => {
  const { page, vaultDir } = obsidian;
  const today = await todayKey(page);
  const task = await addTask(page, tco, 'Morning review');
  tco.json('routinize', task.taskId, '--type', 'daily', '--start', today);
  await page.waitForFunction(p => {
    const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: Record<string, unknown> } | null } };
    return app.metadataCache.getCache(p)?.frontmatter?.isRoutine === true;
  }, task.filePath);
  const row = await showTask(page, task);

  // Delete it the way a user does: the row's settings menu, then confirm.
  await row.locator('.settings-task-button').click();
  await page.locator('.task-settings-tooltip .tooltip-item', { hasText: 'Delete task' }).click();
  await page.locator('.modal-container .mod-warning').click();
  await expect(taskRow(page, task.filePath)).toHaveCount(0);
  // A routine's deletion is for the day only: the note stays.
  expect(fs.existsSync(path.join(vaultDir, task.filePath))).toBe(true);

  const restored = tco.json<{ restored: { deletedInstances: number; hiddenRoutines: number } }>('restore', task.taskId);
  expect(restored.restored).toEqual({ deletedInstances: 1, hiddenRoutines: 1 });

  await expect(taskRow(page, task.filePath)).toBeVisible();
  // Still there after the view loads the state file again, and in tco list.
  await reopenTaskChute(page);
  await expect(taskRow(page, task.filePath)).toBeVisible();
  const listed = tco.json<{ tasks: Array<{ taskId: string }> }>('list').tasks.map(listedTask => listedTask.taskId);
  expect(listed).toContain(task.taskId);
});
