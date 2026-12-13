import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { createGoalViaModal, enableGoals, openGoalTree, waitForIndexed } from '../helpers/goals';

// LEV-478: subtasks written by `tco add --parent` / `tco edit --no-parent`
// appear nested in the plugin's GoalTreeView (project tasks, goal-direct tasks,
// and multi-level grandchildren), match Obsidian's fileToLinktext (including
// duplicate note names across folders), and unlink back to top-level tasks.

test.use({ vaultSeed: 'fresh' });

interface AddedTask {
  taskId: string;
  filePath: string;
  parent?: { taskId: string | null; title: string; filePath: string };
}

interface SimpleTaskNode {
  path: string;
  name: string;
  subtasks: SimpleTaskNode[];
}

interface GoalTaskTree {
  projects: Record<string, SimpleTaskNode[]>;
  tasks: SimpleTaskNode[];
}

async function waitForParentTask(page: Page, filePath: string, expected: string | null): Promise<void> {
  await expect.poll(() => page.evaluate(p => {
    const app = window.app as unknown as {
      metadataCache: { getCache(path: string): { frontmatter?: Record<string, unknown> } | null };
    };
    const fm = app.metadataCache.getCache(p)?.frontmatter;
    return fm ? (fm.parent_task ?? null) : 'not indexed';
  }, filePath)).toBe(expected);
}

async function readGoalTaskTree(page: Page, goalPath: string): Promise<GoalTaskTree | null> {
  return page.evaluate(targetGoalPath => {
    interface PluginTaskNode { path: string; name: string; subtasks: PluginTaskNode[] }
    interface PluginProjectNode { path: string; tasks: PluginTaskNode[] }
    interface PluginGoalNode {
      goal: { path: string };
      children: PluginGoalNode[];
      projects: PluginProjectNode[];
      tasks: PluginTaskNode[];
    }
    const leaf = window.app.workspace.getLeavesOfType('taskchute-goal-tree')[0] as
      | { view?: { tree?: PluginGoalNode[] } } |
      undefined;
    const simplify = (tasks: readonly PluginTaskNode[]): SimpleTaskNode[] =>
      tasks.map(t => ({ path: t.path, name: t.name, subtasks: simplify(t.subtasks) }));
    const find = (nodes: readonly PluginGoalNode[]): PluginGoalNode | null => {
      for (const n of nodes) {
        if (n.goal.path === targetGoalPath) return n;
        const found = find(n.children);
        if (found) return found;
      }
      return null;
    };
    const node = find(leaf?.view?.tree ?? []);
    if (!node) return null;
    const projects: Record<string, SimpleTaskNode[]> = {};
    for (const p of node.projects) projects[p.path] = simplify(p.tasks);
    return { projects, tasks: simplify(node.tasks) };
  }, goalPath);
}

function rowByExactLink(page: Page, exactLinkName: string) {
  const link = page.getByRole('link', { name: exactLinkName, exact: true });
  return page.locator('.goal-tree__row').filter({ has: link });
}

async function expandRow(page: Page, exactLinkName: string): Promise<void> {
  const row = rowByExactLink(page, exactLinkName);
  await expect(row).toBeVisible();
  const toggle = row.locator('.goal-tree__toggle');
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
    await toggle.click();
  }
}

test('tco subtasks nest in GoalTreeView (project, goal-direct, multi-level), match fileToLinktext, and unlink with --no-parent', async ({
  obsidian,
  tco,
}) => {
  const { page } = obsidian;
  await enableGoals(page);
  const alphaGoal = await createGoalViaModal(page, { name: 'Alpha Goal' });

  const launchProject = 'TaskChute/Projects/Project - Launch.md';
  const duplicateNote = 'Archive/Parent Task.md';
  await page.evaluate(async ([projectPath, dupPath]) => {
    const app = window.app as unknown as {
      vault: {
        getAbstractFileByPath(p: string): unknown;
        createFolder(p: string): Promise<void>;
        create(p: string, data: string): Promise<unknown>;
      };
    };
    for (const dir of ['TaskChute/Projects', 'TaskChute/Tasks', 'Archive']) {
      if (!app.vault.getAbstractFileByPath(dir)) await app.vault.createFolder(dir);
    }
    await app.vault.create(projectPath, '---\nstatus: in-progress\ngoal: "[[Goal - Alpha Goal]]"\n---\n# Launch\n');
    await app.vault.create(dupPath, '# duplicate note outside tasks\n');
  }, [launchProject, duplicateNote] as const);
  await waitForIndexed(page, launchProject);

  // 1. Project task -> child -> grandchild (Parent Task shares basename with Archive/Parent Task.md)
  const parent = tco.json<AddedTask>('add', 'Parent Task', '--project', '[[Project - Launch]]');
  await waitForIndexed(page, parent.filePath);

  const child = tco.json<AddedTask>('add', 'Child Task', '--parent', parent.taskId);
  await waitForParentTask(page, child.filePath, '[[TaskChute/Tasks/Parent Task]]');

  const grandchild = tco.json<AddedTask>('add', 'Grandchild Task', '--parent', child.taskId);
  await waitForParentTask(page, grandchild.filePath, '[[Child Task]]');

  // 2. Goal-direct parent -> child
  const directParent = tco.json<AddedTask>('add', 'Direct Parent', '--goal', 'Alpha Goal');
  await waitForIndexed(page, directParent.filePath);

  const directChild = tco.json<AddedTask>('add', 'Direct Child', '--parent', directParent.taskId);
  await waitForParentTask(page, directChild.filePath, '[[Direct Parent]]');

  // 3. Verify Obsidian's metadataCache.fileToLinktext & getFirstLinkpathDest match tco's parent_task links
  const linkChecks = await page.evaluate(pairs => {
    const app = window.app as unknown as {
      vault: { getAbstractFileByPath(p: string): unknown };
      metadataCache: {
        fileToLinktext(file: unknown, sourcePath: string, omitMdExtension?: boolean): string;
        getFirstLinkpathDest(linkpath: string, sourcePath: string): { path: string } | null;
        getCache(path: string): { frontmatter?: Record<string, unknown> } | null;
      };
    };
    return pairs.map(([childPath, parentPath]) => {
      const parentFile = app.vault.getAbstractFileByPath(parentPath);
      const pluginLink = `[[${app.metadataCache.fileToLinktext(parentFile, childPath, true)}]]`;
      const tcoLink = app.metadataCache.getCache(childPath)?.frontmatter?.parent_task;
      const inner = typeof tcoLink === 'string' ? tcoLink.replace(/^\[\[|\]\]$/g, '') : '';
      const resolved = app.metadataCache.getFirstLinkpathDest(inner, childPath)?.path ?? null;
      return { childPath, parentPath, pluginLink, tcoLink, resolved };
    });
  }, [
    [child.filePath, parent.filePath],
    [grandchild.filePath, child.filePath],
    [directChild.filePath, directParent.filePath],
  ] as Array<[string, string]>);

  for (const check of linkChecks) {
    expect(check.tcoLink).toBe(check.pluginLink);
    expect(check.resolved).toBe(check.parentPath);
  }

  // 4. Open GoalTreeView and verify tree model + visible nested UI rows
  await openGoalTree(page);
  await expect.poll(() => readGoalTaskTree(page, alphaGoal)).toEqual({
    projects: {
      [launchProject]: [
        {
          path: parent.filePath,
          name: 'Parent Task',
          subtasks: [
            {
              path: child.filePath,
              name: 'Child Task',
              subtasks: [
                { path: grandchild.filePath, name: 'Grandchild Task', subtasks: [] },
              ],
            },
          ],
        },
      ],
    },
    tasks: [
      {
        path: directParent.filePath,
        name: 'Direct Parent',
        subtasks: [
          { path: directChild.filePath, name: 'Direct Child', subtasks: [] },
        ],
      },
    ],
  });

  // Expand project -> Parent Task -> Child Task, and Direct Parent to confirm nested DOM rendering
  await expandRow(page, '📁 Launch');
  await expandRow(page, '📝 Parent Task');
  await expandRow(page, '📝 Child Task');
  await expandRow(page, '📝 Direct Parent');
  for (const title of ['Parent Task', 'Child Task', 'Grandchild Task', 'Direct Parent', 'Direct Child']) {
    await expect(page.getByRole('link', { name: `📝 ${title}`, exact: true })).toBeVisible();
  }

  // 5. Unlink Child Task with --no-parent -> moves back to top-level under Project - Launch (keeping Grandchild)
  tco.json('edit', child.taskId, '--no-parent');
  await waitForParentTask(page, child.filePath, null);

  await expect.poll(() => readGoalTaskTree(page, alphaGoal)).toEqual({
    projects: {
      [launchProject]: [
        {
          path: child.filePath,
          name: 'Child Task',
          subtasks: [
            { path: grandchild.filePath, name: 'Grandchild Task', subtasks: [] },
          ],
        },
        {
          path: parent.filePath,
          name: 'Parent Task',
          subtasks: [],
        },
      ],
    },
    tasks: [
      {
        path: directParent.filePath,
        name: 'Direct Parent',
        subtasks: [
          { path: directChild.filePath, name: 'Direct Child', subtasks: [] },
        ],
      },
    ],
  });

  // Verify DOM after unlinking: Parent Task has no toggle button, Child Task keeps Grandchild Task
  await expect(rowByExactLink(page, '📝 Parent Task').locator('.goal-tree__toggle')).toHaveCount(0);
  await expandRow(page, '📝 Child Task');
  for (const title of ['Parent Task', 'Child Task', 'Grandchild Task', 'Direct Parent', 'Direct Child']) {
    await expect(page.getByRole('link', { name: `📝 ${title}`, exact: true })).toBeVisible();
  }
});
