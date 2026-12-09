/**
 * The tasks that link to project notes, read the way the TaskChute plugin's
 * listProjectTaskFiles / ProjectInstructionsProvider.resolveTaskProjectFile
 * (v3.1.1) read them.
 */
import { GOAL_TREE_ORDER_KEY, compareOrder, readOrder, resolveTaskProjectPath } from './goalConfig.js';
import { text } from '../utils/logKeys.js';
import { displayTitle, taskNoteName } from '../utils/taskTitle.js';

export interface ProjectTask {
  taskId: string | null;
  path: string;
  name: string;
}

export type ReadTaskFrontmatter = (path: string) => Promise<Record<string, unknown> | null>;

/**
 * The tasks in `taskFiles` linked to each of `projectPaths` (`project_path`,
 * else the `project` link), in `goal_order`, then by name. A task note that
 * cannot be read is left out.
 */
export async function linkProjectTasks(
  projectPaths: readonly string[],
  taskFiles: readonly string[],
  vaultFiles: readonly string[],
  readFrontmatter: ReadTaskFrontmatter,
): Promise<Map<string, ProjectTask[]>> {
  const byProject = new Map<string, Array<ProjectTask & { order: number | null }>>(projectPaths.map(path => [path, []]));
  for (const path of taskFiles) {
    const frontmatter = await readFrontmatter(path);
    if (!frontmatter) continue;
    byProject.get(resolveTaskProjectPath(path, frontmatter, vaultFiles) ?? '')?.push({
      taskId: text(frontmatter.taskId) ?? null,
      path,
      name: displayTitle({ frontmatter, name: taskNoteName(path) }),
      order: readOrder(frontmatter[GOAL_TREE_ORDER_KEY]),
    });
  }
  return new Map([...byProject].map(([projectPath, tasks]) => [
    projectPath,
    tasks
      .sort((left, right) =>
        compareOrder(left.order, right.order) ||
        left.name.localeCompare(right.name, 'ja') ||
        left.path.localeCompare(right.path, 'en'))
      .map(({ taskId, path, name }) => ({ taskId, path, name })),
  ]));
}
