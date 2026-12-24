import type { Page } from '@playwright/test';

export interface FolderVault {
  getAbstractFileByPath(path: string): object | null;
  createFolder(path: string): Promise<unknown>;
  adapter: { stat(path: string): Promise<{ type: string } | null> };
}

/**
 * Runs inside Obsidian (page.evaluate sends its source), so it may not use anything else in this file.
 * The plugin may make the same folder between the look and createFolder, which then fails: that is
 * fine once the folder is on disk and Obsidian lists it. Any other failure is thrown as it came.
 */
export async function makeFolders(
  dirs: string[],
  vault = (globalThis as unknown as { app: { vault: FolderVault } }).app.vault,
  listedWithinMs = 5000,
): Promise<void> {
  const isListed = (dir: string) => 'children' in (vault.getAbstractFileByPath(dir) ?? {});
  for (const dir of dirs) {
    if (isListed(dir)) continue;
    try {
      await vault.createFolder(dir);
    } catch (error) {
      if ((await vault.adapter.stat(dir))?.type !== 'folder') throw error;
      const deadline = Date.now() + listedWithinMs;
      while (!isListed(dir)) {
        if (Date.now() >= deadline) throw error;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    }
  }
}

/** Makes the folders that are not there yet, in the order given. */
export async function ensureFolders(page: Page, dirs: string[]): Promise<void> {
  await page.evaluate(makeFolders, dirs);
}
