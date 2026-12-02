import { expect, test } from '../fixtures';
import { addTask, rowState, showTask, todayKey } from '../helpers/taskchute';
import { type RunningRecord, inboxLines, isTcoDevice, localTime, runningRecords, snapshotEntries } from '../helpers/vault-files';

// A timer started on one side and stopped on the other.

test('started in Obsidian, stopped by tco: done, logged from the time Obsidian started it', async ({ obsidian, tco }) => {
  const { page, vaultDir } = obsidian;
  const task = await addTask(page, tco, 'Write report');
  const row = await showTask(page, task);
  const today = await todayKey(page);

  await row.locator('.play-stop-button').click();
  await expect.poll(() => rowState(row)).toBe('running');
  let found: RunningRecord | undefined;
  await expect.poll(() => (found = runningRecords(vaultDir).find(candidate => candidate.taskPath === task.filePath))).toBeTruthy();
  if (!found) throw new Error('unreachable: polled until the record was there');
  const { instanceId, startTime } = found;
  const startedAt = localTime(startTime);

  const stopped = tco.json<{ instanceId: string; startTime: string }>('stop', task.taskId);
  expect(stopped).toMatchObject({ startTime: startedAt, instanceId });

  await expect.poll(() => rowState(row)).toBe('done');
  await expect.poll(() => runningRecords(vaultDir)).toEqual([]);
  await expect.poll(() => snapshotEntries(vaultDir, today).filter(entry => entry.instanceId === instanceId)).toEqual([
    expect.objectContaining({ taskPath: task.filePath, startTime: startedAt }),
  ]);
});

test('started by tco, stopped in Obsidian: done, logged by the plugin from tco\'s record', async ({ obsidian, tco }) => {
  const { page, vaultDir } = obsidian;
  const task = await addTask(page, tco, 'Write report');
  const row = await showTask(page, task);
  const today = await todayKey(page);

  const started = tco.json<{ instanceId: string; startTime: string }>('start', task.taskId);
  await expect.poll(() => rowState(row)).toBe('running');
  await row.locator('.play-stop-button').click();
  await expect.poll(() => rowState(row)).toBe('done');

  await expect.poll(() => runningRecords(vaultDir)).toEqual([]);
  const lines = () => inboxLines(vaultDir, today).filter(line => line.payload?.instanceId === started.instanceId);
  // The plugin's own device wrote the run; tco wrote nothing.
  await expect.poll(() => lines().filter(line => !isTcoDevice(line.folder))).toEqual([
    expect.objectContaining({ op: 'upsert', payload: expect.objectContaining({ taskPath: task.filePath, startTime: started.startTime }) }),
  ]);
  await expect.poll(() => lines().filter(line => isTcoDevice(line.folder))).toEqual([]);
  await expect.poll(() => snapshotEntries(vaultDir, today).filter(entry => entry.instanceId === started.instanceId)).toEqual([
    expect.objectContaining({ taskPath: task.filePath, startTime: started.startTime }),
  ]);
});
