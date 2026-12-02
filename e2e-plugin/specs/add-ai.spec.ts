import { expect, test } from '../fixtures';
import { openTaskChute, rowState, taskRow, todayKey } from '../helpers/taskchute';
import { runningRecords } from '../helpers/vault-files';

// The 🤖 controls and the AI run need the plugin's Pro license, which CI has
// not: this checks the note tco add --ai writes as Obsidian and the plugin read
// it, and never starts anything.

interface HeadingCache {
  heading: string;
  level: number;
}

test('tco add --ai writes a note the plugin lists as an AI task row, read as written', async ({ obsidian, tco }) => {
  const { page, vaultDir } = obsidian;
  const today = await todayKey(page);
  const added = tco.json<{ taskId: string; filePath: string; date: string; isAiTask: boolean }>(
    'add', 'Inbox digest', '--ai', '--host', 'codex', '--args', '--model "o 3" -c \'a="b"\'', '--cwd', 'repo',
    '--prompt', '# Goal\n## Steps\nTidy "the" inbox',
  );
  expect(added.date, 'tco and Obsidian agree on today').toBe(today);
  expect(added.isAiTask).toBe(true);

  const found = await page.waitForFunction(p => {
    const app = window.app as unknown as {
      metadataCache: { getCache(path: string): { frontmatter?: Record<string, unknown>; headings?: HeadingCache[] } | null };
    };
    const entry = app.metadataCache.getCache(p);
    return entry?.frontmatter ? { frontmatter: entry.frontmatter, headings: entry.headings ?? [] } : null;
  }, added.filePath).then(handle => handle.jsonValue());
  const cache = found!;
  // Obsidian's own YAML reading, which the plugin's readAiTaskConfig gets.
  expect(cache.frontmatter).toMatchObject({
    ai_task: true,
    ai_task_host: 'codex',
    ai_task_args: ['--model', 'o 3', '-c', 'a="b"'],
    ai_task_cwd: 'repo',
  });
  // The prompt's # lines are escaped: the heading cache, which the plugin's extractPromptSection reads first, ends no section early.
  expect(cache.headings.map(h => [h.level, h.heading])).toEqual([[1, 'Inbox digest'], [2, 'Prompt']]);

  await openTaskChute(page);
  const row = taskRow(page, added.filePath);
  await expect(row).toBeVisible();
  await expect(row).toContainText('Inbox digest');
  await expect.poll(() => rowState(row)).toBe('idle');
  const listed = tco.json<{ tasks: Array<{ taskId: string; isAiTask: boolean; state: string }> }>('list').tasks;
  expect(listed).toContainEqual(expect.objectContaining({ taskId: added.taskId, isAiTask: true, state: 'idle' }));
  expect(runningRecords(vaultDir)).toEqual([]);
});
