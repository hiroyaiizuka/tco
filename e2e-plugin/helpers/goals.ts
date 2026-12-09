import type { Page } from '@playwright/test';
import { expect } from '../fixtures';
import { PLUGIN_ID } from '../obsidian/paths';

// Goals through the plugin's own UI and Obsidian's metadata cache.

/** Turns the goal feature on with goals in TaskChute/Goals, as the settings tab does. */
export async function enableGoals(page: Page): Promise<void> {
  await page.evaluate(async id => {
    const plugin = window.app.plugins.plugins[id] as {
      settings: Record<string, unknown>;
      saveSettings(): Promise<void>;
    };
    plugin.settings.goalFeatureEnabled = true;
    plugin.settings.goalsFolder = 'TaskChute/Goals';
    await plugin.saveSettings();
  }, PLUGIN_ID);
}

/** Resolves once Obsidian has the note's frontmatter in its metadata cache. */
export async function waitForIndexed(page: Page, filePath: string): Promise<void> {
  await page.waitForFunction(p => {
    const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: unknown } | null } };
    return !!app.metadataCache.getCache(p)?.frontmatter;
  }, filePath);
}

/** A goal made with the plugin's "Create goal" command and modal; returns its note's path. */
export async function createGoalViaModal(
  page: Page,
  input: { name: string; parentPath?: string; due?: string },
): Promise<string> {
  await page.evaluate(id => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:create-goal`);
  const modal = page.locator('.goal-form-modal');
  await expect(modal).toBeVisible();
  await modal.locator('.goal-form-name').fill(input.name);
  if (input.parentPath) {
    await modal.locator('.goal-form-parent').selectOption(input.parentPath);
  }
  if (input.due) {
    await modal.locator('.goal-form-due').fill(input.due);
  }
  await modal.locator('button.form-button.create').click();
  await expect(modal).toBeHidden();

  const expectedPath = `TaskChute/Goals/Goal - ${input.name}.md`;
  await waitForIndexed(page, expectedPath);
  return expectedPath;
}

/** Opens the plugin's goal tree view. */
export async function openGoalTree(page: Page): Promise<void> {
  await page.evaluate(id => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-goal-tree`);
  await expect(page.locator('.goal-tree-view')).toBeVisible();
}
