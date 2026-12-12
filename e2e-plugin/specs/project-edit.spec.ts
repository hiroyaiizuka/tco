import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { enableGoalsAndAiTasks, pluginPrompt, writeNotes } from '../helpers/aiTasks';
import { openGoalTree, waitForIndexed } from '../helpers/goals';
import { openProjectEditDialog } from '../helpers/projects';

// LEV-471 (part 2): `tco project edit` changes status, goal (--goal / --no-goal),
// and AI instructions (updating an existing room, creating a room for a room-less
// project, and migrating a legacy `taskchute_kind: project-instructions` note),
// and Obsidian + the TaskChute plugin reflect every change on the project board,
// in the goal tree, in the project Edit dialog, and in an AI task's initial prompt.

test.use({ vaultSeed: 'fresh', language: 'ja' });

const GOAL_A = 'TaskChute/Goals/Goal - 集客する.md';
const GOAL_B = 'TaskChute/Goals/Goal - 改善する.md';
const ROOMLESS = 'TaskChute/Projects/Project - 部屋なし.md';
const LEGACY_PROJ = 'TaskChute/Projects/Project - 旧形式.md';
const LEGACY_INST = 'TaskChute/Projects/Project - 旧形式 の指示.md';
const TASK_MAIN = 'TaskChute/Tasks/メインの作業.md';
const TASK_ROOMLESS = 'TaskChute/Tasks/部屋なしの作業.md';
const TASK_LEGACY = 'TaskChute/Tasks/旧形式の作業.md';

const NOTES: Array<[string, string]> = [
  [GOAL_A, '---\nstatus: in-progress\n---\n## 目的\n\n席を埋める\n'],
  [GOAL_B, '---\nstatus: todo\n---\n## 目的\n\n品質を上げる\n'],
  [ROOMLESS, '---\nstatus: todo\n---\n# 部屋なし\n'],
  [LEGACY_PROJ, '---\nstatus: todo\nai_instructions: "[[Project - 旧形式 の指示]]"\n---\n# 旧形式\n'],
  [LEGACY_INST, '---\ntaskchute_kind: project-instructions\nproject: "[[Project - 旧形式]]"\nowner: me\n---\n\n旧ルール\n'],
  [TASK_MAIN, '---\ntaskId: tc-task-e2e-pedit-1\nai_task: true\nai_task_host: claude\ntags:\n  - task\n---\n\n## Prompt\n\nメインの作業をする。\n'],
  [TASK_ROOMLESS, '---\ntaskId: tc-task-e2e-pedit-2\nai_task: true\nai_task_host: claude\nproject: "[[Project - 部屋なし]]"\ntags:\n  - task\n---\n\n## Prompt\n\n部屋なしの作業をする。\n'],
  [TASK_LEGACY, '---\ntaskId: tc-task-e2e-pedit-3\nai_task: true\nai_task_host: claude\nproject: "[[Project - 旧形式]]"\ntags:\n  - task\n---\n\n## Prompt\n\n旧形式の作業をする。\n'],
];

interface Edited {
  success: boolean;
  changed: boolean;
  changedFields: string[];
  project: { path: string; status: string; goal: { path: string } | null; hasInstructions: boolean; linkValue: string };
  instructions: { path: string; body: string } | null;
  room: { path: string; agents: string; claude: string; memory: string; sources: string } | null;
}

/** Each project under each goal in the plugin's goal tree. */
function readTreeProjects(page: Page): Promise<Record<string, string[]>> {
  return page.evaluate(() => {
    interface PluginGoalNode {
      goal: { path: string };
      children: PluginGoalNode[];
      projects: Array<{ path: string }>;
    }
    const leaf = window.app.workspace.getLeavesOfType('taskchute-goal-tree')[0] as { view?: { tree?: PluginGoalNode[] } } | undefined;
    const byGoal: Record<string, string[]> = {};
    const walk = (nodes: readonly PluginGoalNode[]): void => {
      for (const node of nodes) {
        if (node.projects.length > 0) {
          byGoal[node.goal.path] = node.projects.map(project => project.path).sort();
        }
        walk(node.children);
      }
    };
    walk(leaf?.view?.tree ?? []);
    return byGoal;
  });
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

async function openProjectBoard(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const app = window.app as unknown as {
      workspace: {
        getLeavesOfType(type: string): Array<{ detach(): void }>;
        getLeaf(newLeaf: boolean): { setViewState(state: { type: string; active: boolean }): Promise<void> };
      };
    };
    for (const existing of app.workspace.getLeavesOfType('taskchute-project-board')) existing.detach();
    await app.workspace.getLeaf(true).setViewState({ type: 'taskchute-project-board', active: true });
  });
}

async function waitForFrontmatter(page: Page, filePath: string, key: string, expected: unknown): Promise<void> {
  await expect.poll(() => page.evaluate(([p, k]) => {
    const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: Record<string, unknown> } | null } };
    return app.metadataCache.getCache(p)?.frontmatter?.[k] ?? null;
  }, [filePath, key] as const)).toBe(expected);
}

test('tco project edit updates board status, goal tree, Edit dialog instructions, room creation, and legacy migration', async ({ obsidian, tco }) => {
  const { page, vaultDir } = obsidian;
  const claudeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tco-plugin-e2e-pedit-'));
  try {
    const claude = path.join(claudeDir, 'claude');
    fs.writeFileSync(claude, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    await writeNotes(page, NOTES);
    await enableGoalsAndAiTasks(page, claude);

    // 1. Add a project with an empty AI room, link a task, then edit status, goal, and instructions.
    const added = tco.json<{ project: { path: string; linkValue: string } }>('project', 'add', 'Launch', '--goal', '集客する');
    const mainProj = added.project.path;
    await waitForIndexed(page, mainProj);
    expect(tco.json<{ changed: string[] }>('edit', 'tc-task-e2e-pedit-1', '--project', added.project.linkValue).changed).toEqual(['project']);
    await waitForFrontmatter(page, TASK_MAIN, 'project', added.project.linkValue);

    const edited = tco.json<Edited>(
      'project', 'edit', 'Launch',
      '--status', 'in-progress',
      '--goal', '改善する',
      '--instructions', '日本語で簡潔に答える。',
    );
    expect(edited).toMatchObject({
      changed: true,
      changedFields: ['status', 'goal', 'instructions'],
      project: { status: 'in-progress', goal: { path: GOAL_B }, hasInstructions: true },
      room: null,
    });
    await waitForFrontmatter(page, mainProj, 'status', 'in-progress');
    await waitForFrontmatter(page, mainProj, 'goal', '[[Goal - 改善する]]');

    // Board shows updated status column.
    await openProjectBoard(page);
    await expect(page.locator(`.project-board-card[data-path="${mainProj}"]`)).toHaveAttribute('data-status', 'in-progress');

    // Goal tree shows project under GOAL_B, and linked AI task gets GOAL_B + updated instructions.
    await reopenGoalTree(page);
    await expect.poll(() => readTreeProjects(page)).toEqual({ [GOAL_B]: [mainProj] });
    await expect.poll(() => pluginPrompt(page, TASK_MAIN)).toContain('品質を上げる');
    await expect.poll(() => pluginPrompt(page, TASK_MAIN)).toContain('日本語で簡潔に答える。');

    // Edit dialog shows the instructions written by tco project edit.
    const dialog1 = await openProjectEditDialog(page, mainProj);
    expect(await dialog1.locator('.project-instructions-input').inputValue()).toBe('日本語で簡潔に答える。');
    await dialog1.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await expect(dialog1).toBeHidden();

    // Clear goal (--no-goal) and instructions (--instructions ''), and move status to done.
    const cleared = tco.json<Edited>('project', 'edit', 'Launch', '--status', 'done', '--no-goal', '--instructions', '');
    expect(cleared).toMatchObject({ changed: true, changedFields: ['status', 'goal', 'instructions'] });
    await waitForFrontmatter(page, mainProj, 'status', 'done');
    await waitForFrontmatter(page, mainProj, 'goal', null);

    await openProjectBoard(page);
    await expect(page.locator(`.project-board-card[data-path="${mainProj}"]`)).toHaveAttribute('data-status', 'done');
    await reopenGoalTree(page);
    await expect.poll(() => readTreeProjects(page)).toEqual({});
    await expect.poll(() => pluginPrompt(page, TASK_MAIN)).toBe('メインの作業をする。');

    const dialogCleared = await openProjectEditDialog(page, mainProj);
    expect(await dialogCleared.locator('.project-instructions-input').inputValue()).toBe('');
    await dialogCleared.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await expect(dialogCleared).toBeHidden();

    // 2. Room-less project: --instructions creates an AI room, reflected in dialog and AI task prompt.
    const roomCreated = tco.json<Edited>('project', 'edit', '部屋なし', '--instructions', '部屋なしのルール。');
    expect(roomCreated).toMatchObject({
      changed: true,
      changedFields: ['instructions'],
      room: { path: 'TaskChute/AI/Projects/Project - 部屋なし' },
    });
    await waitForFrontmatter(page, ROOMLESS, 'ai_instructions', '[[TaskChute/AI/Projects/Project - 部屋なし/AGENTS]]');
    await expect.poll(() => pluginPrompt(page, TASK_ROOMLESS)).toContain('部屋なしのルール。');
    const dialogRoomless = await openProjectEditDialog(page, ROOMLESS);
    expect(await dialogRoomless.locator('.project-instructions-input').inputValue()).toBe('部屋なしのルール。');
    await dialogRoomless.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await expect(dialogRoomless).toBeHidden();

    // 3. Legacy instructions note: --instructions migrates it to a new AI room and trashes the old note.
    const migrated = tco.json<Edited>('project', 'edit', '旧形式', '--instructions', '移行後の新ルール。');
    expect(migrated).toMatchObject({
      changed: true,
      changedFields: ['instructions'],
      room: { path: 'TaskChute/AI/Projects/Project - 旧形式' },
    });
    expect(fs.existsSync(path.join(vaultDir, LEGACY_INST))).toBe(false);
    expect(fs.existsSync(path.join(vaultDir, '.trash/Project - 旧形式 の指示.md'))).toBe(true);
    expect(fs.readFileSync(path.join(vaultDir, migrated.room!.agents), 'utf8')).toBe('---\nowner: me\n---\n\n移行後の新ルール。\n');
    await waitForFrontmatter(page, LEGACY_PROJ, 'ai_instructions', '[[TaskChute/AI/Projects/Project - 旧形式/AGENTS]]');
    await expect.poll(() => pluginPrompt(page, TASK_LEGACY)).toContain('移行後の新ルール。');
    const dialogLegacy = await openProjectEditDialog(page, LEGACY_PROJ);
    expect(await dialogLegacy.locator('.project-instructions-input').inputValue()).toBe('移行後の新ルール。');
    await dialogLegacy.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await expect(dialogLegacy).toBeHidden();
  } finally {
    fs.rmSync(claudeDir, { recursive: true, force: true });
  }
});
