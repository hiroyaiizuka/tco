import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { PLUGIN_ID } from '../obsidian/paths';

// LEV-464: goals created by the real TaskChute plugin (3.1.1) via its Create Goal modal
// must be read by `tco goal list` and `tco goal tree` with the exact same tree shape,
// sibling ordering (compareGoals), display names, due dates, project counts, and
// effective task counts as the plugin's GoalTreeView.
// LEV-465: `tco goal show` must list the same child goals, projects, and tasks as that view.

test.use({ vaultSeed: 'fresh' });

interface SimpleGoalNode {
  path: string;
  name: string;
  parentPath: string | null;
  status: string;
  due: string | null;
  order: number | null;
  projectCount: number;
  taskCount: number;
  children: SimpleGoalNode[];
}

interface TcoGoalTreeItem {
  path: string;
  name: string;
  parent: { path: string; name: string } | null;
  status: string;
  due: string | null;
  order: number | null;
  projectCount: number;
  taskCount: number;
  children: TcoGoalTreeItem[];
}

async function waitForIndexed(page: Page, filePath: string): Promise<void> {
  await page.waitForFunction(p => {
    const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: unknown } | null } };
    return !!app.metadataCache.getCache(p)?.frontmatter;
  }, filePath);
}

async function createGoalViaModal(
  page: Page,
  input: { name: string; parentPath?: string; due?: string },
): Promise<string> {
  await page.evaluate(id => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:create-goal`);
  const modal = page.locator('.goal-form-modal');
  await expect(modal).toBeVisible();
  await modal.locator('.goal-form-name').fill(input.name);
  if (input.parentPath) {
    await modal.locator('.goal-form-parent').selectOption(input.parentPath);
  }
  if (input.due) {
    await modal.locator('.goal-form-due').fill(input.due);
  }
  await modal.locator('button.form-button.create').click();
  await expect(modal).toBeHidden();

  const expectedPath = `TaskChute/Goals/Goal - ${input.name}.md`;
  await waitForIndexed(page, expectedPath);
  return expectedPath;
}

function simplifyTcoTree(nodes: readonly TcoGoalTreeItem[]): SimpleGoalNode[] {
  return nodes.map(node => ({
    path: node.path,
    name: node.name,
    parentPath: node.parent?.path ?? null,
    status: node.status,
    due: node.due,
    order: node.order,
    projectCount: node.projectCount,
    taskCount: node.taskCount,
    children: simplifyTcoTree(node.children),
  }));
}

test('goals created by the plugin match tco goal list / tree / show in structure, order, counts, and links', async ({ obsidian, tco }) => {
  const { page } = obsidian;

  // Enable the goal feature and configure goalsFolder in the running plugin.
  await page.evaluate(async id => {
    const plugin = window.app.plugins.plugins[id] as {
      settings: Record<string, unknown>;
      saveSettings(): Promise<void>;
    };
    plugin.settings.goalFeatureEnabled = true;
    plugin.settings.goalsFolder = 'TaskChute/Goals';
    await plugin.saveSettings();
  }, PLUGIN_ID);

  // Create goals using the plugin's own "Create goal" command & modal.
  const betaPath = await createGoalViaModal(page, { name: 'Beta Goal', due: '2026-12-31' });
  const alphaPath = await createGoalViaModal(page, { name: 'Alpha Goal' });
  const child2Path = await createGoalViaModal(page, { name: 'Child Two', parentPath: betaPath });
  const child1Path = await createGoalViaModal(page, { name: 'Child One', parentPath: betaPath });

  // Assign `order` frontmatter via Obsidian's processFrontMatter (as drag-and-drop does)
  // so Beta Goal (order 1) precedes Alpha Goal (order 2), and Child Two (order 1) precedes Child One (no order).
  await page.evaluate(async entries => {
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(p: string): unknown };
      fileManager: { processFrontMatter(f: unknown, fn: (fm: Record<string, unknown>) => void): Promise<void> };
    };
    for (const [p, order] of entries) {
      const file = app.vault.getAbstractFileByPath(p);
      await app.fileManager.processFrontMatter(file, fm => {
        fm.order = order;
      });
    }
  }, [
    [betaPath, 1],
    [alphaPath, 2],
    [child2Path, 1],
  ] as [string, number][]);

  await expect.poll(() => page.evaluate(p => {
    const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: Record<string, unknown> } | null } };
    return app.metadataCache.getCache(p)?.frontmatter?.order ?? null;
  }, child2Path)).toBe(1);

  // Create a project linked to Beta Goal, an inherited task, and a direct task on Child Two.
  await page.evaluate(async () => {
    const app = window.app as unknown as {
      vault: {
        getAbstractFileByPath(p: string): unknown;
        createFolder(p: string): Promise<void>;
        create(p: string, data: string): Promise<unknown>;
      };
    };
    for (const dir of ['TaskChute/Projects', 'TaskChute/Tasks']) {
      if (!app.vault.getAbstractFileByPath(dir)) await app.vault.createFolder(dir);
    }
    await app.vault.create(
      'TaskChute/Projects/Project - Launch.md',
      '---\nstatus: in-progress\ngoal: "[[Goal - Beta Goal]]"\n---\n# Launch\n',
    );
    await app.vault.create(
      'TaskChute/Tasks/Inherited Task.md',
      '---\ntaskId: tc-task-e2e-goal-1\nproject: "[[Project - Launch]]"\ntags:\n  - task\n---\n# Inherited Task\n',
    );
    await app.vault.create(
      'TaskChute/Tasks/Direct Task.md',
      '---\ntaskId: tc-task-e2e-goal-2\ngoal: "[[Goal - Child Two]]"\ntags:\n  - task\n---\n# Direct Task\n',
    );
  });
  await waitForIndexed(page, 'TaskChute/Projects/Project - Launch.md');
  await waitForIndexed(page, 'TaskChute/Tasks/Inherited Task.md');
  await waitForIndexed(page, 'TaskChute/Tasks/Direct Task.md');

  // Open the plugin's Goal Tree view and wait for its internal tree to match all 4 goals.
  await page.evaluate(id => window.app.commands.executeCommandById(id), `${PLUGIN_ID}:open-goal-tree`);
  await expect(page.locator('.goal-tree-view')).toBeVisible();

  const readPluginTree = async (): Promise<SimpleGoalNode[]> => page.evaluate(() => {
    interface PluginTaskNode { subtasks: PluginTaskNode[] }
    interface PluginProjectNode { tasks: PluginTaskNode[] }
    interface PluginGoalNode {
      goal: { path: string; name: string; parentPath: string | null; status: string; due: string | null; order?: number | null };
      children: PluginGoalNode[];
      projects: PluginProjectNode[];
      tasks: PluginTaskNode[];
    }
    const leaf = window.app.workspace.getLeavesOfType('taskchute-goal-tree')[0] as
      | { view?: { tree?: PluginGoalNode[] } } |
      undefined;
    const view = leaf?.view;
    const countTasks = (tasks: readonly PluginTaskNode[]): number =>
      tasks.reduce((sum, task) => sum + 1 + countTasks(task.subtasks), 0);
    const simplify = (nodes: readonly PluginGoalNode[]): SimpleGoalNode[] => nodes.map(n => ({
      path: n.goal.path,
      name: n.goal.name,
      parentPath: n.goal.parentPath,
      status: n.goal.status,
      due: n.goal.due,
      order: n.goal.order ?? null,
      projectCount: n.projects.length,
      taskCount: countTasks(n.tasks) + n.projects.reduce((sum, p) => sum + countTasks(p.tasks), 0),
      children: simplify(n.children),
    }));
    return simplify(view?.tree ?? []);
  });

  await expect.poll(async () => (await readPluginTree()).length).toBe(2);
  await expect.poll(async () => (await readPluginTree())[0]?.taskCount).toBe(1);
  const pluginTree = await readPluginTree();

  // Compare plugin's GoalTreeView tree directly with `tco goal tree --json`.
  const tcoTree = tco.json<{
    success: boolean;
    goalFeature: string;
    goalsFolder: string;
    goals: TcoGoalTreeItem[];
    warnings: unknown[];
  }>('goal', 'tree');

  expect(tcoTree.success).toBe(true);
  expect(tcoTree.goalFeature).toBe('on');
  expect(tcoTree.goalsFolder).toBe('TaskChute/Goals');
  expect(tcoTree.warnings).toEqual([]);
  expect(simplifyTcoTree(tcoTree.goals)).toEqual(pluginTree);

  // Also assert the explicit ordering and counts.
  expect(tcoTree.goals.map(g => g.name)).toEqual(['Beta Goal', 'Alpha Goal']);
  expect(tcoTree.goals[0].children.map(c => c.name)).toEqual(['Child Two', 'Child One']);
  expect(tcoTree.goals[0]).toMatchObject({ due: '2026-12-31', order: 1, projectCount: 1, taskCount: 1 });
  expect(tcoTree.goals[0].children[0]).toMatchObject({ path: child2Path, order: 1, projectCount: 0, taskCount: 1 });
  expect(tcoTree.goals[0].children[1]).toMatchObject({ path: child1Path, order: null, projectCount: 0, taskCount: 0 });

  // Verify `tco goal list --json` and `tco doctor --json`.
  const tcoList = tco.json<{ goals: Array<{ name: string }> }>('goal', 'list');
  expect(tcoList.goals.map(g => g.name)).toEqual(['Beta Goal', 'Child Two', 'Alpha Goal', 'Child One']);

  const doctor = tco.json<{ checks: Array<{ id: string; ok: boolean; message: string }> }>('doctor');
  expect(doctor.checks.find(c => c.id === 'goals')).toEqual({
    id: 'goals',
    ok: true,
    message: 'goalFeatureEnabled is on; TaskChute/Goals found: 4 goal(s), 0 missing/invalid parent(s)',
  });

  // LEV-465: `tco goal show` lists the same child goals, projects, and tasks as the plugin's tree node,
  // and reads purpose / success line under the headings of the plugin's own goal note template.
  await page.evaluate(async p => {
    const app = window.app as unknown as {
      vault: {
        getAbstractFileByPath(path: string): unknown;
        read(file: unknown): Promise<string>;
        modify(file: unknown, data: string): Promise<void>;
      };
    };
    const file = app.vault.getAbstractFileByPath(p);
    const answers = ['Ship the beta', '100 sign-ups'];
    const lines = (await app.vault.read(file)).split('\n');
    const filled = lines.flatMap(line => (/^## /.test(line) && answers.length > 0 ? [line, answers.shift() ?? ''] : [line]));
    await app.vault.modify(file, filled.join('\n'));
  }, betaPath);

  const readPluginNode = (goalPath: string) => page.evaluate(p => {
    interface PluginTaskNode {
      path: string;
      name: string;
      taskId?: string | null;
      goalSource: string | null;
      projectPath?: string | null;
      subtasks: PluginTaskNode[];
    }
    interface PluginGoalNode {
      goal: { path: string };
      children: PluginGoalNode[];
      projects: Array<{ path: string; name: string; status: string; tasks: PluginTaskNode[] }>;
      tasks: PluginTaskNode[];
    }
    const leaf = window.app.workspace.getLeavesOfType('taskchute-goal-tree')[0] as
      | { view?: { tree?: PluginGoalNode[] } } |
      undefined;
    const find = (nodes: readonly PluginGoalNode[]): PluginGoalNode | undefined =>
      nodes.map(n => (n.goal.path === p ? n : find(n.children))).find(Boolean);
    const node = find(leaf?.view?.tree ?? []);
    const flatten = (tasks: readonly PluginTaskNode[]): PluginTaskNode[] => tasks.flatMap(t => [t, ...flatten(t.subtasks)]);
    return {
      children: node?.children.map(c => c.goal.path) ?? [],
      projects: node?.projects.map(({ path, name, status }) => ({ path, name, status })) ?? [],
      tasks: [...flatten(node?.tasks ?? []), ...(node?.projects ?? []).flatMap(project => flatten(project.tasks))]
        .map(t => ({ taskId: t.taskId ?? null, path: t.path, name: t.name, source: t.goalSource, projectPath: t.projectPath ?? null }))
        .sort((a, b) => a.path.localeCompare(b.path)),
    };
  }, goalPath);

  interface TcoGoalShow {
    goal: { path: string; parent: { path: string; name: string } | null };
    purpose: string;
    successLine: string;
    ancestors: Array<{ path: string; name: string }>;
    children: Array<{ path: string }>;
    projects: Array<{ path: string; name: string; status: string }>;
    tasks: Array<{ taskId: string | null; path: string; name: string; source: string; projectPath: string | null }>;
    warnings: unknown[];
  }
  const sortedTasks = (show: TcoGoalShow) => [...show.tasks].sort((a, b) => a.path.localeCompare(b.path));

  await expect.poll(() => tco.json<TcoGoalShow>('goal', 'show', 'Beta Goal').purpose).toBe('Ship the beta');
  const betaShow = tco.json<TcoGoalShow>('goal', 'show', 'Beta Goal');
  const betaNode = await readPluginNode(betaPath);
  expect(betaShow.successLine).toBe('100 sign-ups');
  expect(betaShow.ancestors).toEqual([]);
  expect(betaShow.warnings).toEqual([]);
  expect(betaShow.children.map(c => c.path)).toEqual(betaNode.children);
  expect(betaShow.projects).toEqual(betaNode.projects);
  expect(sortedTasks(betaShow)).toEqual(betaNode.tasks);
  expect(betaShow.tasks).toEqual([{
    taskId: 'tc-task-e2e-goal-1',
    path: 'TaskChute/Tasks/Inherited Task.md',
    name: 'Inherited Task',
    source: 'project',
    projectPath: 'TaskChute/Projects/Project - Launch.md',
  }]);

  const childShow = tco.json<TcoGoalShow>('goal', 'show', child2Path);
  expect(childShow.ancestors).toEqual([{ path: betaPath, name: 'Beta Goal' }]);
  expect(childShow.goal.parent).toEqual({ path: betaPath, name: 'Beta Goal' });
  expect(sortedTasks(childShow)).toEqual((await readPluginNode(child2Path)).tasks);
  expect(childShow.tasks.map(t => [t.taskId, t.source])).toEqual([['tc-task-e2e-goal-2', 'task']]);
});
