/**
 * Subtask hierarchy and `tco show` parent/subtasks resolution, aligned 1:1 with the TaskChute
 * plugin (v3.1.3): GoalTreeData.ts (`isScheduledFor`, `readParentTaskPath`) and GoalTreeModel.ts (`nestTasks`).
 */
import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import type { GoalService } from './GoalService.js';
import { compareOrder, GOAL_TREE_ORDER_KEY, inVaultSpelling, readOrder } from './goalConfig.js';
import { RoutineService } from './RoutineService.js';
import {
  canonicalVaultPath,
  extractObsidianTaskId,
  readObsidianFrontmatter,
  type TaskRef,
} from './taskParentLinks.js';
import {
  hasEffectiveObsidianGoal,
  resolveParentTaskPathWithUnreadable,
} from './taskHierarchyLinks.js';
import { formatDate } from '../utils/date.js';
import { isPluginTaskFile } from '../utils/taskFile.js';
import { displayTitle, taskNoteName } from '../utils/taskTitle.js';

export {
  hasEffectiveObsidianGoal,
  minUnreadableMatchDepth,
  resolveLinkWithUnreadable,
  resolveParentTaskPathWithUnreadable,
  resolveProjectPathWithUnreadable,
} from './taskHierarchyLinks.js';

export interface TaskHierarchyNodeInput {
  filePath: string;
  taskId: string | null;
  title: string;
  order: number | null;
  isToday: boolean;
  parentTaskPath: string | null;
}

export interface TaskHierarchyNode extends TaskHierarchyNodeInput {
  subtasks: TaskHierarchyNode[];
}

/**
 * Align weekly routine frontmatter with plugin `RoutineService.ts:34–41`: for weekly routines,
 * the plugin reads only `weekdays` (never `routine_weekdays`). Monthly `routine_weekdays` stays intact.
 */
function normalizeForGoalTreeRoutine(frontmatter: Record<string, unknown>): Record<string, unknown> {
  const typeRaw = frontmatter.routine_type || frontmatter.routineType || 'daily';
  const isWeekly = typeRaw !== 'daily' && typeRaw !== 'monthly' && typeRaw !== 'monthly_date';
  if (!isWeekly || !Object.hasOwn(frontmatter, 'routine_weekdays')) return frontmatter;
  const copy = { ...frontmatter };
  delete copy.routine_weekdays;
  return copy;
}

/**
 * Whether the task is scheduled for `key` (YYYY-MM-DD): mirrors plugin `GoalTreeData.isScheduledFor`
 * (v3.1.3, lines 141–187) including disabled routine rules and creation-date fallback.
 */
export function isScheduledFor(
  frontmatter: Record<string, unknown> | undefined,
  key: string,
  createdMillis?: number,
): boolean {
  const createdOn = (): boolean =>
    typeof createdMillis === 'number' && Number.isFinite(createdMillis) && formatDate(new Date(createdMillis)) === key;
  if (!frontmatter) return createdOn();
  if (frontmatter.isRoutine === true && frontmatter.routine_enabled === false) {
    return isDisabledRoutineShownOn(frontmatter, key);
  }
  if (frontmatter.isRoutine === true) {
    try {
      const targetDate =
        typeof frontmatter.target_date === 'string' && frontmatter.target_date !== frontmatter.routine_start
          ? frontmatter.target_date
          : undefined;
      return RoutineService.isDue(key, RoutineService.parseFrontmatter(normalizeForGoalTreeRoutine(frontmatter)), targetDate);
    } catch {
      return false;
    }
  }
  const targetDate = frontmatter.target_date;
  if (typeof targetDate === 'string' && targetDate) return targetDate === key;
  return createdOn();
}

function isDisabledRoutineShownOn(frontmatter: Record<string, unknown>, key: string): boolean {
  const targetDate = frontmatter.target_date;
  if (typeof targetDate === 'string' && targetDate) return targetDate === key;
  if (frontmatter.routine_disabled_without_target_date === true) return false;
  const end = frontmatter.routine_end;
  if (typeof end === 'string' && end && end < key) return false;
  const start = frontmatter.routine_start;
  if (typeof start === 'string' && start && start > key) return false;
  try {
    const rule = RoutineService.parseFrontmatter(
      normalizeForGoalTreeRoutine({ ...frontmatter, isRoutine: true, routine_enabled: true }),
    );
    return rule ? RoutineService.isDue(key, rule) : false;
  } catch {
    return false;
  }
}

/**
 * Pure subtask nesting and sibling sorting, mirroring plugin `GoalTreeModel.nestTasks` (v3.1.3):
 * ignores missing parents and links that close a cycle; sorts each level by `goal_order`, then
 * `isToday`, then `title.localeCompare(..., 'ja')`.
 */
export function nestTaskHierarchy(tasks: readonly TaskHierarchyNodeInput[]): {
  roots: TaskHierarchyNode[];
  nodes: Map<string, TaskHierarchyNode>;
  effectiveParent: Map<string, TaskHierarchyNode | null>;
} {
  const nodes = new Map<string, TaskHierarchyNode>();
  for (const task of tasks) {
    nodes.set(task.filePath, { ...task, subtasks: [] });
  }

  const effectiveParent = new Map<string, TaskHierarchyNode | null>();
  const roots: TaskHierarchyNode[] = [];
  for (const task of nodes.values()) {
    const parent = task.parentTaskPath ? nodes.get(task.parentTaskPath) : undefined;
    if (parent && !isTaskAncestor(task, parent, nodes)) {
      parent.subtasks.push(task);
      effectiveParent.set(task.filePath, parent);
    } else {
      roots.push(task);
      effectiveParent.set(task.filePath, null);
    }
  }

  const byTask = (a: TaskHierarchyNodeInput, b: TaskHierarchyNodeInput): number =>
    compareOrder(a.order, b.order) ||
    Number(b.isToday) - Number(a.isToday) ||
    a.title.localeCompare(b.title, 'ja');

  const sortRec = (list: TaskHierarchyNode[]): void => {
    list.sort(byTask);
    for (const item of list) sortRec(item.subtasks);
  };
  sortRec(roots);

  return { roots, nodes, effectiveParent };
}

function isTaskAncestor(
  task: TaskHierarchyNode,
  candidate: TaskHierarchyNode,
  nodes: ReadonlyMap<string, TaskHierarchyNode>,
): boolean {
  const seen = new Set<string>();
  let current: TaskHierarchyNode | undefined = candidate;
  while (current && !seen.has(current.filePath)) {
    if (current === task) return true;
    seen.add(current.filePath);
    current = current.parentTaskPath ? nodes.get(current.parentTaskPath) : undefined;
  }
  return false;
}

function toTaskRef(node: TaskHierarchyNode): TaskRef {
  return { taskId: node.taskId, title: node.title, filePath: node.filePath };
}

export interface ReadTaskRelationsOptions {
  vault: Pick<VaultService, 'readFile' | 'listMarkdownFiles' | 'listMarkdownFilesPartial' | 'birthtimeMs'>;
  pathService: Pick<PathService, 'getTaskFolderPath'> & Partial<Pick<PathService, 'getProjectFolderPath'>>;
  goalService?: Pick<GoalService, 'isEnabled' | 'getGoalsFolder'>;
  targetFilePath: string;
  dateKey: string;
}

/**
 * Load the direct parent and sorted direct subtasks of `targetFilePath` for `tco show`,
 * using Obsidian YAML 1.2, partial vault scanning (preserving readable folders when a sibling
 * directory is unreadable), symmetric task candidate matching, and `isScheduledFor`.
 */
export async function readTaskRelations(
  options: ReadTaskRelationsOptions,
): Promise<{ parent: TaskRef | null; subtasks: TaskRef[] }> {
  const { vault, pathService, goalService, targetFilePath, dateKey } = options;
  const taskFolderPath = pathService.getTaskFolderPath();
  const rawTaskFiles = await vault.listMarkdownFiles(taskFolderPath);
  const { files: walkedRaw, unreadableDirs: vaultUnreadable } = await vault.listMarkdownFilesPartial('');
  const walked = walkedRaw.sort();
  const taskFiles = inVaultSpelling(rawTaskFiles, walked);

  const goalsFolder = goalService?.isEnabled() ? goalService.getGoalsFolder() : null;
  const goalWalk = goalsFolder ? await vault.listMarkdownFilesPartial(goalsFolder) : { files: [], unreadableDirs: [] };
  const goalFiles = inVaultSpelling(goalWalk.files, walked);

  const projectFolder = pathService.getProjectFolderPath?.() ?? null;
  const projectWalk = projectFolder && projectFolder !== taskFolderPath && projectFolder !== goalsFolder
    ? await vault.listMarkdownFilesPartial(projectFolder)
    : { files: [], unreadableDirs: [] };
  const projectFiles = inVaultSpelling(projectWalk.files, walked);

  const listed = new Set(walked);
  const extraFiles = [...taskFiles, ...goalFiles, ...projectFiles].filter(file => !listed.has(file));
  const vaultFiles = [...new Set([...walked, ...extraFiles])].sort();
  const unreadableDirs = [...new Set([...vaultUnreadable, ...goalWalk.unreadableDirs, ...projectWalk.unreadableDirs])];
  const canonicalTarget = canonicalVaultPath(targetFilePath, vaultFiles);

  const projectCache = new Map<string, Promise<{ hasBlock: boolean; frontmatter: Record<string, unknown> } | null>>();
  const readProjectObsidian = (projectPath: string) => {
    let pending = projectCache.get(projectPath);
    if (!pending) {
      pending = vault.readFile(projectPath).then(readObsidianFrontmatter).catch(() => null);
      projectCache.set(projectPath, pending);
    }
    return pending;
  };

  const inputs: TaskHierarchyNodeInput[] = [];
  for (const filePath of taskFiles) {
    let raw: string;
    try {
      raw = await vault.readFile(filePath);
    } catch {
      continue;
    }
    const { hasBlock, frontmatter } = readObsidianFrontmatter(raw);
    const taskId = hasBlock ? extractObsidianTaskId(frontmatter) : null;

    let isCandidate = isPluginTaskFile(raw, frontmatter) || taskId !== null;
    if (!isCandidate && hasBlock && goalsFolder) {
      isCandidate = await hasEffectiveObsidianGoal({
        taskPath: filePath,
        frontmatter,
        goalsFolder,
        vaultFiles,
        unreadableDirs,
        readProjectObsidian,
      });
    }
    if (!isCandidate) continue;

    // Obsidian's file.stat.ctime is Math.round(birthtimeMs); a file tco cannot stat has no creation day.
    const createdMillis = await vault.birthtimeMs(filePath).then(ms => Math.round(ms), () => undefined);
    inputs.push({
      filePath,
      taskId,
      title: displayTitle({ frontmatter, name: taskNoteName(filePath) }),
      order: readOrder(frontmatter[GOAL_TREE_ORDER_KEY]),
      isToday: isScheduledFor(hasBlock ? frontmatter : undefined, dateKey, createdMillis),
      parentTaskPath: hasBlock
        ? resolveParentTaskPathWithUnreadable(filePath, frontmatter, vaultFiles, unreadableDirs)
        : null,
    });
  }

  const { nodes, effectiveParent } = nestTaskHierarchy(inputs);
  const targetNode = nodes.get(canonicalTarget);
  const parentNode = effectiveParent.get(canonicalTarget) ?? null;

  return {
    parent: parentNode ? toTaskRef(parentNode) : null,
    subtasks: targetNode ? targetNode.subtasks.map(toTaskRef) : [],
  };
}
