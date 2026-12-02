import type { Locator, Page } from '@playwright/test';
import { expect, type Tco } from '../fixtures';
import { PLUGIN_ID } from '../obsidian/paths';

// Driving the TaskChute view the way a user sees it. Selectors follow the
// plugin's own E2E (taskchute-for-obsidian tests/e2e/helpers/aiTask.ts).

export async function openTaskChute(page: Page): Promise<void> {
  await page.evaluate(id => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-taskchute-view`);
  await page.locator('.taskchute-view-root').waitFor();
}

/** Close and reopen the view, so it draws from the files again. */
export async function reopenTaskChute(page: Page): Promise<void> {
  await page.evaluate(() => window.app.workspace.detachLeavesOfType('taskchute-view'));
  await openTaskChute(page);
}

/** The row of the task note at `taskPath` (the first instance, if several). */
export function taskRow(page: Page, taskPath: string): Locator {
  return page.locator(`.taskchute-view-root .task-item[data-task-path="${taskPath}"]`).first();
}

export type RowState = 'idle' | 'running' | 'done' | 'missing';

/** A row's state from its play/stop button, as the user sees it. */
export async function rowState(row: Locator): Promise<RowState> {
  if ((await row.count()) === 0) return 'missing';
  if (await row.evaluate(el => el.classList.contains('completed'))) return 'done';
  const running = await row.locator('.play-stop-button').evaluate(el => el.classList.contains('stop'));
  return running ? 'running' : 'idle';
}

/** Today in the Obsidian process' local time, as the plugin keys days. */
export async function todayKey(page: Page): Promise<string> {
  return page.evaluate(() => {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  });
}

export interface AddedTask {
  taskId: string;
  name: string;
  filePath: string;
  date: string;
}

/**
 * `tco add <name>` for today, then wait until Obsidian has indexed the note
 * (the view lists a task only once its frontmatter is in the metadata cache).
 */
export async function addTask(page: Page, tco: Tco, name: string): Promise<AddedTask> {
  const today = await todayKey(page);
  const added = tco.json<AddedTask & { success: boolean }>('add', name);
  expect(added.date, 'tco and Obsidian agree on today').toBe(today);
  await page.waitForFunction(p => {
    const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: unknown } | null } };
    return !!app.metadataCache.getCache(p)?.frontmatter;
  }, added.filePath);
  return added;
}

/** A row of the view that shows `task`, after opening the view. */
export async function showTask(page: Page, task: AddedTask): Promise<Locator> {
  await openTaskChute(page);
  const row = taskRow(page, task.filePath);
  await expect(row).toBeVisible();
  await expect.poll(() => rowState(row)).toBe('idle');
  return row;
}

/** Turns on the day's comments button (off by default) the way the settings toggle does. */
export async function enableDayComments(page: Page): Promise<void> {
  await page.evaluate(async id => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> };
    plugin.settings.dayCommentsEnabled = true;
    await plugin.saveSettings();
  }, PLUGIN_ID);
}

/** The log (heatmap) modal, from the view's navigation; it selects today on open. */
export async function openLogModal(page: Page): Promise<Locator> {
  await page.locator('.navigation-nav-item[data-section="log"]').dispatchEvent('click');
  const modal = page.locator('.taskchute-log-modal');
  await expect(modal).toBeVisible();
  return modal;
}

/** The completion (comment) modal a done row's 💬 opens. */
export async function openCompletionModal(row: Locator): Promise<Locator> {
  await row.locator('.comment-button').click();
  const modal = row.page().locator('.taskchute-comment-modal');
  await expect(modal).toBeVisible();
  return modal;
}

/** What the completion modal shows: the note and the two star ratings (focus first, then energy). */
export async function readCompletionModal(modal: Locator): Promise<{ comment: string; focus: string | null; energy: string | null }> {
  const ratings = modal.locator('.star-rating');
  await expect(ratings).toHaveCount(2);
  return {
    comment: await modal.locator('.taskchute-comment-setting textarea').inputValue(),
    focus: await ratings.nth(0).getAttribute('data-rating'),
    energy: await ratings.nth(1).getAttribute('data-rating'),
  };
}
