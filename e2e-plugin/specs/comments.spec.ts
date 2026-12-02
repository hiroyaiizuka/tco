import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import {
  addTask,
  enableDayComments,
  openCompletionModal,
  readCompletionModal,
  reopenTaskChute,
  rowState,
  showTask,
  todayKey,
} from '../helpers/taskchute';
import { dayComments } from '../helpers/vault-files';

// tco comment / stop --comment / review against the plugin's comment UI.

test('tco comment on a running task shows under its 💬', async ({ obsidian, tco }) => {
  const { page, vaultDir } = obsidian;
  const task = await addTask(page, tco, 'Write report');
  const row = await showTask(page, task);
  const today = await todayKey(page);

  const started = tco.json<{ instanceId: string }>('start', task.taskId);
  await expect.poll(() => rowState(row)).toBe('running');
  tco.json('comment', task.taskId, 'Outline done');
  tco.json('comment', task.taskId, 'Asked for review');
  await expect.poll(() => dayComments(vaultDir, today).map(comment => [comment.text, comment.instanceId])).toEqual([
    ['Outline done', started.instanceId],
    ['Asked for review', started.instanceId],
  ]);

  const button = row.locator('.comment-button');
  await expect(button).toHaveClass(/\bactive\b/);
  await button.click();
  const popover = page.locator('.taskchute-task-comments-popover');
  await expect(popover.locator('.taskchute-comment-text')).toHaveText(['Outline done', 'Asked for review']);
});

const dayButton = (page: Page) => page.locator('.taskchute-day-comments-button');
const dayWindow = (page: Page) => page.locator('.taskchute-day-comments-window');

test('tco comment --day shows in the day\'s comments window', async ({ obsidian, tco }) => {
  const { page } = obsidian;
  await enableDayComments(page);
  await reopenTaskChute(page);
  await expect(dayButton(page)).toBeVisible();

  tco.json('comment', '--day', 'Finish the draft before lunch');

  // The view redraws when it picks up the state file, which may close an open window.
  await expect(async () => {
    if ((await dayWindow(page).count()) === 0) await dayButton(page).click();
    await expect(dayWindow(page).locator('.taskchute-comment-text')).toHaveText(['Finish the draft before lunch'], { timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
});

test('tco stop --comment and review show in the completion modal', async ({ obsidian, tco }) => {
  const { page } = obsidian;
  const task = await addTask(page, tco, 'Write report');
  const row = await showTask(page, task);

  tco.json('start', task.taskId);
  await expect.poll(() => rowState(row)).toBe('running');
  tco.json('stop', task.taskId, '--comment', 'Went well', '--focus', '4', '--energy', '3');
  await expect.poll(() => rowState(row)).toBe('done');
  await expect(row.locator('.comment-button')).toHaveClass(/\bactive\b/);

  const shown = async () => {
    const modal = await openCompletionModal(row);
    const seen = await readCompletionModal(modal);
    await modal.locator('.modal-button-container button.cancel').click();
    await expect(modal).toHaveCount(0);
    return seen;
  };
  expect(await shown()).toEqual({ comment: 'Went well', focus: '4', energy: '3' });

  tco.json('review', task.taskId, '--comment', 'Went better than planned');
  await expect.poll(shown).toEqual({ comment: 'Went better than planned', focus: '4', energy: '3' });
});
