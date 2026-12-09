import type { Locator, Page } from '@playwright/test';
import { expect } from '../fixtures';
import { PLUGIN_ID } from '../obsidian/paths';

/** Opens a project's "Edit" dialog the way a person does: the project note active, then the command. */
export async function openProjectEditDialog(page: Page, projectPath: string): Promise<Locator> {
  await page.evaluate(async path => {
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(path: string): unknown };
      workspace: { getLeaf(newLeaf: boolean): { openFile(file: unknown): Promise<void> } };
    };
    await app.workspace.getLeaf(true).openFile(app.vault.getAbstractFileByPath(path));
  }, projectPath);
  expect(await page.evaluate(id => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:edit-project-ai-instructions`)).toBe(true);
  const modal = page.locator('.project-edit-modal');
  await expect(modal).toBeVisible();
  return modal;
}
