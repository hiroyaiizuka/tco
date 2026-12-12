import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { enableGoalsAndAiTasks, pluginPrompt, writeNotes } from '../helpers/aiTasks';
import { createGoalViaModal, enableGoals, openGoalTree, waitForIndexed } from '../helpers/goals';

// LEV-470:
// 1. `tco goal add` creates notes byte-for-byte identical to the plugin's
//    Create Goal modal (both top-level and with --parent & --due).
// 2. `tco goal add` and `tco goal edit` (--parent / --no-parent, --status,
//    --due / --no-due, --purpose, --success-line, --order) are reflected in
//    the plugin's GoalTreeView and in an AI task's initial prompt (pluginPrompt).

test.use({ vaultSeed: 'fresh', language: 'ja' });

interface SimpleGoalNode {
  path: string;
  name: string;
  parentPath: string | null;
  status: string;
  due: string | null;
  order: number | null;
  children: SimpleGoalNode[];
}

interface TcoGoalTreeNode {
  path: string;
  name: string;
  parent: { path: string; name: string } | null;
  status: string;
  due: string | null;
  order: number | null;
  children: TcoGoalTreeNode[];
}

function simplifyTcoTree(nodes: readonly TcoGoalTreeNode[]): SimpleGoalNode[] {
  return nodes.map(node => ({
    path: node.path,
    name: node.name,
    parentPath: node.parent?.path ?? null,
    status: node.status,
    due: node.due,
    order: node.order,
    children: simplifyTcoTree(node.children),
  }));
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

async function readPluginTree(page: Page): Promise<SimpleGoalNode[]> {
  return page.evaluate(() => {
    interface PluginGoalNode {
      goal: { path: string; name: string; parentPath: string | null; status: string; due: string | null; order?: number | null };
      children: PluginGoalNode[];
    }
    const leaf = window.app.workspace.getLeavesOfType('taskchute-goal-tree')[0] as
      | { view?: { tree?: PluginGoalNode[] } } |
      undefined;
    const simplify = (nodes: readonly PluginGoalNode[]): SimpleGoalNode[] => nodes.map(n => ({
      path: n.goal.path,
      name: n.goal.name,
      parentPath: n.goal.parentPath,
      status: n.goal.status,
      due: n.goal.due,
      order: n.goal.order ?? null,
      children: simplify(n.children),
    }));
    return simplify(leaf?.view?.tree ?? []);
  });
}

async function waitForFrontmatter(page: Page, filePath: string, key: string, expected: unknown): Promise<void> {
  await expect.poll(() => page.evaluate(([p, k]) => {
    const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: Record<string, unknown> } | null } };
    return app.metadataCache.getCache(p)?.frontmatter?.[k] ?? null;
  }, [filePath, key] as const)).toBe(expected);
}

test('tco goal add matches plugin modal bytes, and goal add/edit updates GoalTreeView and AI task prompts', async ({ obsidian, tco }) => {
  const { page, vaultDir } = obsidian;
  const read = (file: string): string => fs.readFileSync(path.join(vaultDir, file), 'utf8');
  const claudeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tco-plugin-e2e-gwrite-'));
  try {
    const claude = path.join(claudeDir, 'claude');
    fs.writeFileSync(claude, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

    await enableGoals(page);

    // 1. Byte-for-byte parity between plugin Create Goal modal and `tco goal add`.
    const modalRoot = await createGoalViaModal(page, { name: '親ゴール' });
    const tcoRoot = tco.json<{ goal: { path: string } }>('goal', 'add', '親ゴールTCO');
    expect(read(tcoRoot.goal.path)).toBe(read(modalRoot));

    const modalChild = await createGoalViaModal(page, { name: '子ゴール', parentPath: modalRoot, due: '2026-12-31' });
    const tcoChild = tco.json<{ goal: { path: string } }>(
      'goal', 'add', '子ゴールTCO',
      '--parent', '親ゴール',
      '--due', '2026-12-31',
    );
    expect(read(tcoChild.goal.path)).toBe(read(modalChild));

    // Collision numbering starts from 2.
    const tcoDup = tco.json<{ goal: { path: string } }>('goal', 'add', '親ゴール');
    expect(tcoDup.goal.path).toBe('TaskChute/Goals/Goal - 親ゴール 2.md');

    for (const p of [tcoRoot.goal.path, tcoChild.goal.path, tcoDup.goal.path]) {
      await waitForIndexed(page, p);
    }

    // 2. Edit goals (status, due, parent, purpose, success-line, order) and verify GoalTreeView matches tco goal tree.
    const editedRoot = tco.json<{ changed: boolean }>('goal', 'edit', '親ゴール', '--purpose', '事業を広げる', '--status', 'in-progress');
    expect(editedRoot.changed).toBe(true);

    const editedChild = tco.json<{ changed: boolean; rewrittenSiblings: string[] }>(
      'goal', 'edit', '子ゴールTCO',
      '--status', 'in-progress',
      '--due', '2027-01-15',
      '--purpose', '講座で実演する',
      '--success-line', '受講者 30 人が動かせる',
      '--order', '1',
    );
    expect(editedChild.changed).toBe(true);
    expect(editedChild.rewrittenSiblings).toEqual([modalChild]);

    // Move duplicate root under 親ゴールTCO, then verify --no-parent / --no-due too.
    expect(tco.json<{ changed: boolean }>('goal', 'edit', tcoDup.goal.path, '--parent', '親ゴールTCO').changed).toBe(true);
    expect(tco.json<{ changed: boolean }>('goal', 'edit', modalChild, '--no-due').changed).toBe(true);

    await waitForFrontmatter(page, modalRoot, 'status', 'in-progress');
    await waitForFrontmatter(page, tcoChild.goal.path, 'status', 'in-progress');
    await waitForFrontmatter(page, tcoChild.goal.path, 'due', '2027-01-15');
    await waitForFrontmatter(page, tcoChild.goal.path, 'order', 1);
    await waitForFrontmatter(page, modalChild, 'order', 2);
    await waitForFrontmatter(page, modalChild, 'due', null);
    await waitForFrontmatter(page, tcoDup.goal.path, 'parent_goal', '[[Goal - 親ゴールTCO]]');

    await reopenGoalTree(page);
    const tcoTree = tco.json<{ goals: TcoGoalTreeNode[] }>('goal', 'tree');
    await expect.poll(() => readPluginTree(page)).toEqual(simplifyTcoTree(tcoTree.goals));

    const parentNode = (await readPluginTree(page)).find(n => n.path === modalRoot);
    expect(parentNode?.children.map(c => [c.name, c.order, c.status, c.due])).toEqual([
      ['子ゴールTCO', 1, 'in-progress', '2027-01-15'],
      ['子ゴール', 2, 'todo', null],
    ]);

    // Also verify --no-parent promotes a child goal back to top-level in GoalTreeView.
    expect(tco.json<{ changed: boolean }>('goal', 'edit', tcoDup.goal.path, '--no-parent').changed).toBe(true);
    await waitForFrontmatter(page, tcoDup.goal.path, 'parent_goal', null);
    await reopenGoalTree(page);
    const tcoTreeAfterPromote = tco.json<{ goals: TcoGoalTreeNode[] }>('goal', 'tree');
    await expect.poll(() => readPluginTree(page)).toEqual(simplifyTcoTree(tcoTreeAfterPromote.goals));
    expect((await readPluginTree(page)).some(n => n.path === tcoDup.goal.path)).toBe(true);

    // 3. Verify AI task initial prompt reflects the goal path written by `tco goal add` / `tco goal edit`.
    const taskPath = 'TaskChute/Tasks/講座スライド.md';
    await writeNotes(page, [[
      taskPath,
      '---\ntaskId: tc-task-e2e-gwrite-1\nai_task: true\nai_task_host: claude\ngoal: "[[Goal - 子ゴールTCO]]"\ntags:\n  - task\n---\n\n## Prompt\n\nスライドを作る。\n',
    ]]);
    await enableGoalsAndAiTasks(page, claude);

    const ctxPrompt = tco.run('context', 'tc-task-e2e-gwrite-1', '--format', 'prompt');
    expect(ctxPrompt.status, ctxPrompt.stderr).toBe(0);
    const goalBlock = ctxPrompt.stdout.slice(0, -1);
    expect(goalBlock).toContain('目的：事業を広げる');
    expect(goalBlock).toContain('目的：講座で実演する');
    expect(goalBlock).toContain('達成ライン：受講者 30 人が動かせる');

    const progress = '終わったら、最後の報告の終わりに、この作業で「子ゴールTCO」の達成ラインにどこまで近づいたかを書いてください。';
    await expect.poll(() => pluginPrompt(page, taskPath)).toBe(`${goalBlock}\n\n${progress}\n\n---\n\nスライドを作る。`);

    // 4. LEV-486: `tco goal log` appends a dated entry with a resolvable task wikilink,
    //    leaves frontmatter / GoalTreeView / AI task prompt intact, and survives a later goal edit.
    const logged = tco.json<{
      action: string;
      line: string;
      task: { wikilink: string } | null;
      addedNotesHeading: boolean;
    }>('goal', 'log', '子ゴールTCO', 'スライド初稿を作成した', '--task', 'tc-task-e2e-gwrite-1');
    expect(logged.action).toBe('goal-log');
    expect(logged.addedNotesHeading).toBe(false);
    expect(logged.task?.wikilink).toBe('[[講座スライド]]');
    expect(read(tcoChild.goal.path)).toContain(`\n${logged.line}\n`);

    await expect.poll(() => page.evaluate(([gPath, tPath]) => {
      const app = window.app as unknown as {
        metadataCache: { getFirstLinkpathDest(linkpath: string, sourcePath: string): { path: string } | null };
      };
      return app.metadataCache.getFirstLinkpathDest('講座スライド', gPath)?.path === tPath;
    }, [tcoChild.goal.path, taskPath] as const)).toBe(true);

    // Editing --success-line after logging keeps the logged line intact and updates pluginPrompt.
    expect(tco.json<{ changed: boolean }>('goal', 'edit', '子ゴールTCO', '--success-line', '受講者 40 人が動かせる').changed).toBe(true);
    expect(read(tcoChild.goal.path)).toContain(`\n${logged.line}\n`);
    await expect.poll(() => pluginPrompt(page, taskPath)).toContain('達成ライン：受講者 40 人が動かせる');
  } finally {
    fs.rmSync(claudeDir, { recursive: true, force: true });
  }
});
