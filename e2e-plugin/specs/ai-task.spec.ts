import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '../fixtures';
import { openTaskChute, rowState, taskRow, todayKey } from '../helpers/taskchute';
import { runningRecords } from '../helpers/vault-files';

// An AI task is a note with `ai_task: true`. Its 🤖 controls and its run need
// the plugin's Pro license, which CI has not, so this checks only the data:
// the plugin lists the note as a row, and tco start leaves that row idle.

test('an AI task note shows on the board, and tco start without --timer-only leaves its row idle', async ({ obsidian, tco }) => {
  const { page, vaultDir } = obsidian;
  const today = await todayKey(page);
  const taskId = 'tc-task-e2e-ai';
  const filePath = 'TaskChute/Task/Inbox digest.md';
  // The shape the plugin's add-task modal writes for an AI task (TaskCreationService.createTaskFile).
  fs.writeFileSync(path.join(vaultDir, filePath), [
    '---', `target_date: "${today}"`, `taskId: "${taskId}"`, 'tags:', '  - task', 'ai_task: true', 'ai_task_host: claude', '---',
    '', '# Inbox digest', '', '## Prompt', '', '<!-- taskchute-ai-prompt:start -->', 'Summarize the inbox',
    '<!-- taskchute-ai-prompt:end -->', '',
  ].join('\n'));
  await page.waitForFunction(p => {
    const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: Record<string, unknown> } | null } };
    return app.metadataCache.getCache(p)?.frontmatter?.ai_task === true;
  }, filePath);

  await openTaskChute(page);
  const row = taskRow(page, filePath);
  await expect(row).toBeVisible();
  await expect(row).toContainText('Inbox digest');
  await expect.poll(() => rowState(row)).toBe('idle');
  const listed = tco.json<{ tasks: Array<{ taskId: string; isAiTask: boolean }> }>('list').tasks;
  expect(listed).toContainEqual(expect.objectContaining({ taskId, isAiTask: true }));

  const refused = tco.run('start', taskId, '--json');
  expect(refused.status).toBe(1);
  expect(JSON.parse(refused.stdout)).toMatchObject({ success: false, reason: 'ai-task', isAiTask: true });
  expect(runningRecords(vaultDir)).toEqual([]);
  await expect.poll(() => rowState(row)).toBe('idle');
});
