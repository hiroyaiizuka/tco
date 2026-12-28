import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { enableGoals, openGoalTree, waitForIndexed } from '../helpers/goals';
import { exampleArgs, exampleLines, listedTasks } from '../../e2e/talkExamples';

// LEV-472:
// 1. `tco goal talk` / `tco project talk` output real absolute paths, subject='goal'
//    goal path, empty AGENTS.md instructionsPath, and the project's tasks. The tasks
//    are the same set the plugin's goal tree hands a project session
//    (GoalTreeView.lastTasks filtered by project, as runProjectSession does). Their
//    order is not compared: the plugin keeps Obsidian's in-memory folder order, tco
//    lists them by vault path.
// 2. The Plan A commands, taken out of the prompts as written (`tco --vault <vault>
//    goal add --parent`, `project edit --instructions`, `add --project`), run with
//    `--dry-run` first and then live, update the real Obsidian GoalTreeView and AGENTS.md.
// The wording of the prompt is not compared here: the plugin has no way to give it without launching an AI.
// tests/services/goalTalkPrompt.test.ts compares it.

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

/** The task names the goal tree would give a session on `projectPath` (GoalTreeView.runProjectSession's existingTasks). */
async function pluginExistingTasks(page: Page, projectPath: string): Promise<string[]> {
  return page.evaluate(target => {
    const leaf = window.app.workspace.getLeavesOfType('taskchute-goal-tree')[0] as
      | { view?: { lastTasks?: Array<{ projectPath: string | null; name: string }> } } |
      undefined;
    return (leaf?.view?.lastTasks ?? []).filter(task => task.projectPath === target).map(task => task.name);
  }, projectPath);
}

/** The one example line of `prompt` that runs `tco --vault <vault> <command…>`. */
function exampleLine(prompt: string, vault: string, command: string): string {
  const words = command.split(' ');
  const lines = exampleLines(prompt).filter(line => {
    const args = exampleArgs(line);
    return args[0] === '--vault' && args[1] === vault && words.every((word, i) => args[2 + i] === word);
  });
  expect(lines, command).toHaveLength(1);
  return lines[0];
}

test('tco goal talk / project talk prompts and Plan A commands integrate end-to-end with Obsidian GoalTreeView', async ({ obsidian, tco }) => {
  const { page, vaultDir } = obsidian;
  const vault = path.resolve(vaultDir);
  await enableGoals(page);

  // Set up parent goal -> child goal -> project (with empty AGENTS.md) -> three tasks, made in an order their paths do not sort in.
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
  const tasks = ['LP の見出しを決める', 'C 告知文を書く', 'A 申込フォームを作る'].map(name =>
    tco.json<{ filePath: string }>('add', name, '--project', project.project.linkValue));

  for (const rel of [parentGoal.goal.path, childGoal.goal.path, project.project.path, ...tasks.map(task => task.filePath)]) {
    await waitForIndexed(page, rel);
  }

  // 1. `tco goal talk` (brainstorm & advance).
  const goalBrainstorm = tco.json<TalkJson>('goal', 'talk', '講座を出す');
  expect(goalBrainstorm.mode).toBe('brainstorm');
  expect(goalBrainstorm.target).toEqual({ kind: 'goal', path: childGoal.goal.path, name: '講座を出す' });
  expect(goalBrainstorm.warnings).toEqual([]);
  expect(goalBrainstorm.prompt).toContain('取り組むゴールは下のいちばん最後のものです。');
  expect(goalBrainstorm.prompt).toContain(`ノート：${path.join(vaultDir, childGoal.goal.path)}`);

  const goalAdvance = tco.json<TalkJson>('goal', 'talk', '講座を出す', '--mode', 'advance');
  expect(goalAdvance.mode).toBe('advance');
  expect(goalAdvance.prompt).toContain('TaskChute のゴール「Goal - 講座を出す」を進めてください。');

  // 2. `tco project talk`: empty AGENTS.md path, goal path, and the tasks the plugin would list for the project.
  const projectBrainstorm = tco.json<TalkJson>('project', 'talk', '告知と集客');
  expect(projectBrainstorm.mode).toBe('brainstorm');
  expect(projectBrainstorm.target).toEqual({ kind: 'project', path: project.project.path, name: '告知と集客' });
  expect(projectBrainstorm.warnings).toEqual([]);
  expect(projectBrainstorm.prompt).toContain(`このプロジェクトの AI への指示：${path.join(vaultDir, project.room.agents)}`);
  expect(projectBrainstorm.prompt).toContain('ゴール：Goal - 講座を出す（道筋は上にあります）');

  await reopenGoalTree(page);
  await expect.poll(async () => (await pluginExistingTasks(page, project.project.path)).sort())
    .toEqual(['A 申込フォームを作る', 'C 告知文を書く', 'LP の見出しを決める']);
  const pluginTasks = await pluginExistingTasks(page, project.project.path);
  expect([...listedTasks(projectBrainstorm.prompt)].sort()).toEqual([...pluginTasks].sort());

  // 3. Run the Plan A commands as the prompts write them, --dry-run first, then live.
  const runExample = <T>(line: string, values: Record<string, string>, live: boolean): T => {
    const args = exampleArgs(line, values);
    expect(args.slice(0, 2)).toEqual(['--vault', vault]);
    expect(args).toContain('--dry-run');
    expect(args).toContain('--json');
    const result = tco.runAsWritten(...(live ? args.filter(arg => arg !== '--dry-run') : args));
    expect(result.status, `${line}\n${result.stdout}${result.stderr}`).toBe(0);
    return JSON.parse(result.stdout) as T;
  };
  const goalAddLine = exampleLine(goalBrainstorm.prompt, vault, 'goal add');
  const instructionsLine = exampleLine(projectBrainstorm.prompt, vault, 'project edit');
  const taskLine = exampleLine(projectBrainstorm.prompt, vault, 'add');

  const childValues = { '<子ゴール名>': '申込フォーム公開', '<達成ライン>': '公開済み' };
  expect(runExample<{ dryRun: boolean }>(goalAddLine, childValues, false).dryRun).toBe(true);
  const createdSubGoal = runExample<{ goal: { path: string } }>(goalAddLine, childValues, true);

  const instructionValues = { '<AIへの指示>': '日本語で簡潔に答える。' };
  expect(runExample<{ dryRun: boolean }>(instructionsLine, instructionValues, false).dryRun).toBe(true);
  expect(runExample<{ changed: boolean }>(instructionsLine, instructionValues, true).changed).toBe(true);

  const taskValues = { '<タスク名>': '案内メールを送る' };
  expect(runExample<{ dryRun: boolean }>(taskLine, taskValues, false).dryRun).toBe(true);
  const createdTask = runExample<{ filePath: string }>(taskLine, taskValues, true);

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
      hasNewTask: taskNames.includes('LP の見出しを決める') && taskNames.includes('案内メールを送る'),
    };
  }).toEqual({ subGoalExists: true, hasNewTask: true });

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

  // The set still matches once the new task is in.
  const afterTasks = await pluginExistingTasks(page, project.project.path);
  const afterTalk = tco.json<TalkJson>('project', 'talk', '告知と集客', '--mode', 'advance');
  expect([...listedTasks(afterTalk.prompt)].sort()).toEqual([...afterTasks].sort());
  expect(afterTasks).toContain('案内メールを送る');
});
