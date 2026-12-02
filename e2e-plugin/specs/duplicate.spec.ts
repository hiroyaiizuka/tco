import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { addTask, rowState, showTask, todayKey } from '../helpers/taskchute';
import { runningRecords, snapshotEntries } from '../helpers/vault-files';

// tco duplicate adds an entry to the day's duplicatedInstances; the plugin
// watches the state file, reloads, and lists the duplicate as a row of its own.

function rowsOf(page: Page, taskPath: string): Locator {
  return page.locator(`.taskchute-view-root .task-item[data-task-path="${taskPath}"]`);
}

function rowById(page: Page, instanceId: string): Locator {
  return page.locator(`.taskchute-view-root .task-item[data-instance-id="${instanceId}"]`);
}

test('a duplicate made by tco shows as a second row that starts and stops in Obsidian', async ({ obsidian, tco }) => {
  const { page, vaultDir } = obsidian;
  const task = await addTask(page, tco, 'Write report');
  await showTask(page, task);
  const today = await todayKey(page);

  const duplicated = tco.json<{ instanceId: string }>('duplicate', task.taskId);

  const rows = rowsOf(page, task.filePath);
  await expect(rows).toHaveCount(2);
  // The order tco saved puts the duplicate right below the original.
  await expect(rows.nth(1)).toHaveAttribute('data-instance-id', duplicated.instanceId);
  await expect.poll(() => rowState(rows.nth(0))).toBe('idle');
  const duplicate = rowById(page, duplicated.instanceId);
  await expect.poll(() => rowState(duplicate)).toBe('idle');

  await duplicate.locator('.play-stop-button').click();
  await expect.poll(() => rowState(duplicate)).toBe('running');
  await expect.poll(() => runningRecords(vaultDir).map(record => record.instanceId)).toEqual([duplicated.instanceId]);

  await duplicate.locator('.play-stop-button').click();
  await expect.poll(() => rowState(duplicate)).toBe('done');
  await expect.poll(() => runningRecords(vaultDir)).toEqual([]);
  await expect.poll(() => snapshotEntries(vaultDir, today).map(entry => entry.instanceId)).toEqual([duplicated.instanceId]);
});

test('tco start / stop --instance run the duplicate\'s row, not the original\'s', async ({ obsidian, tco }) => {
  const { page, vaultDir } = obsidian;
  const task = await addTask(page, tco, 'Write report');
  await showTask(page, task);
  const today = await todayKey(page);

  const duplicated = tco.json<{ instanceId: string }>('duplicate', task.taskId);
  const duplicate = rowById(page, duplicated.instanceId);
  await expect.poll(() => rowState(duplicate)).toBe('idle');

  tco.json('start', task.taskId, '--instance', duplicated.instanceId);
  await expect.poll(() => rowState(duplicate)).toBe('running');
  await expect(rowsOf(page, task.filePath)).toHaveCount(2);
  await expect.poll(() => rowsOf(page, task.filePath).locator('.play-stop-button.stop').count()).toBe(1);

  const stopped = tco.json<{ instanceId: string; startTime: string; stopTime: string }>('stop', task.taskId, '--instance', duplicated.instanceId);
  await expect.poll(() => rowState(rowById(page, duplicated.instanceId))).toBe('done');
  await expect.poll(() => runningRecords(vaultDir)).toEqual([]);
  // The plugin folded tco's inbox line into its log under the duplicate's instanceId.
  await expect.poll(() => snapshotEntries(vaultDir, today).filter(entry => entry.instanceId === duplicated.instanceId)).toEqual([
    expect.objectContaining({ taskId: task.taskId, taskPath: task.filePath, startTime: stopped.startTime, stopTime: stopped.stopTime }),
  ]);
});
