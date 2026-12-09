import type { Page } from '@playwright/test';
import { PLUGIN_ID } from '../obsidian/paths';

// Notes made through Obsidian, AI tasks turned on, and the prompt the plugin
// would hand the AI (AiTaskManager.prepareRun, which starts nothing).

export interface ObsidianVault {
  vault: {
    getAbstractFileByPath(path: string): unknown;
    createFolder(path: string): Promise<void>;
    create(path: string, data: string): Promise<unknown>;
    modify(file: unknown, data: string): Promise<void>;
  };
  metadataCache: { getCache(path: string): { frontmatter?: unknown } | null };
}

/** A note Obsidian reads frontmatter from: `---` first (after a byte order mark, which Obsidian drops), then LF or CRLF. */
const FRONTMATTER_START = /^\uFEFF?---\r?\n/;

/** Makes each note (and its folders) through Obsidian, and waits until Obsidian has indexed those with frontmatter. */
export async function writeNotes(page: Page, files: Array<[string, string]>): Promise<void> {
  await page.evaluate(async notes => {
    const app = window.app as unknown as ObsidianVault;
    for (const [file, content] of notes) {
      const parts = file.split('/').slice(0, -1);
      for (let depth = 1; depth <= parts.length; depth += 1) {
        const dir = parts.slice(0, depth).join('/');
        if (!app.vault.getAbstractFileByPath(dir)) await app.vault.createFolder(dir);
      }
      await app.vault.create(file, content);
    }
  }, files);
  await page.waitForFunction(paths => paths.every(p => {
    const app = window.app as unknown as ObsidianVault;
    return !!app.metadataCache.getCache(p)?.frontmatter;
  }), files.filter(([, content]) => FRONTMATTER_START.test(content)).map(([file]) => file));
}

/**
 * Goals on, AI tasks on in headless mode with a stand-in claude, and the
 * plugin's license stubbed active the way its own E2E does (tests/e2e/helpers/aiTask.ts),
 * so the plugin builds its AiTaskManager.
 */
export async function enableGoalsAndAiTasks(page: Page, claudePath: string): Promise<void> {
  await page.evaluate(async ([id, claude]) => {
    const plugin = window.app.plugins.plugins[id] as {
      settings: Record<string, unknown>;
      saveSettings(): Promise<void>;
      licenseManager: { isActive: () => boolean; state: unknown; listeners: Set<(state: unknown) => void> };
    };
    plugin.settings.goalFeatureEnabled = true;
    plugin.settings.goalsFolder = 'TaskChute/Goals';
    plugin.settings.aiTaskEnabled = true;
    plugin.settings.aiTaskRunMode = 'headless';
    plugin.settings.aiTaskClaudePath = claude;
    await plugin.saveSettings();
    const active = { status: 'active' };
    plugin.licenseManager.state = active;
    plugin.licenseManager.isActive = () => true;
    for (const listener of plugin.licenseManager.listeners) listener(active);
  }, [PLUGIN_ID, claudePath] as const);
  await page.waitForFunction(id => !!(window.app.plugins.plugins[id] as { aiTaskManager?: unknown }).aiTaskManager, PLUGIN_ID);
}

/** The first prompt the plugin would hand the AI for this task note. */
export async function pluginPrompt(page: Page, taskPath: string): Promise<string> {
  return page.evaluate(async ([id, file]) => {
    const plugin = window.app.plugins.plugins[id] as { aiTaskManager: { prepareRun(file: unknown): Promise<{ prompt: string }> } };
    const note = (window.app as unknown as ObsidianVault).vault.getAbstractFileByPath(file);
    return (await plugin.aiTaskManager.prepareRun(note)).prompt;
  }, [PLUGIN_ID, taskPath] as const);
}
