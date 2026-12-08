import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '../fixtures';
import { addTask, rowState, showTask, todayKey } from '../helpers/taskchute';
import { inboxLines, isTcoDevice, runningRecords, snapshotEntries } from '../helpers/vault-files';

// LEV-493: a brand-new vault gets plural folders (TaskChute/Tasks, TaskChute/Logs)
// from the plugin; tco must read and write those same folders so tasks and runs
// appear on the plugin's screen, without creating singular folders.

test.use({ vaultSeed: 'fresh' });

test('in a new vault with plural folders, tco add / start / stop show on the plugin view', async ({ obsidian, tco }) => {
  const { page, vaultDir } = obsidian;
  const today = await todayKey(page);

  // The plugin sets up plural folders on a fresh vault once layout is ready.
  await expect.poll(() => fs.existsSync(path.join(vaultDir, 'TaskChute', 'Tasks'))).toBe(true);
  await expect.poll(() => fs.existsSync(path.join(vaultDir, 'TaskChute', 'Logs'))).toBe(true);

  const task = await addTask(page, tco, 'Plural vault task');
  expect(task.filePath).toBe('TaskChute/Tasks/Plural vault task.md');
  expect(fs.existsSync(path.join(vaultDir, 'TaskChute', 'Tasks', 'Plural vault task.md'))).toBe(true);
  expect(fs.existsSync(path.join(vaultDir, 'TaskChute', 'Task'))).toBe(false);
  expect(tco.json<{ plugin: { taskFolder: { path: string }; logDataPath: { path: string } } }>('doctor').plugin).toMatchObject({
    taskFolder: { path: 'TaskChute/Tasks' },
    logDataPath: { path: 'TaskChute/Logs' },
  });

  const row = await showTask(page, task);
  await expect(row).toContainText('Plural vault task');

  const started = tco.json<{ instanceId: string }>('start', task.taskId);
  await expect.poll(() => rowState(row)).toBe('running');
  await expect.poll(() => runningRecords(vaultDir).filter(record => record.taskPath === task.filePath)).toEqual([
    expect.objectContaining({ instanceId: started.instanceId, taskId: task.taskId }),
  ]);
  expect(fs.existsSync(path.join(vaultDir, 'TaskChute', 'Logs', 'running-task.json'))).toBe(true);
  expect(fs.existsSync(path.join(vaultDir, 'TaskChute', 'Log'))).toBe(false);

  const stopped = tco.json<{ instanceId: string; startTime: string; stopTime: string }>('stop', task.taskId);
  expect(stopped.instanceId).toBe(started.instanceId);
  await expect.poll(() => rowState(row)).toBe('done');
  await expect.poll(() => runningRecords(vaultDir)).toEqual([]);

  await expect.poll(() => inboxLines(vaultDir, today).filter(line => isTcoDevice(line.folder))).toEqual([
    expect.objectContaining({ op: 'upsert', payload: expect.objectContaining({ instanceId: started.instanceId }) }),
  ]);
  await expect.poll(() => snapshotEntries(vaultDir, today).filter(entry => entry.instanceId === started.instanceId)).toEqual([
    expect.objectContaining({ taskId: task.taskId, taskPath: task.filePath, startTime: stopped.startTime, stopTime: stopped.stopTime }),
  ]);
  expect(fs.existsSync(path.join(vaultDir, 'TaskChute', 'Task'))).toBe(false);
  expect(fs.existsSync(path.join(vaultDir, 'TaskChute', 'Log'))).toBe(false);
});
