import fs from 'node:fs';
import path from 'node:path';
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

/** The path Obsidian gives the note at `filePath`, however it spells the name's Unicode, once it is indexed. */
async function obsidianPath(page: Page, filePath: string): Promise<string> {
  const handle = await page.waitForFunction(p => {
    const app = window.app as unknown as {
      vault: { getMarkdownFiles(): Array<{ path: string }> };
      metadataCache: { getCache(path: string): { frontmatter?: unknown; headings?: unknown } | null };
    };
    const file = app.vault.getMarkdownFiles().find(f => f.path.normalize('NFC') === p.normalize('NFC'));
    const cache = file && app.metadataCache.getCache(file.path);
    return cache && (cache.frontmatter || cache.headings) ? file.path : null;
  }, filePath);
  return handle.jsonValue() as Promise<string>;
}

/** Code points past ASCII as \uXXXX, so NFC and NFD spellings read differently in a failure. */
function codePoints(text: string | undefined): string | undefined {
  return text?.replace(/[^\x20-\x7e]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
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
  const { page, vaultDir } = obsidian;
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

  // Goal notes named in NFD, as some macOS tools and sync clients name files; the second shares its name, in NFC, with an old note.
  const nfdGoals = ['TaskChute/Goals/Goal - ガイド.md', 'TaskChute/Goals/Goal - ブログ.md'].map(p => p.normalize('NFD'));
  for (const goalPath of nfdGoals) fs.writeFileSync(path.join(vaultDir, goalPath), '---\nstatus: todo\n---\n');
  fs.writeFileSync(path.join(vaultDir, 'Archive/Goal - ブログ.md'.normalize('NFC')), '# an old note\n');
  const [guide, blog] = await Promise.all(nfdGoals.map(goalPath => obsidianPath(page, goalPath)));
  await obsidianPath(page, 'Archive/Goal - ブログ.md');

  const own = tco.json<Added>('add', 'Own task', '--goal', 'Alpha Goal');
  const dupTask = tco.json<Added>('add', 'Dup task', '--goal', dup);
  const caseTask = tco.json<Added>('add', 'Case task', '--goal', 'Case Goal');
  const overrides = tco.json<Added>('add', 'Overrides', '--project', 'Project - Launch', '--goal', 'Alpha Goal');
  const carried = tco.json<Added>('add', 'Carried', '--project', 'Project - Launch', '--goal', 'Beta Goal');
  const moved = tco.json<Added>('add', 'Moved', '--goal', 'Alpha Goal');
  const unlinked = tco.json<Added>('add', 'Unlinked', '--goal', 'Alpha Goal');
  const guideTask = tco.json<Added>('add', 'Guide task', '--goal', 'ガイド');
  const blogTask = tco.json<Added>('add', 'Blog task', '--goal', 'ブログ');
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
  await waitForIndexed(page, guideTask.filePath);
  await waitForIndexed(page, blogTask.filePath);

  // For the NFD-named goals: the link the plugin would write, which spellings of it Obsidian resolves, and tco's link.
  const nfd = await page.evaluate(pairs => {
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(p: string): unknown };
      metadataCache: {
        fileToLinktext(file: unknown, sourcePath: string, omitMdExtension?: boolean): string;
        getFirstLinkpathDest(linkpath: string, sourcePath: string): { path: string } | null;
        getCache(path: string): { frontmatter?: Record<string, unknown> } | null;
      };
    };
    return pairs.map(([taskPath, goalPath]) => {
      const linktext = app.metadataCache.fileToLinktext(app.vault.getAbstractFileByPath(goalPath), taskPath, true);
      const resolves = (text: string) => app.metadataCache.getFirstLinkpathDest(text, taskPath)?.path ?? null;
      return {
        goal: goalPath,
        plugin: `[[${linktext}]]`,
        nfcResolves: resolves(linktext.normalize('NFC')),
        nfdResolves: resolves(linktext.normalize('NFD')),
        tco: app.metadataCache.getCache(taskPath)?.frontmatter?.goal,
      };
    });
  }, [[guideTask.filePath, guide], [blogTask.filePath, blog]] as Array<[string, string]>);
  expect(nfd.map(n => codePoints(String(n.tco))), codePoints(JSON.stringify(nfd)))
    .toEqual(nfd.map(n => codePoints(n.plugin)));

  await openGoalTree(page);
  const expected = {
    [alpha]: [`${overrides.filePath} (task)`, `${own.filePath} (task)`].sort(),
    [beta]: [`${carried.filePath} (project)`, `${moved.filePath} (task)`].sort(),
    [dup]: [`${dupTask.filePath} (task)`],
    [caseGoal]: [`${caseTask.filePath} (task)`],
    [guide]: [`${guideTask.filePath} (task)`],
    [blog]: [`${blogTask.filePath} (task)`],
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
    [guideTask.filePath, guide],
    [blogTask.filePath, blog],
  ] as Array<[string, string]>);
  expect(lines.map(line => [line.path, codePoints(line.tco)]), `Obsidian's goal paths: ${codePoints(guide)}, ${codePoints(blog)}`)
    .toEqual(lines.map(line => [line.path, codePoints(line.plugin)]));
});
