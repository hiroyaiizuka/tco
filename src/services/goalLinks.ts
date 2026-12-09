/**
 * The projects and tasks that link to goal notes, read the way the TaskChute
 * plugin's GoalTreeData.ts / EffectiveGoal.ts (v3.1.1) read them.
 */
import {
  GOAL_TREE_ORDER_KEY,
  isProjectInstructionsFrontmatter,
  pickEffectiveGoal,
  readLinkedGoalPath,
  readOrder,
  resolveTaskProjectPath,
  type EffectiveGoalSource,
} from './goalConfig.js';
import { text } from '../utils/logKeys.js';
import { projectName } from '../utils/projectName.js';
import { taskNoteName } from '../utils/taskTitle.js';

export type ReadFrontmatter = (path: string) => Promise<Record<string, unknown> | null>;

export interface EffectiveGoalPath {
  goalPath: string;
  source: EffectiveGoalSource;
  /** The task's own project note (`project_path` / `project`), whatever goal that project has. */
  projectPath: string | null;
}

/**
 * A task's effective goal note: its own `goal` when that resolves to a goal
 * note in `goalsFolder`, else its project's `goal`. Mirrors plugin
 * EffectiveGoal.resolveTaskGoal.
 */
export async function resolveEffectiveGoalPath(
  taskPath: string,
  frontmatter: Record<string, unknown> | null | undefined,
  goalsFolder: string,
  vaultFiles: readonly string[],
  readProjectFrontmatter: ReadFrontmatter,
): Promise<EffectiveGoalPath | null> {
  const own = readLinkedGoalPath(taskPath, frontmatter, goalsFolder, vaultFiles);
  const projectPath = resolveTaskProjectPath(taskPath, frontmatter, vaultFiles);
  const inherited = projectPath
    ? readLinkedGoalPath(projectPath, await readProjectFrontmatter(projectPath), goalsFolder, vaultFiles)
    : null;
  const effective = pickEffectiveGoal(own, inherited);
  return effective ? { goalPath: effective.goal, source: effective.source, projectPath } : null;
}

export interface GoalProjectLink {
  path: string;
  /** `title`, else the note name, without `projectTitlePrefix`. */
  name: string;
  /** The project's `status` as written, `todo` when it has none. */
  status: string;
  goalPath: string;
  /** Place among the goal's projects (`goal_order`), or null. */
  order: number | null;
}

export interface GoalTaskLink extends EffectiveGoalPath {
  taskId: string | null;
  path: string;
  /** `title`, else the note name. */
  name: string;
  /** Place in the goal tree (`goal_order`), or null. */
  order: number | null;
}

export interface GoalLinks {
  projects: GoalProjectLink[];
  tasks: GoalTaskLink[];
}

export interface GoalLinkInput {
  goalsFolder: string;
  vaultFiles: readonly string[];
  projectFiles: readonly string[];
  taskFiles: readonly string[];
  projectTitlePrefix: string;
  readFrontmatter: ReadFrontmatter;
}

/**
 * Every project whose `goal` is a goal note (project AI instructions notes left
 * out) and every task with an effective goal. Mirrors the plugin's
 * readGoalTreeInputs.
 */
export async function readGoalLinks(input: GoalLinkInput): Promise<GoalLinks> {
  const { goalsFolder, vaultFiles } = input;
  const cache = new Map<string, Promise<Record<string, unknown> | null>>();
  const readFrontmatter: ReadFrontmatter = path => {
    let pending = cache.get(path);
    if (!pending) {
      pending = input.readFrontmatter(path);
      cache.set(path, pending);
    }
    return pending;
  };

  const projects: GoalProjectLink[] = [];
  for (const path of input.projectFiles) {
    const frontmatter = await readFrontmatter(path);
    if (!frontmatter || isProjectInstructionsFrontmatter(frontmatter)) continue;
    const goalPath = readLinkedGoalPath(path, frontmatter, goalsFolder, vaultFiles);
    if (!goalPath) continue;
    projects.push({
      path,
      name: projectName(taskNoteName(path), frontmatter, input.projectTitlePrefix),
      status: typeof frontmatter.status === 'string' ? frontmatter.status : 'todo',
      goalPath,
      order: readOrder(frontmatter[GOAL_TREE_ORDER_KEY]),
    });
  }

  const tasks: GoalTaskLink[] = [];
  for (const path of input.taskFiles) {
    const frontmatter = await readFrontmatter(path);
    if (!frontmatter) continue;
    const effective = await resolveEffectiveGoalPath(path, frontmatter, goalsFolder, vaultFiles, readFrontmatter);
    if (!effective) continue;
    tasks.push({
      ...effective,
      taskId: text(frontmatter.taskId) ?? null,
      path,
      name: text(frontmatter.title) ?? taskNoteName(path),
      order: readOrder(frontmatter[GOAL_TREE_ORDER_KEY]),
    });
  }

  return { projects, tasks };
}
