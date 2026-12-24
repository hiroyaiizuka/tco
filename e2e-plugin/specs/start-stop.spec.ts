import { statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '../fixtures';
import { addTask, enableDayComments, openLogModal, reopenTaskChute, rowState, showTask, todayKey } from '../helpers/taskchute';
import { dayComments, inboxLines, isTcoDevice, runningRecords, snapshotEntries } from '../helpers/vault-files';
import { PLUGIN_ID } from '../obsidian/paths';

// tco start / stop write running-task.json and tco's inbox, then touch the
// month's state file; the open view must reload and show the change.

test('the open row follows start and stop just after the plugin saves a day comment', async ({ obsidian, tco }) => {
  const { page, vaultDir } = obsidian;
  await enableDayComments(page);
  const task = await addTask(page, tco, 'Write report');
  const row = await showTask(page, task);
  const { version, log } = await page.evaluate(id => {
    const plugin = window.app.plugins.plugins[id] as { manifest: { version: string }; pathManager: { getLogDataPath(): string } };
    return { version: plugin.manifest.version, log: plugin.pathManager.getLogDataPath() };
  }, PLUGIN_ID);
  const month = join(vaultDir, log, `${task.date.slice(0, 7)}-state.json`);
  const text = 'Saved in TaskChute before starting';
  const button = page.locator('.taskchute-day-comments-button');
  const dayWindow = page.locator('.taskchute-day-comments-window');
  await button.click();
  const input = dayWindow.locator('.taskchute-day-comments-window__input textarea');
  await input.fill(text);
  await input.press('Enter');
  const comments = () => dayComments(vaultDir, task.date);
  await expect.poll(() => comments().map(c => c.text), { intervals: [20, 50, 100] }).toEqual([text]);
  const saved = comments();
  expect(saved[0].id).toBeTruthy();
  const savedAt = statSync(month).mtimeMs;
  const timing = (step: string) => console.log({ version, step, msSincePluginSave: Date.now() - savedAt, selfWriteHashActive: 'unobserved' });

  timing('start');
  const started = tco.json<{ instanceId: string }>('start', task.taskId);
  await expect.poll(() => rowState(row)).toBe('running');
  await expect(row).toHaveAttribute('data-instance-id', started.instanceId);
  expect(comments()).toEqual(saved);
  timing('stop');
  const stopped = tco.json<{ instanceId: string }>('stop', task.taskId);
  expect(stopped.instanceId).toBe(started.instanceId);
  await expect.poll(() => rowState(row)).toBe('done');
  await expect(row).toHaveAttribute('data-instance-id', started.instanceId);
  timing('done');
  expect(comments()).toEqual(saved);

  const listed = tco.json<{ dayComments: { id: string; text: string }[] }>('list', task.date);
  expect(listed.dayComments).toEqual([expect.objectContaining({ id: saved[0].id, text })]);
  await reopenTaskChute(page);
  await button.click();
  await expect(dayWindow.locator('.taskchute-comment-text')).toHaveText([text]);
  expect(comments()).toEqual(saved);
});

test('tco start turns the row running, on the instance tco recorded', async ({ obsidian, tco }) => {
  const { page, vaultDir } = obsidian;
  const task = await addTask(page, tco, 'Write report');
  const row = await showTask(page, task);

  const started = tco.json<{ instanceId: string; alreadyRunning: boolean }>('start', task.taskId);
  expect(started.alreadyRunning).toBe(false);

  await expect.poll(() => rowState(row)).toBe('running');
  await expect(row.locator('.play-stop-button.stop')).toBeVisible();
  // The elapsed time ticks.
  const timer = row.locator('.task-timer-display');
  await expect(timer).toHaveText(/^\d\d:\d\d:\d\d$/);
  const first = await timer.textContent();
  await expect.poll(() => timer.textContent()).not.toBe(first);

  // The plugin's restoreForDate adopts the record's instanceId for the row.
  await expect.poll(() => runningRecords(vaultDir).filter(record => record.taskPath === task.filePath)).toEqual([
    expect.objectContaining({ instanceId: started.instanceId, taskId: task.taskId }),
  ]);
  await expect(row).toHaveAttribute('data-instance-id', started.instanceId);
});

test('tco stop turns the row done with its duration, and the plugin folds the run into its log', async ({ obsidian, tco }) => {
  const { page, vaultDir } = obsidian;
  const task = await addTask(page, tco, 'Write report');
  const row = await showTask(page, task);
  const today = await todayKey(page);

  const started = tco.json<{ instanceId: string }>('start', task.taskId);
  await expect.poll(() => rowState(row)).toBe('running');
  const stopped = tco.json<{ instanceId: string; startTime: string; stopTime: string }>('stop', task.taskId);
  expect(stopped.instanceId).toBe(started.instanceId);

  await expect.poll(() => rowState(row)).toBe('done');
  await expect(row.locator('.task-duration')).toHaveText(/^\d\d:\d\d$/);
  await expect(row).toHaveAttribute('data-instance-id', started.instanceId);
  await expect.poll(() => runningRecords(vaultDir)).toEqual([]);

  // tco wrote one line to its own inbox; the plugin folded it into YYYY-MM-tasks.json.
  await expect.poll(() => inboxLines(vaultDir, today).filter(line => isTcoDevice(line.folder))).toEqual([expect.objectContaining({ op: 'upsert', payload: expect.objectContaining({ instanceId: started.instanceId }) })]);
  await expect.poll(() => snapshotEntries(vaultDir, today).filter(entry => entry.instanceId === started.instanceId)).toEqual([
    expect.objectContaining({ taskId: task.taskId, taskPath: task.filePath, startTime: stopped.startTime, stopTime: stopped.stopTime }),
  ]);

  // The log view lists the run on today.
  const log = await openLogModal(page);
  await expect(log.locator('.heatmap-detail-title', { hasText: task.name })).toBeVisible();
});
