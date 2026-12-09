import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { enableGoalsAndAiTasks, pluginPrompt, writeNotes } from '../helpers/aiTasks';
import { enableGoals, openGoalTree, waitForIndexed } from '../helpers/goals';
import { openProjectEditDialog } from '../helpers/projects';
import { PLUGIN_ID } from '../obsidian/paths';

// LEV-471: `tco project add` makes the note the plugin makes when a person
// creates a project on its board, links a goal and saves AI instructions
// (ProjectBoardService.createProject, saveProjectGoal's setNoteGoal, then
// ProjectInstructionsStore.save making the AI room), with and without a project
// template. The plugin needs text to make a room, so its notes are compared with
// the room's path swapped for tco's, and its rooms file by file but AGENTS.md.
// Without a license (as CI runs) the board shows tco's projects; with the license
// stubbed, an AI task linked by `tco edit --project <linkValue>` gets the goal,
// and once AGENTS.md has text, the instructions, as tco context prints them.

test.use({ vaultSeed: 'fresh', language: 'ja' });

const SEPARATOR = '\n\n---\n\n';
const PARENT = 'TaskChute/Goals/Goal - 講座を出す.md';
const GOAL = 'TaskChute/Goals/Goal - 集客する.md';
const TEMPLATE = 'Templates/Project.md';
const NAMED_TASK = 'TaskChute/Tasks/LP の文.md';
const PATH_TASK = 'TaskChute/Tasks/同名の文.md';
const INSTRUCTIONS = '日本語で答える。\n\n# 守ること\n- npm に出す前に必ず聞く。';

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
  project: { path: string; name: string; status: string; goal: { path: string } | null; hasInstructions: boolean; linkValue: string };
  template: string | null;
  room: { path: string; agents: string; claude: string; memory: string; sources: string };
  warnings: unknown[];
}

interface PluginProject {
  path: string;
  /** The room's AGENTS.md. */
  agents: string;
}

/**
 * A project made the way a person makes one on the board: createProject, then,
 * with a goal, saveProjectGoal's setNoteGoal (GoalLinks.ts), then the dialog's
 * instructions saved (or emptied) with the board's own ProjectInstructionsStore,
 * which makes the room on the first save.
 */
async function pluginCreateProject(page: Page, title: string, status: string, goalPath: string, instructions: string[]): Promise<PluginProject> {
  return page.evaluate(async ([name, column, goal, texts]) => {
    const app = window.app as unknown as {
      workspace: { getLeaf(newLeaf: boolean): { setViewState(state: { type: string; active: boolean }): Promise<void>; view: unknown; detach(): void } };
      vault: { getAbstractFileByPath(path: string): unknown };
      metadataCache: {
        fileToLinktext(file: unknown, sourcePath: string, omitMdExtension?: boolean): string;
        getFileCache(file: unknown): { frontmatter?: Record<string, unknown> } | null;
      };
      fileManager: { processFrontMatter(file: unknown, fn: (fm: Record<string, unknown>) => void): Promise<void> };
    };
    const leaf = app.workspace.getLeaf(true);
    await leaf.setViewState({ type: 'taskchute-project-board', active: true });
    const board = leaf.view as {
      boardService: { createProject(input: { title: string; status: string }): Promise<{ path: string; file: unknown }> };
      instructionsStore: { save(file: unknown, text: string): Promise<{ path: string } | null> };
    };
    const item = await board.boardService.createProject({ title: name, status: column });
    const goalFile = app.vault.getAbstractFileByPath(goal);
    await app.fileManager.processFrontMatter(item.file, fm => {
      fm.goal = `[[${app.metadataCache.fileToLinktext(goalFile, item.path, true)}]]`;
    });
    let agents: { path: string } | null = null;
    for (const text of texts) {
      // A later save finds the room by the note's ai_instructions, so wait until Obsidian has indexed it.
      for (let waited = 0; agents && !app.metadataCache.getFileCache(item.file)?.frontmatter?.ai_instructions; waited += 50) {
        if (waited > 10_000) throw new Error('Obsidian never indexed ai_instructions');
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      agents = await board.instructionsStore.save(item.file, text);
    }
    leaf.detach();
    if (!agents) throw new Error('the plugin made no AI room');
    return { path: item.path, agents: agents.path };
  }, [title, status, goalPath, instructions] as const);
}

/** Whether the board's ProjectInstructionsStore says each project has AI instructions (its 📜). */
async function pluginHasInstructions(page: Page, projectPaths: string[]): Promise<boolean[]> {
  return page.evaluate(async paths => {
    const app = window.app as unknown as {
      workspace: { getLeaf(newLeaf: boolean): { setViewState(state: { type: string; active: boolean }): Promise<void>; view: unknown; detach(): void } };
      vault: { getAbstractFileByPath(path: string): unknown };
    };
    const leaf = app.workspace.getLeaf(true);
    await leaf.setViewState({ type: 'taskchute-project-board', active: true });
    const store = (leaf.view as { instructionsStore: { hasInstructions(file: unknown): boolean } }).instructionsStore;
    const answers = paths.map(p => store.hasInstructions(app.vault.getAbstractFileByPath(p)));
    leaf.detach();
    return answers;
  }, projectPaths);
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

test('tco project add makes the note and the AI room the plugin makes; the plugin shows them, and a linked task gets the goal and the instructions', async ({ obsidian, tco }) => {
  const { page, vaultDir } = obsidian;
  const read = (file: string): string => fs.readFileSync(path.join(vaultDir, file), 'utf8');
  const roomOf = (agents: string): string => agents.slice(0, -'/AGENTS.md'.length);
  /** The plugin's note with its room's path where tco's room is. */
  const withTcoRoom = (plugin: PluginProject, added: Added): string => {
    const pluginLink = `ai_instructions: "[[${roomOf(plugin.agents)}/AGENTS]]"\n`;
    expect(read(plugin.path)).toContain(pluginLink);
    return read(plugin.path).replace(pluginLink, `ai_instructions: "[[${added.room.path}/AGENTS]]"\n`);
  };
  const claudeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tco-plugin-e2e-claude-'));
  try {
    const claude = path.join(claudeDir, 'claude');
    fs.writeFileSync(claude, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    await writeNotes(page, NOTES);
    await enableGoals(page);
    expect(await page.evaluate(id => (window.app.plugins.plugins[id] as { licenseManager: { isActive(): boolean } }).licenseManager.isActive(), PLUGIN_ID),
      'CI runs the plugin without a license').toBe(false);

    // No template: the plugin's project, tco's next to it (" 1"), and the plugin's after that (" 2"), whose instructions are then emptied.
    const pluginPlain = await pluginCreateProject(page, 'Launch', 'todo', GOAL, ['x']);
    const plain = tco.json<Added>('project', 'add', 'Launch', '--goal', '集客する');
    const pluginEmptied = await pluginCreateProject(page, 'Launch', 'todo', GOAL, ['x', '']);
    expect([pluginPlain.path, plain.project.path, pluginEmptied.path]).toEqual([
      'TaskChute/Projects/Project - Launch.md',
      'TaskChute/Projects/Project - Launch 1.md',
      'TaskChute/Projects/Project - Launch 2.md',
    ]);
    expect([roomOf(pluginPlain.agents), plain.room.path, roomOf(pluginEmptied.agents)]).toEqual([
      'TaskChute/AI/Projects/Project - Launch',
      'TaskChute/AI/Projects/Project - Launch 1',
      'TaskChute/AI/Projects/Project - Launch 2',
    ]);
    expect(plain.template).toBeNull();
    expect(read(plain.project.path)).toBe(withTcoRoom(pluginPlain, plain));

    // The room: CLAUDE.md and sources/ as the plugin's; AGENTS.md empty as the plugin's emptied one; MEMORY.md is tco's.
    const pluginRoom = roomOf(pluginPlain.agents);
    expect(fs.readdirSync(path.join(vaultDir, pluginRoom)).sort()).toEqual(['AGENTS.md', 'CLAUDE.md', 'sources']);
    expect(read(plain.room.claude)).toBe(read(`${pluginRoom}/CLAUDE.md`));
    expect([fs.readdirSync(path.join(vaultDir, plain.room.sources)), fs.readdirSync(path.join(vaultDir, pluginRoom, 'sources'))]).toEqual([[], []]);
    expect([read(pluginPlain.agents), read(pluginEmptied.agents), read(plain.room.agents), read(plain.room.memory)]).toEqual(['x\n', '', '', '']);

    // The configured template: its title, order and created dropped, its status replaced, its own key and body kept.
    await setProjectTemplate(page, TEMPLATE);
    const pluginTemplated = await pluginCreateProject(page, '計画', 'in-progress', GOAL, ['x']);
    const templated = tco.json<Added>('project', 'add', '計画', '--status', 'in-progress', '--goal', GOAL);
    expect(templated).toMatchObject({ project: { path: 'TaskChute/Projects/Project - 計画 1.md' }, template: TEMPLATE, warnings: [] });
    expect(read(templated.project.path)).toContain('owner: 自分\n');
    expect(read(templated.project.path)).toContain('# 計画\n\n- [ ] 最初の一歩\n');
    expect(read(templated.project.path)).toBe(withTcoRoom(pluginTemplated, templated));
    await setProjectTemplate(page, '');

    const twin = tco.json<Added>('project', 'add', '同名', '--goal', '集客する');
    expect(twin.project.linkValue).toBe('[[TaskChute/Projects/Project - 同名]]');
    const added = [plain, templated, twin];
    for (const { project } of added) await waitForIndexed(page, project.path);

    // An empty AGENTS.md is no instructions to the plugin, as with the room it emptied itself.
    await expect.poll(() => pluginHasInstructions(page, [pluginPlain.path, pluginEmptied.path, ...added.map(({ project }) => project.path)]))
      .toEqual([true, false, false, false, false]);

    // The board, opened now, draws tco's projects in their columns under their names, without the 📜 of instructions.
    await page.evaluate(async () => {
      const app = window.app as unknown as { workspace: { getLeaf(newLeaf: boolean): { setViewState(state: { type: string; active: boolean }): Promise<void> } } };
      await app.workspace.getLeaf(true).setViewState({ type: 'taskchute-project-board', active: true });
    });
    await expect(page.locator(`.project-board-card[data-path="${pluginPlain.path}"] .project-board-card__instructions-mark`)).toBeVisible();
    for (const { project } of added) {
      const card = page.locator(`.project-board-card[data-path="${project.path}"]`);
      await expect(card).toHaveAttribute('data-status', project.status);
      await expect(card.locator('.project-board-card__title')).toHaveText(project.name);
      await expect(card.locator('.project-board-card__instructions-mark')).toHaveCount(0);
    }

    // From here the license is stubbed, so the plugin runs AI tasks and shows the instructions field.
    await enableGoalsAndAiTasks(page, claude);
    expect(tco.json<{ changed: string[] }>('edit', 'tc-task-e2e-padd-1', '--project', plain.project.linkValue).changed).toEqual(['project']);
    expect(tco.json<{ changed: string[] }>('edit', 'tc-task-e2e-padd-2', '--project', twin.project.linkValue).changed).toEqual(['project']);
    await waitForProjectLink(page, NAMED_TASK, plain.project.linkValue);
    await waitForProjectLink(page, PATH_TASK, twin.project.linkValue);

    await openGoalTree(page);
    await expect.poll(() => readTreeProjects(page)).toEqual({
      [GOAL]: {
        [pluginPlain.path]: [],
        [plain.project.path]: [NAMED_TASK],
        [pluginEmptied.path]: [],
        [pluginTemplated.path]: [],
        [templated.project.path]: [],
        [twin.project.path]: [PATH_TASK],
      },
    });

    // The first prompt the plugin gives each task starts with tco context's goal path, and nothing from the empty AGENTS.md.
    const progress = '終わったら、最後の報告の終わりに、この作業で「集客する」の達成ラインにどこまで近づいたかを書いてください。';
    const goalBlocks: Record<string, string> = {};
    for (const [taskId, taskPath, request] of [
      ['tc-task-e2e-padd-1', NAMED_TASK, 'LP の文を書く。'],
      ['tc-task-e2e-padd-2', PATH_TASK, '同名の文を書く。'],
    ]) {
      const context = tco.run('context', taskId, '--format', 'prompt');
      expect(context.status, context.stderr).toBe(0);
      const goalBlock = context.stdout.slice(0, -1);
      expect(goalBlock).toContain(`## 1. 講座を出す\n\n目的：受講者に tco を配る\n\nノート：${path.join(vaultDir, PARENT)}`);
      expect(goalBlock).toContain(`## 2. 集客する\n\n目的：席を埋める\n\nノート：${path.join(vaultDir, GOAL)}`);
      expect(tco.json<{ goal: unknown; instructions: unknown }>('context', taskId)).toMatchObject({
        goal: { path: GOAL, name: '集客する', source: 'project' },
        instructions: null,
      });
      expect(await pluginPrompt(page, taskPath)).toBe(`${goalBlock}\n\n${progress}${SEPARATOR}${request}`);
      goalBlocks[taskId] = goalBlock;
    }

    // Text written in tco's AGENTS.md (by hand, outside Obsidian) is the project's instructions to the plugin and to tco alike.
    fs.writeFileSync(path.join(vaultDir, plain.room.agents), `${INSTRUCTIONS}\n`);
    await expect.poll(() => pluginPrompt(page, NAMED_TASK)).toContain('# Project instructions');
    const [goalBlock, instructionsBlock, ...rest] = tco.run('context', 'tc-task-e2e-padd-1', '--format', 'prompt').stdout.slice(0, -1).split(SEPARATOR);
    expect([goalBlock, rest]).toEqual([goalBlocks['tc-task-e2e-padd-1'], []]);
    expect(instructionsBlock).toBe(`# Project instructions\n\nStanding instructions for the project "Launch 1". Follow them throughout this task.\n\n${INSTRUCTIONS}`);
    expect(await pluginPrompt(page, NAMED_TASK)).toBe([`${goalBlock}\n\n${progress}`, instructionsBlock, 'LP の文を書く。'].join(SEPARATOR));
    expect(tco.json<{ instructions: unknown }>('project', 'show', plain.project.path).instructions).toEqual({ path: plain.room.agents, body: INSTRUCTIONS });

    // The project's Edit dialog shows the same text in its AI instructions field.
    const dialog = await openProjectEditDialog(page, plain.project.path);
    expect(await dialog.locator('.project-instructions-input').inputValue()).toBe(INSTRUCTIONS);
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();
  } finally {
    fs.rmSync(claudeDir, { recursive: true, force: true });
  }
});
