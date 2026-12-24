import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '../fixtures';
import { addTask, reopenTaskChute, rowState, showTask, taskRow } from '../helpers/taskchute';
import { runningRecords } from '../helpers/vault-files';

// The board hides a one-off task's row by its instanceId alone, and ▶ gives the run the plugin's own id
// (`<path>_<date>_base`). tco delete must name that id in the day's state (LEV-711), and only once the row
// is not running, or its timer would be left (LEV-736).

test('a one-off task started in Obsidian leaves the board with tco delete, keeps its note, and comes back with tco restore', async ({ obsidian, tco }) => {
  const { page, vaultDir } = obsidian;
  const task = await addTask(page, tco, 'Write report');
  const row = await showTask(page, task);
  const listed = () => tco.json<{ tasks: Array<{ taskId: string }> }>('list').tasks.map(listedTask => listedTask.taskId);

  await row.locator('.play-stop-button').click();
  await expect.poll(() => rowState(row)).toBe('running');
  await expect.poll(() => runningRecords(vaultDir)).toHaveLength(1);

  const refused = tco.run('delete', task.taskId, '--json');
  expect(refused.status).toBe(1);
  expect(JSON.parse(refused.stdout)).toMatchObject({ success: false, code: 'conflict' });
  expect(runningRecords(vaultDir)).toHaveLength(1);

  tco.json('stop', task.taskId);
  await expect.poll(() => rowState(row)).toBe('done');

  tco.json('delete', task.taskId);

  await expect(taskRow(page, task.filePath)).toHaveCount(0);
  // Still gone after the view loads the files again, and gone from tco list.
  await reopenTaskChute(page);
  await expect(taskRow(page, task.filePath)).toHaveCount(0);
  expect(listed()).not.toContain(task.taskId);
  expect(fs.existsSync(path.join(vaultDir, task.filePath))).toBe(true);

  tco.json('restore', task.taskId);

  await expect.poll(() => rowState(taskRow(page, task.filePath))).toBe('done');
  expect(listed()).toContain(task.taskId);
});
