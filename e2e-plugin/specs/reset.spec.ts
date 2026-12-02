import { expect, test } from '../fixtures';
import { addTask, reopenTaskChute, rowState, showTask, taskRow, todayKey } from '../helpers/taskchute';
import { inboxLines, isTcoDevice, runningRecords, snapshotEntries } from '../helpers/vault-files';

// tco reset writes what the plugin's "Reset selected task" writes: a running
// row loses its running-task.json record, a done row gets a delete line in the
// inbox. Then it touches the state file so the open view reloads.

const stateOf = (tco: { json<T>(...args: string[]): T }, taskId: string) =>
  tco.json<{ tasks: Array<{ taskId: string; state: string }> }>('list').tasks.find(task => task.taskId === taskId)?.state;

test('tco reset turns a row tco stopped back to idle, and the plugin folds the run out of its log', async ({ obsidian, tco }) => {
  const { page, vaultDir } = obsidian;
  const task = await addTask(page, tco, 'Write report');
  const row = await showTask(page, task);
  const today = await todayKey(page);

  const started = tco.json<{ instanceId: string }>('start', task.taskId);
  await expect.poll(() => rowState(row)).toBe('running');
  tco.json('stop', task.taskId);
  await expect.poll(() => rowState(row)).toBe('done');
  const ofRun = () => snapshotEntries(vaultDir, today).filter(entry => entry.instanceId === started.instanceId);
  await expect.poll(ofRun).toHaveLength(1);

  const reset = tco.json<{ was: string; instanceId: string }>('reset', task.taskId);
  expect(reset).toMatchObject({ was: 'done', instanceId: started.instanceId });

  await expect.poll(() => rowState(row)).toBe('idle');
  await expect.poll(ofRun).toEqual([]);
  expect(inboxLines(vaultDir, today).filter(line => isTcoDevice(line.folder)).map(line => line.op)).toEqual(['upsert', 'delete']);

  // A fresh load reads the log again: the run stays gone, here and in tco list.
  await reopenTaskChute(page);
  await expect.poll(() => rowState(taskRow(page, task.filePath))).toBe('idle');
  expect(stateOf(tco, task.taskId)).toBe('idle');
});

test('tco reset stops a running row without logging it', async ({ obsidian, tco }) => {
  const { page, vaultDir } = obsidian;
  const task = await addTask(page, tco, 'Write report');
  const row = await showTask(page, task);
  const today = await todayKey(page);

  tco.json('start', task.taskId);
  await expect.poll(() => rowState(row)).toBe('running');

  expect(tco.json<{ was: string }>('reset', task.taskId).was).toBe('running');

  await expect.poll(() => rowState(row)).toBe('idle');
  await expect.poll(() => runningRecords(vaultDir)).toEqual([]);
  await reopenTaskChute(page);
  await expect.poll(() => rowState(taskRow(page, task.filePath))).toBe('idle');
  expect(snapshotEntries(vaultDir, today).filter(entry => entry.taskId === task.taskId)).toEqual([]);
});
