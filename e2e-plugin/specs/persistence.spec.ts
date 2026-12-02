import { expect, test } from '../fixtures';
import { addTask, reopenTaskChute, rowState, showTask, taskRow, todayKey } from '../helpers/taskchute';
import { dayComments, runningRecords, snapshotEntries } from '../helpers/vault-files';

// Everything at once on one vault: once the plugin has reloaded and folded the
// logs, nothing tco or Obsidian wrote is gone, on screen, in the files, or in tco list.

test('after tco and Obsidian both start, stop and comment, every run and comment is kept', async ({ obsidian, tco }) => {
  const { page, vaultDir } = obsidian;
  const today = await todayKey(page);
  const byTco = await addTask(page, tco, 'Write report');
  const byObsidian = await addTask(page, tco, 'Answer mail');
  const handedOver = await addTask(page, tco, 'Weekly review');
  const row = await showTask(page, byTco);
  const rowOf = (path: string) => taskRow(page, path);

  // tco all the way: start, comment while running, stop with a review, review again.
  const started = tco.json<{ instanceId: string }>('start', byTco.taskId);
  await expect.poll(() => rowState(row)).toBe('running');
  tco.json('comment', byTco.taskId, 'Outline done');
  tco.json('stop', byTco.taskId, '--comment', 'Went well', '--focus', '4', '--energy', '3');
  await expect.poll(() => rowState(row)).toBe('done');
  tco.json('review', byTco.taskId, '--comment', 'Went better than planned');

  // Obsidian all the way.
  await rowOf(byObsidian.filePath).locator('.play-stop-button').click();
  await expect.poll(() => rowState(rowOf(byObsidian.filePath))).toBe('running');
  await rowOf(byObsidian.filePath).locator('.play-stop-button').click();
  await expect.poll(() => rowState(rowOf(byObsidian.filePath))).toBe('done');

  // Started in Obsidian, stopped by tco.
  await rowOf(handedOver.filePath).locator('.play-stop-button').click();
  await expect.poll(() => rowState(rowOf(handedOver.filePath))).toBe('running');
  tco.json('stop', handedOver.taskId);
  await expect.poll(() => rowState(rowOf(handedOver.filePath))).toBe('done');

  tco.json('comment', '--day', 'Finish the draft before lunch');

  // A fresh load of the view folds every inbox into the snapshot.
  await reopenTaskChute(page);
  for (const task of [byTco, byObsidian, handedOver]) {
    await expect.poll(() => rowState(rowOf(task.filePath)), task.name).toBe('done');
  }
  await expect.poll(() => runningRecords(vaultDir)).toEqual([]);

  await expect.poll(() => snapshotEntries(vaultDir, today).map(entry => entry.taskPath).sort()).toEqual(
    [byTco.filePath, byObsidian.filePath, handedOver.filePath].sort(),
  );
  await expect.poll(() => snapshotEntries(vaultDir, today).find(entry => entry.instanceId === started.instanceId)).toMatchObject({
    executionComment: 'Went better than planned', focusLevel: 4, energyLevel: 3,
  });
  await expect.poll(() => dayComments(vaultDir, today).map(comment => [comment.text, comment.instanceId ?? null])).toEqual([
    ['Outline done', started.instanceId],
    ['Finish the draft before lunch', null],
  ]);

  // tco reads the folded log the same way.
  const listed = tco.json<{ tasks: Array<{ taskId: string; state: string; executionComment?: string }>; dayComments: Array<{ text: string }> }>('list');
  expect(Object.fromEntries(listed.tasks.filter(t => [byTco, byObsidian, handedOver].some(task => task.taskId === t.taskId)).map(t => [t.taskId, t.state]))).toEqual({
    [byTco.taskId]: 'done', [byObsidian.taskId]: 'done', [handedOver.taskId]: 'done',
  });
  expect(listed.tasks.find(t => t.taskId === byTco.taskId)?.executionComment).toBe('Went better than planned');
  expect(listed.dayComments.map(comment => comment.text)).toEqual(['Finish the draft before lunch']);
});
