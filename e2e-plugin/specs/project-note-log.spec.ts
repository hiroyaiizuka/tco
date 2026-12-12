import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { waitForIndexed } from '../helpers/goals';
import {
  addTask,
  openCompletionModal,
  openTaskChute,
  reopenTaskChute,
  rowState,
  taskRow,
  todayKey,
} from '../helpers/taskchute';

// LEV-479: running and post-execution comments written via `tco comment`,
// `tco stop --comment`, and `tco review --comment` land in the linked project
// note's `## ログ` section in the exact same Markdown format as the TaskChute
// plugin (3.1.3 / LEV-462), coexist cleanly with comments written from the
// plugin UI, and remain editable/deletable from the plugin's comment popover.

test.use({ vaultSeed: 'fresh', language: 'ja' });

const confirmDialog = (page: Page) => page.locator('.modal-container .taskchute-confirm-modal');
const readVaultFile = (vaultDir: string, relativePath: string): string =>
  fs.readFileSync(path.join(vaultDir, relativePath), 'utf8');

const formatTokyoHHMM = (at: number): string =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Tokyo',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(at));

async function waitForFrontmatterValue(page: Page, filePath: string, key: string, expected: unknown): Promise<void> {
  await expect.poll(() => page.evaluate(([p, k]) => {
    const app = window.app as unknown as {
      metadataCache: { getCache(path: string): { frontmatter?: Record<string, unknown> } | null };
    };
    return app.metadataCache.getCache(p)?.frontmatter?.[k] ?? null;
  }, [filePath, key] as const)).toBe(expected);
}

test('tco and plugin running/post-execution comments share the project note log format and stay synced on plugin edit/delete', async ({
  obsidian,
  tco,
}) => {
  const { page, vaultDir } = obsidian;
  const today = await todayKey(page);

  // 1. Create a project and a linked task via tco
  const addedProj = tco.json<{ project: { path: string; linkValue: string } }>('project', 'add', '登壇発表');
  const projectPath = addedProj.project.path;
  await waitForIndexed(page, projectPath);

  const task = await addTask(page, tco, '登壇タスク');
  tco.json('edit', task.taskId, '--project', addedProj.project.linkValue);
  await waitForFrontmatterValue(page, task.filePath, 'project', addedProj.project.linkValue);

  await openTaskChute(page);
  const row = taskRow(page, task.filePath);
  await expect(row).toBeVisible();
  await expect.poll(() => rowState(row)).toBe('idle');

  // 2. Start task and add two running comments via tco (one to edit in plugin, one to delete in plugin)
  tco.json('start', task.taskId);
  await expect.poll(() => rowState(row)).toBe('running');

  const firstTco = tco.json<{ comment: { at: number } }>('comment', task.taskId, 'tcoからの最初のメモ');
  const secondTco = tco.json<{ comment: { at: number } }>('comment', task.taskId, 'あとで消すメモ');
  const firstTime = formatTokyoHHMM(firstTco.comment.at);
  const secondTime = formatTokyoHHMM(secondTco.comment.at);

  await expect.poll(() => readVaultFile(vaultDir, projectPath)).toContain([
    '## ログ',
    `- [[${today}]]`,
    '    - 登壇タスク',
    `        - ${firstTime} tcoからの最初のメモ`,
    `        - ${secondTime} あとで消すメモ`,
  ].join('\n'));
  // Ensure Obsidian's vault layer has picked up tco's write to the project note before the UI mutates it.
  await expect.poll(() => page.evaluate(async target => {
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(p: string): unknown; read(file: unknown): Promise<string> };
    };
    const file = app.vault.getAbstractFileByPath(target);
    return file ? app.vault.read(file) : '';
  }, projectPath)).toContain(`        - ${secondTime} あとで消すメモ`);

  // 3. Open the plugin comment popover: edit the first tco comment and delete the second, then add one from the UI
  const popover = page.locator('.taskchute-task-comments-popover');
  await expect(async () => {
    if ((await popover.count()) === 0) await row.locator('.comment-button').click();
    await expect(popover.locator('.taskchute-comment-text')).toHaveText([
      'tcoからの最初のメモ',
      'あとで消すメモ',
    ], { timeout: 1_000 });
  }).toPass({ timeout: 10_000 });

  // Edit first comment from plugin UI -> project note updates in place without duplicating
  const firstItem = popover.locator('.taskchute-comment-list > li').first();
  await firstItem.hover();
  await firstItem.locator('.taskchute-comment-edit').click();
  const editor = popover.locator('li.is-editing textarea');
  await expect(editor).toBeFocused();
  await editor.fill('プラグイン画面で書き換えたメモ');
  await editor.press('Enter');
  await expect(popover.locator('.taskchute-comment-text')).toHaveText([
    'プラグイン画面で書き換えたメモ',
    'あとで消すメモ',
  ]);
  await expect.poll(() => readVaultFile(vaultDir, projectPath)).toContain(
    `        - ${firstTime} プラグイン画面で書き換えたメモ`,
  );
  expect(readVaultFile(vaultDir, projectPath)).not.toContain('tcoからの最初のメモ');

  // Delete second comment from plugin UI -> removed from project note
  const secondItem = popover.locator('.taskchute-comment-list > li').nth(1);
  await secondItem.hover();
  await secondItem.locator('.taskchute-comment-delete').click();
  await expect(confirmDialog(page)).toContainText('あとで消すメモ');
  await confirmDialog(page).locator('.mod-warning').click();
  await expect(popover.locator('.taskchute-comment-text')).toHaveText(['プラグイン画面で書き換えたメモ']);
  await expect.poll(() => readVaultFile(vaultDir, projectPath)).not.toContain('あとで消すメモ');

  // Add a running comment from plugin UI -> appended cleanly alongside tco's entry
  const composer = popover.locator('.taskchute-day-comments-window__input textarea');
  await composer.fill('プラグイン画面から追記したメモ');
  await composer.press('Enter');
  await expect(popover.locator('.taskchute-comment-text')).toHaveText([
    'プラグイン画面で書き換えたメモ',
    'プラグイン画面から追記したメモ',
  ]);
  const uiTime = (await popover.locator('.taskchute-comment-list time').nth(1).textContent())?.trim() ?? '';
  expect(uiTime).toMatch(/^\d{2}:\d{2}$/);
  await expect.poll(() => readVaultFile(vaultDir, projectPath)).toContain([
    `        - ${firstTime} プラグイン画面で書き換えたメモ`,
    `        - ${uiTime} プラグイン画面から追記したメモ`,
  ].join('\n'));

  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);

  // 4. Stop with post-execution comment via tco, then update it via tco review
  tco.json('stop', task.taskId, '--comment', 'tcoで完了コメント');
  await expect.poll(() => rowState(row)).toBe('done');
  await expect.poll(() => readVaultFile(vaultDir, projectPath)).toContain([
    '## ログ',
    `- [[${today}]]`,
    '    - 登壇タスク',
    `        - ${firstTime} プラグイン画面で書き換えたメモ`,
    `        - ${uiTime} プラグイン画面から追記したメモ`,
    '        - ✓ tcoで完了コメント',
  ].join('\n'));

  tco.json('review', task.taskId, '--comment', 'tcoで更新した完了コメント');
  await expect.poll(() => readVaultFile(vaultDir, projectPath)).toContain([
    `        - ${uiTime} プラグイン画面から追記したメモ`,
    '        - ✓ tcoで更新した完了コメント',
  ].join('\n'));
  expect(readVaultFile(vaultDir, projectPath)).not.toContain('tcoで完了コメント');

  // 5. Second task on the same project: complete via plugin UI modal and verify both tasks sit cleanly under the same date
  const uiTask = tco.json<{ taskId: string; filePath: string }>('add', '画面側タスク', '--project', addedProj.project.linkValue);
  await waitForFrontmatterValue(page, uiTask.filePath, 'project', addedProj.project.linkValue);
  await reopenTaskChute(page);

  const uiRow = taskRow(page, uiTask.filePath);
  await expect(uiRow).toBeVisible();
  await uiRow.locator('.play-stop-button').click();
  await expect.poll(() => rowState(uiRow)).toBe('running');
  await uiRow.locator('.play-stop-button').click();
  await expect.poll(() => rowState(uiRow)).toBe('done');

  const modal = await openCompletionModal(uiRow);
  await modal.locator('.taskchute-comment-setting textarea').fill('プラグイン画面の完了コメント');
  await modal.locator('.modal-button-container button.create').click();
  await expect(modal).toHaveCount(0);

  await expect.poll(() => readVaultFile(vaultDir, projectPath)).toContain([
    '## ログ',
    `- [[${today}]]`,
    '    - 登壇タスク',
    `        - ${firstTime} プラグイン画面で書き換えたメモ`,
    `        - ${uiTime} プラグイン画面から追記したメモ`,
    '        - ✓ tcoで更新した完了コメント',
    '    - 画面側タスク',
    '        - ✓ プラグイン画面の完了コメント',
  ].join('\n'));
});
