import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { enableGoals, openGoalTree, waitForIndexed } from '../helpers/goals';

// LEV-472:
// 1. `tco goal talk` / `tco project talk` output real absolute paths, subject='goal'
//    goal path, empty AGENTS.md instructionsPath, and existing project tasks.
// 2. Plan A commands (`tco goal add --parent`, `tco project edit --instructions`,
//    `tco add --project`), run with `--dry-run` first and then live, update the real
//    Obsidian GoalTreeView and metadataCache.

test.use({ vaultSeed: 'fresh', language: 'ja' });

interface TalkJson {
  success: boolean;
  prompt: string;
  target: { kind: 'goal' | 'project'; path: string; name: string };
  mode: 'brainstorm' | 'advance';
  warnings: unknown[];
}

interface PluginTreeNode {
  goal: { path: string; name: string };
  projects: Array<{ path: string; name: string; tasks: Array<{ path: string; name: string }> }>;
  children: PluginTreeNode[];
}

async function reopenGoalTree(page: Page): Promise<void> {
  await page.evaluate(() => {
    const app = window.app as unknown as {
      workspace: { getLeavesOfType(type: string): Array<{ detach(): void }> };
    };
    for (const existing of app.workspace.getLeavesOfType('taskchute-goal-tree')) existing.detach();
  });
  await openGoalTree(page);
}

async function readPluginTree(page: Page): Promise<PluginTreeNode[]> {
  return page.evaluate(() => {
    const leaf = window.app.workspace.getLeavesOfType('taskchute-goal-tree')[0] as
      | { view?: { tree?: PluginTreeNode[] } } |
      undefined;
    return leaf?.view?.tree ?? [];
  });
}

test('tco goal talk / project talk prompts and Plan A commands integrate end-to-end with Obsidian GoalTreeView', async ({ obsidian, tco }) => {
  const { page, vaultDir } = obsidian;
  await enableGoals(page);

  // Set up parent goal -> child goal -> project (with empty AGENTS.md) -> existing task.
  const parentGoal = tco.json<{ goal: { path: string } }>(
    'goal', 'add', '事業を育てる',
    '--purpose', '続ける',
    '--success-line', '月 10 件',
  );
  const childGoal = tco.json<{ goal: { path: string } }>(
    'goal', 'add', '講座を出す',
    '--parent', parentGoal.goal.path,
    '--purpose', '教える',
    '--success-line', '12 月に公開',
  );
  const project = tco.json<{ project: { path: string; linkValue: string }; room: { agents: string } }>(
    'project', 'add', '告知と集客',
    '--goal', childGoal.goal.path,
  );
  const existingTask = tco.json<{ filePath: string }>(
    'add', 'LP の見出しを決める',
    '--project', project.project.linkValue,
  );

  for (const rel of [parentGoal.goal.path, childGoal.goal.path, project.project.path, existingTask.filePath]) {
    await waitForIndexed(page, rel);
  }

  // 1. Verify `tco goal talk` output (brainstorm & advance).
  const goalBrainstorm = tco.json<TalkJson>('goal', 'talk', '講座を出す');
  expect(goalBrainstorm.mode).toBe('brainstorm');
  expect(goalBrainstorm.target).toEqual({ kind: 'goal', path: childGoal.goal.path, name: '講座を出す' });
  expect(goalBrainstorm.warnings).toEqual([]);
  expect(goalBrainstorm.prompt).toContain('取り組むゴールは下のいちばん最後のものです。');
  expect(goalBrainstorm.prompt).toContain(`ノート：${path.join(vaultDir, childGoal.goal.path)}`);
  expect(goalBrainstorm.prompt).toContain(`tco goal add "<子ゴール名>" --parent '${childGoal.goal.path}'`);

  const goalAdvance = tco.json<TalkJson>('goal', 'talk', '講座を出す', '--mode', 'advance');
  expect(goalAdvance.mode).toBe('advance');
  expect(goalAdvance.prompt).toContain('TaskChute のゴール「Goal - 講座を出す」を進めてください。');

  // 2. Verify `tco project talk` includes empty AGENTS.md path, goal path, and existing task.
  const projectBrainstorm = tco.json<TalkJson>('project', 'talk', '告知と集客');
  expect(projectBrainstorm.mode).toBe('brainstorm');
  expect(projectBrainstorm.target).toEqual({ kind: 'project', path: project.project.path, name: '告知と集客' });
  expect(projectBrainstorm.warnings).toEqual([]);
  expect(projectBrainstorm.prompt).toContain(`このプロジェクトの AI への指示：${path.join(vaultDir, project.room.agents)}`);
  expect(projectBrainstorm.prompt).toContain('ゴール：Goal - 講座を出す（道筋は上にあります）');
  expect(projectBrainstorm.prompt).toContain('  - LP の見出しを決める');

  // 3. Execute Plan A commands with --dry-run first, then live, and verify GoalTreeView reflects them.
  const dryChild = tco.json<{ dryRun: boolean }>('goal', 'add', '申込フォーム公開', '--parent', childGoal.goal.path, '--success-line', '公開済み', '--dry-run');
  expect(dryChild.dryRun).toBe(true);
  const createdSubGoal = tco.json<{ goal: { path: string } }>('goal', 'add', '申込フォーム公開', '--parent', childGoal.goal.path, '--success-line', '公開済み');

  const dryInstr = tco.json<{ dryRun: boolean }>('project', 'edit', project.project.path, '--instructions', '日本語で簡潔に答える。', '--dry-run');
  expect(dryInstr.dryRun).toBe(true);
  const editedProject = tco.json<{ changed: boolean }>('project', 'edit', project.project.path, '--instructions', '日本語で簡潔に答える。');
  expect(editedProject.changed).toBe(true);

  const dryTask = tco.json<{ dryRun: boolean }>('add', '案内メールを送る', '--project', project.project.linkValue, '--dry-run');
  expect(dryTask.dryRun).toBe(true);
  const createdTask = tco.json<{ filePath: string }>('add', '案内メールを送る', '--project', project.project.linkValue);

  for (const rel of [createdSubGoal.goal.path, createdTask.filePath]) {
    await waitForIndexed(page, rel);
  }

  await reopenGoalTree(page);
  await expect.poll(async () => {
    const tree = await readPluginTree(page);
    const parentNode = tree.find(n => n.goal.path === parentGoal.goal.path);
    const childNode = parentNode?.children.find(n => n.goal.path === childGoal.goal.path);
    const subGoalExists = childNode?.children.some(n => n.goal.path === createdSubGoal.goal.path) ?? false;
    const projNode = childNode?.projects.find(p => p.path === project.project.path);
    const taskNames = projNode?.tasks.map(t => t.name) ?? [];
    return {
      subGoalExists,
      hasBothTasks: taskNames.includes('LP の見出しを決める') && taskNames.includes('案内メールを送る'),
    };
  }).toEqual({ subGoalExists: true, hasBothTasks: true });

  await expect.poll(() => page.evaluate(async agentsPath => {
    const app = window.app as unknown as {
      vault: {
        getAbstractFileByPath(p: string): unknown;
        cachedRead(file: unknown): Promise<string>;
      };
    };
    const file = app.vault.getAbstractFileByPath(agentsPath);
    return file ? (await app.vault.cachedRead(file)).trim() : null;
  }, project.room.agents)).toBe('日本語で簡潔に答える。');
});
