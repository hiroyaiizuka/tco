import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { createGoalViaModal, enableGoals, openGoalTree, waitForIndexed } from '../helpers/goals';

// LEV-468: tasks `tco add --goal` / `tco edit --goal` link to a goal show under
// that goal in the plugin's goal tree, and the `goal` line tco writes is the one
// the plugin's setNoteGoal writes (fileToLinktext, then processFrontMatter).

test.use({ vaultSeed: 'fresh' });

interface Added {
  taskId: string;
  filePath: string;
  goal: { path: string; name: string };
  warnings: Array<{ code: string; path: string }>;
}

/** Waits until Obsidian reads the note's `goal` as `value` (null: no goal key). */
async function waitForGoal(page: Page, filePath: string, value: string | null): Promise<void> {
  await expect.poll(() => page.evaluate(p => {
    const app = window.app as unknown as { metadataCache: { getCache(path: string): { frontmatter?: Record<string, unknown> } | null } };
    const frontmatter = app.metadataCache.getCache(p)?.frontmatter;
    return frontmatter ? frontmatter.goal ?? null : 'not indexed';
  }, filePath)).toBe(value);
}

/** Each goal's tasks in the plugin's goal tree, as `<task path> (<task|project>)`, sorted. */
function readTreeTasks(page: Page): Promise<Record<string, string[]>> {
  return page.evaluate(() => {
    interface PluginTaskNode { path: string; goalSource: string | null; subtasks: PluginTaskNode[] }
    interface PluginGoalNode {
      goal: { path: string };
      children: PluginGoalNode[];
      projects: Array<{ tasks: PluginTaskNode[] }>;
      tasks: PluginTaskNode[];
    }
    const leaf = window.app.workspace.getLeavesOfType('taskchute-goal-tree')[0] as { view?: { tree?: PluginGoalNode[] } } | undefined;
    const flatten = (tasks: readonly PluginTaskNode[]): PluginTaskNode[] => tasks.flatMap(t => [t, ...flatten(t.subtasks)]);
    const byGoal: Record<string, string[]> = {};
    const walk = (nodes: readonly PluginGoalNode[]): void => {
      for (const node of nodes) {
        byGoal[node.goal.path] = [...flatten(node.tasks), ...node.projects.flatMap(project => flatten(project.tasks))]
          .map(task => `${task.path} (${task.goalSource})`)
          .sort();
        walk(node.children);
      }
    };
    walk(leaf?.view?.tree ?? []);
    return byGoal;
  });
}

test('tasks tco links with --goal show under their goal in the plugin\'s goal tree, written as setNoteGoal writes them', async ({ obsidian, tco }) => {
  const { page } = obsidian;
  await enableGoals(page);
  const alpha = await createGoalViaModal(page, { name: 'Alpha Goal' });
  const beta = await createGoalViaModal(page, { name: 'Beta Goal' });
  const dup = await createGoalViaModal(page, { name: 'Dup Goal' });
  const caseGoal = await createGoalViaModal(page, { name: 'Case Goal' });

  // Notes outside the goals folder that share a goal's note name: deeper than the goal, and in another letter case.
  const launch = 'TaskChute/Projects/Project - Launch.md';
  await page.evaluate(async projectPath => {
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(p: string): unknown; createFolder(p: string): Promise<void>; create(p: string, data: string): Promise<unknown> };
    };
    for (const dir of ['TaskChute/Projects', 'TaskChute/Tasks', 'Archive', 'Archive/Old', 'Archive/Old/Notes']) {
      if (!app.vault.getAbstractFileByPath(dir)) await app.vault.createFolder(dir);
    }
    await app.vault.create('Archive/Old/Notes/Goal - Dup Goal.md', '# an old note\n');
    await app.vault.create('Archive/goal - case goal.md', '# another old note\n');
    await app.vault.create(projectPath, '---\nstatus: in-progress\ngoal: "[[Goal - Beta Goal]]"\n---\n# Launch\n');
  }, launch);
  await waitForIndexed(page, launch);

  const own = tco.json<Added>('add', 'Own task', '--goal', 'Alpha Goal');
  const dupTask = tco.json<Added>('add', 'Dup task', '--goal', dup);
  const caseTask = tco.json<Added>('add', 'Case task', '--goal', 'Case Goal');
  const overrides = tco.json<Added>('add', 'Overrides', '--project', 'Project - Launch', '--goal', 'Alpha Goal');
  const carried = tco.json<Added>('add', 'Carried', '--project', 'Project - Launch', '--goal', 'Beta Goal');
  const moved = tco.json<Added>('add', 'Moved', '--goal', 'Alpha Goal');
  const unlinked = tco.json<Added>('add', 'Unlinked', '--goal', 'Alpha Goal');
  expect(overrides.warnings).toEqual([expect.objectContaining({ code: 'project-goal-not-inherited', path: launch })]);
  expect(carried.warnings).toEqual([]);

  await waitForGoal(page, moved.filePath, '[[Goal - Alpha Goal]]');
  await waitForGoal(page, unlinked.filePath, '[[Goal - Alpha Goal]]');
  tco.json('edit', moved.taskId, '--goal', 'Beta Goal');
  tco.json('edit', unlinked.taskId, '--no-goal');

  await waitForGoal(page, own.filePath, '[[Goal - Alpha Goal]]');
  await waitForGoal(page, dupTask.filePath, '[[TaskChute/Goals/Goal - Dup Goal]]');
  await waitForGoal(page, caseTask.filePath, '[[TaskChute/Goals/Goal - Case Goal]]');
  await waitForGoal(page, overrides.filePath, '[[Goal - Alpha Goal]]');
  await waitForGoal(page, carried.filePath, null);
  await waitForGoal(page, moved.filePath, '[[Goal - Beta Goal]]');
  await waitForGoal(page, unlinked.filePath, null);

  await openGoalTree(page);
  const expected = {
    [alpha]: [`${overrides.filePath} (task)`, `${own.filePath} (task)`].sort(),
    [beta]: [`${carried.filePath} (project)`, `${moved.filePath} (task)`].sort(),
    [dup]: [`${dupTask.filePath} (task)`],
    [caseGoal]: [`${caseTask.filePath} (task)`],
  };
  await expect.poll(() => readTreeTasks(page)).toEqual(expected);

  // tco goal show agrees with the tree.
  for (const [goalPath, tasks] of Object.entries(expected)) {
    const show = tco.json<{ tasks: Array<{ path: string; source: string }> }>('goal', 'show', goalPath);
    expect(show.tasks.map(task => `${task.path} (${task.source})`).sort()).toEqual(tasks);
  }

  // The plugin's setNoteGoal over each note tco linked writes the very `goal` line tco wrote.
  const lines = await page.evaluate(async notes => {
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(p: string): unknown; read(file: unknown): Promise<string> };
      metadataCache: { fileToLinktext(file: unknown, sourcePath: string, omitMdExtension?: boolean): string };
      fileManager: { processFrontMatter(file: unknown, fn: (fm: Record<string, unknown>) => void): Promise<void> };
    };
    const goalLine = (text: string): string | undefined => text.split('\n').find(line => line.startsWith('goal:'));
    const result: Array<{ path: string; tco?: string; plugin?: string }> = [];
    for (const [taskPath, goalPath] of notes) {
      const file = app.vault.getAbstractFileByPath(taskPath);
      const goal = app.vault.getAbstractFileByPath(goalPath);
      const written = goalLine(await app.vault.read(file));
      await app.fileManager.processFrontMatter(file, fm => {
        fm.goal = `[[${app.metadataCache.fileToLinktext(goal, taskPath, true)}]]`;
      });
      result.push({ path: taskPath, tco: written, plugin: goalLine(await app.vault.read(file)) });
    }
    return result;
  }, [
    [own.filePath, alpha],
    [dupTask.filePath, dup],
    [caseTask.filePath, caseGoal],
    [overrides.filePath, alpha],
    [moved.filePath, beta],
  ] as Array<[string, string]>);
  for (const line of lines) expect(line.tco, line.path).toBe(line.plugin);
});
