/**
 * Subtask hierarchy and `tco show` parent/subtasks resolution, aligned 1:1 with the TaskChute
 * plugin (v3.1.3): GoalTreeData.ts (`isScheduledFor`, `readParentTaskPath`) and GoalTreeModel.ts (`nestTasks`).
 */
import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import type { GoalService } from './GoalService.js';
import { compareOrder, GOAL_TREE_ORDER_KEY, inVaultSpelling, PARENT_TASK_KEY, readOrder } from './goalConfig.js';
import { RoutineService } from './RoutineService.js';
import {
  canonicalVaultPath,
  extractObsidianTaskId,
  readObsidianFrontmatter,
  type TaskRef,
} from './taskParent.js';
import { formatDate } from '../utils/date.js';
import { isPluginTaskFile } from '../utils/taskFile.js';
import { displayTitle, taskNoteName } from '../utils/taskTitle.js';
import { readWikilinkPath, resolveLink } from '../utils/wikilink.js';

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
      return RoutineService.isDue(key, RoutineService.parseFrontmatter(frontmatter), targetDate);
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
    const rule = RoutineService.parseFrontmatter({ ...frontmatter, isRoutine: true, routine_enabled: true });
    return rule ? RoutineService.isDue(key, rule) : false;
  } catch {
    return false;
  }
}

function normalizePathSlashes(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\/|\/$/g, '');
}

function countSlashes(path: string): number {
  let count = 0;
  for (let i = 0; i < path.length; i++) {
    if (path[i] === '/') count += 1;
  }
  return count;
}

function matchesExactLower(destLower: string, targetLower: string): boolean {
  return destLower === targetLower || (!targetLower.endsWith('.md') && destLower === `${targetLower}.md`);
}

function dirCouldContainPath(dirLower: string, pathLower: string): boolean {
  if (dirLower === '') return true;
  return pathLower.startsWith(`${dirLower}/`);
}

/**
 * Resolve `parent_task` when parts of the vault could not be listed (`unreadableDirs`).
 * Returns `dest` only when no file hidden inside `unreadableDirs` could outrank `dest`
 * under Obsidian's wikilink resolution tiers; otherwise returns `null` rather than guessing.
 */
export function resolveParentTaskPathWithUnreadable(
  sourcePath: string,
  frontmatter: Record<string, unknown> | null | undefined,
  vaultFiles: readonly string[],
  unreadableDirs: readonly string[],
): string | null {
  const linkpath = readWikilinkPath(frontmatter?.[PARENT_TASK_KEY]);
  if (!linkpath) return null;
  const canonicalSource = canonicalVaultPath(sourcePath, vaultFiles);
  const dest = resolveLink(linkpath, canonicalSource, vaultFiles);
  if (!dest || dest === canonicalSource) return null;
  if (unreadableDirs.length === 0) return dest;

  const cleaned = linkpath.trim().replace(/\\/g, '/').replace(/\/+/g, '/');
  const isExplicitRelative =
    cleaned === '.' || cleaned === '..' || cleaned.startsWith('./') || cleaned.startsWith('../');
  if (isExplicitRelative) return dest;

  const targetNfc = normalizePathSlashes(cleaned).normalize('NFC');
  const targetLower = targetNfc.toLowerCase();
  const destNfc = normalizePathSlashes(dest).normalize('NFC');
  const destLower = destNfc.toLowerCase();

  // Tier 1: exact vault-relative match is unique and cannot be beaten by another folder.
  if (matchesExactLower(destLower, targetLower)) return dest;

  const unreadableNorm = unreadableDirs.map(dir => normalizePathSlashes(dir).normalize('NFC'));
  const unreadableLower = unreadableNorm.map(dir => dir.toLowerCase());

  // Could an unreadable directory hold a Tier 1 exact match?
  if (unreadableLower.some(dir => dirCouldContainPath(dir, targetLower))) return null;

  // Tier 2: relative to sourcePath's folder.
  const sourceNfc = normalizePathSlashes(canonicalSource).normalize('NFC');
  const sourceDir = sourceNfc.includes('/') ? sourceNfc.slice(0, sourceNfc.lastIndexOf('/')) : '';
  const tier2TargetLower = sourceDir ? `${sourceDir.toLowerCase()}/${targetLower}` : null;
  if (tier2TargetLower && matchesExactLower(destLower, tier2TargetLower)) return dest;
  if (tier2TargetLower && unreadableLower.some(dir => dirCouldContainPath(dir, tier2TargetLower))) return null;

  // Tier 3: suffix/basename match anywhere in the vault.
  const wantsMd = !targetLower.endsWith('.md');
  const isCaseExact = destNfc.endsWith(`/${targetNfc}`) || (wantsMd && destNfc.endsWith(`/${targetNfc}.md`));
  if (!isCaseExact) return null;

  const destDepth = countSlashes(destNfc);
  const targetSlashes = countSlashes(targetNfc);
  for (const dir of unreadableNorm) {
    const minDepth = dir === '' ? targetSlashes : countSlashes(dir) + 1 + targetSlashes;
    if (minDepth <= destDepth) return null;
  }
  return dest;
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
  vault: Pick<VaultService, 'readFile' | 'listMarkdownFiles' | 'listMarkdownFilesPartial' | 'getFileCreatedMillis'>;
  pathService: Pick<PathService, 'getTaskFolderPath'>;
  goalService?: Pick<GoalService, 'isEnabled' | 'loadGoalNotes' | 'resolveTaskGoal'>;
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
  const { files: walkedRaw, unreadableDirs } = await vault.listMarkdownFilesPartial('');
  const walked = walkedRaw.sort();
  const taskFiles = inVaultSpelling(rawTaskFiles, walked);
  const listed = new Set(walked);
  const vaultFiles = [...walked, ...taskFiles.filter(file => !listed.has(file))].sort();
  const canonicalTarget = canonicalVaultPath(targetFilePath, vaultFiles);

  const preloadedGoals = goalService?.isEnabled()
    ? await goalService.loadGoalNotes().catch(() => null)
    : null;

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
    const isTarget = filePath === canonicalTarget;

    let isCandidate = isTarget || isPluginTaskFile(raw, frontmatter) || taskId !== null;
    if (!isCandidate && hasBlock && goalService && preloadedGoals) {
      const effectiveGoal = await goalService.resolveTaskGoal(filePath, frontmatter, preloadedGoals).catch(() => null);
      if (effectiveGoal !== null) isCandidate = true;
    }
    if (!isCandidate) continue;

    const createdMillis = await vault.getFileCreatedMillis(filePath);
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
