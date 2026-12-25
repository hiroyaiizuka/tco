import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { openTaskChute, reopenTaskChute, rowState, taskRow, todayKey } from '../helpers/taskchute';

// LEV-477: tco add / edit task_actions (⚡) on real Obsidian + the TaskChute plugin.
// Both window.open and electron.shell.openExternal are stubbed before clicking ▶
// so no browser is ever launched on the runner.

async function waitForFrontmatter(
  page: Page,
  filePath: string,
  predicate: (fm: Record<string, unknown> | undefined) => boolean,
): Promise<Record<string, unknown> | undefined> {
  await expect.poll(async () => {
    const fm = await page.evaluate(p => {
      const app = window.app as unknown as {
        metadataCache: { getCache(file: string): { frontmatter?: Record<string, unknown> } | null };
      };
      return app.metadataCache.getCache(p)?.frontmatter;
    }, filePath);
    return predicate(fm);
  }).toBe(true);
  return page.evaluate(p => {
    const app = window.app as unknown as {
      metadataCache: { getCache(file: string): { frontmatter?: Record<string, unknown> } | null };
    };
    return app.metadataCache.getCache(p)?.frontmatter;
  }, filePath);
}

/** Stubs window.open and electron.shell.openExternal so no browser opens during the test. */
async function installUrlRecorders(page: Page): Promise<void> {
  await page.evaluate(() => {
    const opened: string[] = [];
    const external: string[] = [];
    (window as unknown as { __openedUrls: string[]; __externalUrls: string[] }).__openedUrls = opened;
    (window as unknown as { __openedUrls: string[]; __externalUrls: string[] }).__externalUrls = external;
    window.open = (url?: string | URL) => {
      opened.push(String(url));
      return null;
    };
    const electron = (window as unknown as { require: (id: string) => unknown }).require('electron') as {
      shell: { openExternal: (url: string) => Promise<void> };
    };
    electron.shell.openExternal = (url: string) => {
      external.push(url);
      return Promise.resolve();
    };
  });
}

async function readUrlRecorders(page: Page): Promise<{ opened: string[]; external: string[] }> {
  return page.evaluate(() => {
    const win = window as unknown as { __openedUrls: string[]; __externalUrls: string[] };
    return { opened: [...win.__openedUrls], external: [...win.__externalUrls] };
  });
}

async function clearUrlRecorders(page: Page): Promise<void> {
  await page.evaluate(() => {
    const win = window as unknown as { __openedUrls: string[]; __externalUrls: string[] };
    win.__openedUrls.length = 0;
    win.__externalUrls.length = 0;
  });
}

function extractTaskActionsBlock(raw: string): string {
  const match = raw.match(/^task_actions:\n(?:[ \t]+.*\n)*/m);
  return match ? match[0] : '';
}

test('tco add/edit task_actions renders ⚡ badge and modal, matches plugin YAML bytes, fires on ▶, and clears with --no-action', async ({
  obsidian,
  tco,
}) => {
  const { page, vaultDir } = obsidian;
  const today = await todayKey(page);

  const aiTask = tco.json<{ taskId: string; filePath: string; date: string }>(
    'add', 'Action Target AI', '--ai', '--prompt', 'Summarize notes',
  );
  expect(aiTask.date).toBe(today);

  const obsidianTask = tco.json<{ taskId: string; filePath: string; date: string }>(
    'add', 'Open In Obsidian Task', '--action-url', 'https://example.com/doc',
  );
  const browserAndAiTask = tco.json<{ taskId: string; filePath: string; date: string }>(
    'add', 'Open In Browser Task',
    '--action-url', 'https://zoom.us/j/123', '--open-in', 'browser',
    '--action-ai', aiTask.taskId,
  );
  const browserOnlyTask = tco.json<{ taskId: string; filePath: string; date: string }>(
    'add', 'Browser Only Comparison',
    '--action-url', 'https://zoom.us/j/123', '--open-in', 'browser',
  );
  const modalBaselineTask = tco.json<{ taskId: string; filePath: string; date: string }>(
    'add', 'Modal Save Comparison',
  );

  await waitForFrontmatter(page, aiTask.filePath, fm => fm?.ai_task === true);
  await waitForFrontmatter(page, obsidianTask.filePath, fm => Array.isArray(fm?.task_actions));
  await waitForFrontmatter(page, browserAndAiTask.filePath, fm => Array.isArray(fm?.task_actions));
  await waitForFrontmatter(page, browserOnlyTask.filePath, fm => Array.isArray(fm?.task_actions));
  await waitForFrontmatter(page, modalBaselineTask.filePath, fm => fm !== undefined);

  const tcoYamlBlock = extractTaskActionsBlock(
    fs.readFileSync(path.join(vaultDir, obsidianTask.filePath), 'utf8'),
  );
  const tcoMixedYamlBlock = extractTaskActionsBlock(
    fs.readFileSync(path.join(vaultDir, browserAndAiTask.filePath), 'utf8'),
  );
  const tcoBrowserOnlyBlock = extractTaskActionsBlock(
    fs.readFileSync(path.join(vaultDir, browserOnlyTask.filePath), 'utf8'),
  );
  expect(tcoYamlBlock).toContain('type: open_url');
  expect(tcoMixedYamlBlock).toContain('open_in: browser');
  expect(tcoMixedYamlBlock).toContain('type: run_ai_task');
  expect(tcoMixedYamlBlock).toContain(`taskId: ${aiTask.taskId}`);
  expect(tcoBrowserOnlyBlock).toContain('type: open_url');
  expect(tcoBrowserOnlyBlock).toContain('open_in: browser');

  await openTaskChute(page);

  // 1) Both tasks show the ⚡ badge and load accurately into .modal.task-actions-modal
  const obsidianRow = taskRow(page, obsidianTask.filePath);
  const browserRow = taskRow(page, browserAndAiTask.filePath);
  await expect(obsidianRow.locator('.task-actions-badge')).toBeVisible();
  await expect(browserRow.locator('.task-actions-badge')).toBeVisible();

  await obsidianRow.locator('.task-actions-badge').click();
  const modal = page.locator('.modal.task-actions-modal');
  await expect(modal).toBeVisible();
  await expect(modal.locator('.task-actions-row')).toHaveCount(1);
  await expect(modal.locator('.task-actions-url').first()).toHaveValue('https://example.com/doc');
  await expect(modal.locator('.task-actions-open-in').first()).toHaveValue('obsidian');
  await modal.getByRole('button', { name: 'Cancel' }).click();
  await expect(modal).toHaveCount(0);

  await browserRow.locator('.task-actions-badge').click();
  await expect(modal).toBeVisible();
  await expect(modal.locator('.task-actions-row')).toHaveCount(2);
  await expect(modal.locator('.task-actions-url').first()).toHaveValue('https://zoom.us/j/123');
  await expect(modal.locator('.task-actions-open-in').first()).toHaveValue('browser');
  await expect(modal.locator('.task-actions-type').nth(1)).toHaveValue('run_ai_task');
  await expect(modal.locator('.task-actions-ai-task').first()).toHaveValue(aiTask.taskId);

  // Round-trip save through the plugin's ⚡ modal (change URL -> save -> restore URL -> save)
  // so Obsidian's processFrontMatter serializes the mixed [open_url (browser), run_ai_task] block,
  // then verify byte-for-byte equality with tco add's output.
  await modal.locator('.task-actions-url').first().fill('https://zoom.us/j/999');
  await modal.getByRole('button', { name: 'Save' }).click();
  await expect(modal).toHaveCount(0);
  await waitForFrontmatter(
    page,
    browserAndAiTask.filePath,
    fm => Array.isArray(fm?.task_actions) && (fm.task_actions[0] as Record<string, unknown>)?.url === 'https://zoom.us/j/999',
  );

  await browserRow.locator('.task-actions-badge').click();
  await expect(modal).toBeVisible();
  await modal.locator('.task-actions-url').first().fill('https://zoom.us/j/123');
  await modal.getByRole('button', { name: 'Save' }).click();
  await expect(modal).toHaveCount(0);
  await waitForFrontmatter(
    page,
    browserAndAiTask.filePath,
    fm => Array.isArray(fm?.task_actions) && (fm.task_actions[0] as Record<string, unknown>)?.url === 'https://zoom.us/j/123',
  );
  const pluginMixedYamlBlock = extractTaskActionsBlock(
    fs.readFileSync(path.join(vaultDir, browserAndAiTask.filePath), 'utf8'),
  );
  expect(pluginMixedYamlBlock).toContain('open_in: browser');
  expect(pluginMixedYamlBlock).toContain('type: run_ai_task');
  expect(pluginMixedYamlBlock).toContain(`taskId: ${aiTask.taskId}`);
  expect(tcoMixedYamlBlock).toBe(pluginMixedYamlBlock);

  // 2) Saving the same URL in the plugin's ⚡ modal produces byte-identical task_actions YAML
  const baselineRow = taskRow(page, modalBaselineTask.filePath);
  await baselineRow.locator('.settings-task-button').click();
  await page.locator('.task-settings-tooltip .tooltip-item', { hasText: 'Actions' }).click();
  await expect(modal).toBeVisible();
  await modal.locator('.task-actions-url').first().fill('https://example.com/doc');
  await modal.getByRole('button', { name: 'Save' }).click();
  await expect(modal).toHaveCount(0);
  await waitForFrontmatter(page, modalBaselineTask.filePath, fm => Array.isArray(fm?.task_actions));
  const pluginYamlBlock = extractTaskActionsBlock(
    fs.readFileSync(path.join(vaultDir, modalBaselineTask.filePath), 'utf8'),
  );
  expect(pluginYamlBlock).toContain('type: open_url');
  expect(tcoYamlBlock).toBe(pluginYamlBlock);

  // Save browser URL through modal too and verify YAML bytes match tco's browser-only action exactly
  await baselineRow.locator('.task-actions-badge').click();
  await expect(modal).toBeVisible();
  await modal.locator('.task-actions-url').first().fill('https://zoom.us/j/123');
  await modal.locator('.task-actions-open-in').first().selectOption('browser');
  await modal.getByRole('button', { name: 'Save' }).click();
  await expect(modal).toHaveCount(0);
  await waitForFrontmatter(
    page,
    modalBaselineTask.filePath,
    fm => Array.isArray(fm?.task_actions) && (fm.task_actions[0] as Record<string, unknown>)?.open_in === 'browser',
  );
  const pluginBrowserYamlBlock = extractTaskActionsBlock(
    fs.readFileSync(path.join(vaultDir, modalBaselineTask.filePath), 'utf8'),
  );
  expect(pluginBrowserYamlBlock).toContain('type: open_url');
  expect(pluginBrowserYamlBlock).toContain('open_in: browser');
  expect(tcoBrowserOnlyBlock).toBe(pluginBrowserYamlBlock);

  // 3) Clicking ▶ fires obsidian URL via window.open and browser URL via electron.shell.openExternal
  await installUrlRecorders(page);

  await obsidianRow.locator('.play-stop-button').click();
  await expect.poll(() => rowState(obsidianRow)).toBe('running');
  await expect.poll(() => readUrlRecorders(page)).toEqual({
    opened: ['https://example.com/doc'],
    external: [],
  });

  await clearUrlRecorders(page);
  await browserRow.locator('.play-stop-button').click();
  await expect.poll(() => rowState(browserRow)).toBe('running');
  await expect.poll(() => readUrlRecorders(page)).toEqual({
    opened: [],
    external: ['https://zoom.us/j/123'],
  });

  // 4) tco edit --no-action removes the ⚡ badge and prevents opening URLs on ▶
  const cleared = tco.json<{ changed: string[]; actions: unknown[] }>('edit', modalBaselineTask.taskId, '--no-action');
  expect(cleared.changed).toEqual(['task_actions']);
  expect(cleared.actions).toEqual([]);
  await waitForFrontmatter(page, modalBaselineTask.filePath, fm => fm !== undefined && !Object.hasOwn(fm, 'task_actions'));

  await reopenTaskChute(page);
  await installUrlRecorders(page);
  const clearedRow = taskRow(page, modalBaselineTask.filePath);
  await expect(clearedRow).toBeVisible();
  await expect(clearedRow.locator('.task-actions-badge')).toHaveCount(0);

  await clearedRow.locator('.play-stop-button').click();
  await expect.poll(() => rowState(clearedRow)).toBe('running');
  expect(await readUrlRecorders(page)).toEqual({ opened: [], external: [] });
});
