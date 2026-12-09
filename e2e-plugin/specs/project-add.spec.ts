import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { enableGoalsAndAiTasks, pluginPrompt, writeNotes } from '../helpers/aiTasks';
import { openGoalTree, waitForIndexed } from '../helpers/goals';
import { PLUGIN_ID } from '../obsidian/paths';

// LEV-471: `tco project add` makes the note the plugin's project board makes
// (ProjectBoardService.createProject, then saveProjectGoal's setNoteGoal), byte
// for byte, with and without a project template. The plugin shows it on its
// board and goal tree, and an AI task linked to it with
// `tco edit --project <linkValue>` gets the project's goal in its first prompt.

test.use({ vaultSeed: 'fresh', language: 'ja' });

const SEPARATOR = '\n\n---\n\n';
const PARENT = 'TaskChute/Goals/Goal - 講座を出す.md';
const GOAL = 'TaskChute/Goals/Goal - 集客する.md';
const TEMPLATE = 'Templates/Project.md';
const NAMED_TASK = 'TaskChute/Tasks/LP の文.md';
const PATH_TASK = 'TaskChute/Tasks/同名の文.md';

const NOTES: Array<[string, string]> = [
  [PARENT, '---\nstatus: in-progress\n---\n## 目的\n\n受講者に tco を配る\n'],
  [GOAL, '---\nparent_goal: "[[Goal - 講座を出す]]"\n---\n## 目的\n\n席を埋める\n'],
  [TEMPLATE, '---\ntitle: テンプレートの題\nstatus: done\norder: 3\nowner: 自分\ntags: [計画, 仕事]\ncreated: 2026-01-01\n---\n# 計画\n\n- [ ] 最初の一歩\n'],
  // Another note named like a project tco makes below, so that project's link has to be its path.
  ['Archive/Project - 同名.md', '---\nstatus: done\n---\n'],
  [NAMED_TASK, '---\ntaskId: tc-task-e2e-padd-1\nai_task: true\nai_task_host: claude\ntags:\n  - task\n---\n\n## Prompt\n\nLP の文を書く。\n'],
  [PATH_TASK, '---\ntaskId: tc-task-e2e-padd-2\nai_task: true\nai_task_host: claude\ntags:\n  - task\n---\n\n## Prompt\n\n同名の文を書く。\n'],
];

interface Added {
  project: { path: string; name: string; status: string; goal: { path: string } | null; linkValue: string };
  template: string | null;
  warnings: unknown[];
}

/**
 * A project made the way the board's "New project" dialog makes one: the
 * board's own createProject, then, with a goal, saveProjectGoal's setNoteGoal
 * (GoalLinks.ts) over the new note. Returns the note's path.
 */
async function pluginCreateProject(page: Page, title: string, status: string, goalPath: string): Promise<string> {
  return page.evaluate(async ([name, column, goal]) => {
    const app = window.app as unknown as {
      workspace: { getLeaf(newLeaf: boolean): { setViewState(state: { type: string; active: boolean }): Promise<void>; view: unknown; detach(): void } };
      vault: { getAbstractFileByPath(path: string): unknown };
      metadataCache: { fileToLinktext(file: unknown, sourcePath: string, omitMdExtension?: boolean): string };
      fileManager: { processFrontMatter(file: unknown, fn: (fm: Record<string, unknown>) => void): Promise<void> };
    };
    const leaf = app.workspace.getLeaf(true);
    await leaf.setViewState({ type: 'taskchute-project-board', active: true });
    const board = leaf.view as { boardService: { createProject(input: { title: string; status: string }): Promise<{ path: string; file: unknown }> } };
    const item = await board.boardService.createProject({ title: name, status: column });
    leaf.detach();
    const goalFile = app.vault.getAbstractFileByPath(goal);
    await app.fileManager.processFrontMatter(item.file, fm => {
      fm.goal = `[[${app.metadataCache.fileToLinktext(goalFile, item.path, true)}]]`;
    });
    return item.path;
  }, [title, status, goalPath] as const);
}

async function setProjectTemplate(page: Page, templatePath: string): Promise<void> {
  await page.evaluate(async ([id, template]) => {
    const plugin = window.app.plugins.plugins[id] as { settings: Record<string, unknown>; saveSettings(): Promise<void> };
    plugin.settings.projectTemplatePath = template;
    await plugin.saveSettings();
  }, [PLUGIN_ID, templatePath] as const);
}

/** Each project under each goal in the plugin's goal tree, with the tasks under it. */
function readTreeProjects(page: Page): Promise<Record<string, Record<string, string[]>>> {
  return page.evaluate(() => {
    interface PluginTaskNode { path: string; subtasks: PluginTaskNode[] }
    interface PluginGoalNode {
      goal: { path: string };
      children: PluginGoalNode[];
      projects: Array<{ path: string; tasks: PluginTaskNode[] }>;
    }
    const leaf = window.app.workspace.getLeavesOfType('taskchute-goal-tree')[0] as { view?: { tree?: PluginGoalNode[] } } | undefined;
    const flatten = (tasks: readonly PluginTaskNode[]): string[] => tasks.flatMap(t => [t.path, ...flatten(t.subtasks)]);
    const byGoal: Record<string, Record<string, string[]>> = {};
    const walk = (nodes: readonly PluginGoalNode[]): void => {
      for (const node of nodes) {
        if (node.projects.length > 0) {
          byGoal[node.goal.path] = Object.fromEntries(node.projects.map(project => [project.path, flatten(project.tasks).sort()]));
        }
        walk(node.children);
      }
    };
    walk(leaf?.view?.tree ?? []);
    return byGoal;
  });
}

async function waitForProjectLink(page: Page, taskPath: string, link: string): Promise<void> {
  await expect.poll(() => page.evaluate(p => {
    const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: Record<string, unknown> } | null } };
    return app.metadataCache.getCache(p)?.frontmatter?.project ?? null;
  }, taskPath)).toBe(link);
}

test('tco project add makes the board\'s note byte for byte; the plugin shows it, and a task linked by linkValue gets its goal', async ({ obsidian, tco }) => {
  const { page, vaultDir } = obsidian;
  const read = (file: string): string => fs.readFileSync(path.join(vaultDir, file), 'utf8');
  const claudeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tco-plugin-e2e-claude-'));
  try {
    const claude = path.join(claudeDir, 'claude');
    fs.writeFileSync(claude, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    await writeNotes(page, NOTES);
    await enableGoalsAndAiTasks(page, claude);

    // No template: the board's note, tco's next to it (" 1"), and the board's after that (" 2").
    const pluginPlain = await pluginCreateProject(page, 'Launch', 'todo', GOAL);
    const plain = tco.json<Added>('project', 'add', 'Launch', '--goal', '集客する');
    const pluginAfter = await pluginCreateProject(page, 'Launch', 'todo', GOAL);
    expect([pluginPlain, plain.project.path, pluginAfter]).toEqual([
      'TaskChute/Projects/Project - Launch.md',
      'TaskChute/Projects/Project - Launch 1.md',
      'TaskChute/Projects/Project - Launch 2.md',
    ]);
    expect(plain.template).toBeNull();
    expect(read(plain.project.path)).toBe(read(pluginPlain));

    // The configured template: its title, order and created dropped, its status replaced, its own key and body kept.
    await setProjectTemplate(page, TEMPLATE);
    const pluginTemplated = await pluginCreateProject(page, '計画', 'in-progress', GOAL);
    const templated = tco.json<Added>('project', 'add', '計画', '--status', 'in-progress', '--goal', GOAL);
    expect(templated).toMatchObject({ project: { path: 'TaskChute/Projects/Project - 計画 1.md' }, template: TEMPLATE, warnings: [] });
    expect(read(templated.project.path)).toContain('owner: 自分\n');
    expect(read(templated.project.path)).toContain('# 計画\n\n- [ ] 最初の一歩\n');
    expect(read(templated.project.path)).toBe(read(pluginTemplated));
    await setProjectTemplate(page, '');

    const twin = tco.json<Added>('project', 'add', '同名', '--goal', '集客する');
    expect(twin.project.linkValue).toBe('[[TaskChute/Projects/Project - 同名]]');
    const tcoProjects = [plain, templated, twin].map(added => added.project);
    for (const project of tcoProjects) await waitForIndexed(page, project.path);

    // The board, opened now, draws tco's projects in their columns under the names tco gives them.
    await page.evaluate(async () => {
      const app = window.app as unknown as { workspace: { getLeaf(newLeaf: boolean): { setViewState(state: { type: string; active: boolean }): Promise<void> } } };
      await app.workspace.getLeaf(true).setViewState({ type: 'taskchute-project-board', active: true });
    });
    for (const project of tcoProjects) {
      const card = page.locator(`.project-board-card[data-path="${project.path}"]`);
      await expect(card).toHaveAttribute('data-status', project.status);
      await expect(card.locator('.project-board-card__title')).toHaveText(project.name);
    }

    // Tasks linked by linkValue, by name and by path.
    expect(tco.json<{ changed: string[] }>('edit', 'tc-task-e2e-padd-1', '--project', plain.project.linkValue).changed).toEqual(['project']);
    expect(tco.json<{ changed: string[] }>('edit', 'tc-task-e2e-padd-2', '--project', twin.project.linkValue).changed).toEqual(['project']);
    await waitForProjectLink(page, NAMED_TASK, plain.project.linkValue);
    await waitForProjectLink(page, PATH_TASK, twin.project.linkValue);

    await openGoalTree(page);
    await expect.poll(() => readTreeProjects(page)).toEqual({
      [GOAL]: {
        [pluginPlain]: [],
        [plain.project.path]: [NAMED_TASK],
        [pluginAfter]: [],
        [pluginTemplated]: [],
        [templated.project.path]: [],
        [twin.project.path]: [PATH_TASK],
      },
    });

    // The first prompt the plugin gives each task starts with tco context's: the goal path from 講座を出す to 集客する.
    const progress = '終わったら、最後の報告の終わりに、この作業で「集客する」の達成ラインにどこまで近づいたかを書いてください。';
    for (const [taskId, taskPath, request] of [
      ['tc-task-e2e-padd-1', NAMED_TASK, 'LP の文を書く。'],
      ['tc-task-e2e-padd-2', PATH_TASK, '同名の文を書く。'],
    ]) {
      const context = tco.run('context', taskId, '--format', 'prompt');
      expect(context.status, context.stderr).toBe(0);
      const goalBlock = context.stdout.slice(0, -1);
      expect(goalBlock).toContain(`## 1. 講座を出す\n\n目的：受講者に tco を配る\n\nノート：${path.join(vaultDir, PARENT)}`);
      expect(goalBlock).toContain(`## 2. 集客する\n\n目的：席を埋める\n\nノート：${path.join(vaultDir, GOAL)}`);
      expect(tco.json<{ goal: { path: string; source: string } }>('context', taskId).goal).toEqual({ path: GOAL, name: '集客する', source: 'project' });
      expect(await pluginPrompt(page, taskPath)).toBe(`${goalBlock}\n\n${progress}${SEPARATOR}${request}`);
    }
  } finally {
    fs.rmSync(claudeDir, { recursive: true, force: true });
  }
});
