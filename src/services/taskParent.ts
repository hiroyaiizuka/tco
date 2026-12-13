/**
 * Subtasks (`parent_task`), aligned 1:1 with the TaskChute plugin (v3.1.3):
 * GoalConfig.ts, GoalTreeArrange.ts, GoalTreeData.ts, GoalTreeModel.ts, GoalTreeMove.ts.
 */
import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import {
  compareOrder,
  GOAL_TREE_ORDER_KEY,
  inVaultSpelling,
  PARENT_TASK_KEY,
  readOrder,
  resolveTaskProjectPath,
} from './goalConfig.js';
import { parseTaskSelector, resolveTaskSelector, type TaskSelectorServices } from './taskSelector.js';
import { toYamlQuoted } from '../utils/aiTaskNote.js';
import { WrittenAs } from '../utils/noteText.js';
import { hasObsidianFrontMatter, readFrontMatter } from '../utils/obsidianFrontmatter.js';
import { isPluginTaskFile } from '../utils/taskFile.js';
import { displayTitle, taskNoteName } from '../utils/taskTitle.js';
import { TcoError } from '../utils/tcoError.js';
import { countNoteNames, findVaultFile, readWikilinkPath, resolveLink, shortestLinktext } from '../utils/wikilink.js';

export interface TaskRef {
  taskId: string | null;
  title: string;
  filePath: string;
}

export interface ResolvedParentTask {
  taskId: string;
  title: string;
  filePath: string;
  frontmatter: Record<string, unknown>;
}

/** `--no-parent` (`{ parent: null }`), or the resolved parent task with the vault file list used for linking. */
export type ParentTaskChoice =
  | { parent: null } |
  { parent: ResolvedParentTask; vaultFiles: readonly string[] };

export type ParentTaskChosen = Extract<ParentTaskChoice, { parent: ResolvedParentTask }>;

export interface ParentResolveServices extends TaskSelectorServices {
  vault: Pick<VaultService, 'readFile' | 'listMarkdownFiles'>;
  pathService: Pick<PathService, 'getTaskFolderPath'>;
}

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

export function parentTaskRef(choice: ParentTaskChoice): TaskRef | null {
  if (!choice.parent) return null;
  return {
    taskId: choice.parent.taskId,
    title: choice.parent.title,
    filePath: choice.parent.filePath,
  };
}

/** Read frontmatter using Obsidian's YAML 1.2 parser (`yaml` v2). Never throws. */
export function readObsidianFrontmatter(raw: string): {
  hasBlock: boolean;
  frontmatter: Record<string, unknown>;
} {
  const unbommed = raw.replace(/^\uFEFF/, '');
  if (!hasObsidianFrontMatter(unbommed)) {
    return { hasBlock: false, frontmatter: {} };
  }
  try {
    return { hasBlock: true, frontmatter: readFrontMatter(unbommed) };
  } catch {
    return { hasBlock: false, frontmatter: {} };
  }
}

/** Extract `taskId` / legacy `taskchuteId` as the plugin's `extractTaskIdFromFrontmatter` does. */
export function extractObsidianTaskId(frontmatter: Record<string, unknown>): string | null {
  if (typeof frontmatter.taskId === 'string' && frontmatter.taskId.trim()) {
    return frontmatter.taskId.trim();
  }
  if (typeof frontmatter.taskchuteId === 'string' && frontmatter.taskchuteId.trim()) {
    return frontmatter.taskchuteId.trim();
  }
  return null;
}

/** Canonical vault spelling of `filePath` when present in `vaultFiles`, else `filePath`. */
export function canonicalVaultPath(filePath: string, vaultFiles: readonly string[]): string {
  return findVaultFile(filePath, vaultFiles, { anyCase: true }) ?? filePath;
}

/** `vaultFiles` with `childFilePath` included (for new tasks not on disk yet). */
export function vaultFilesWith(vaultFiles: readonly string[], childFilePath: string): readonly string[] {
  const canonical = canonicalVaultPath(childFilePath, vaultFiles);
  return vaultFiles.includes(canonical) ? vaultFiles : [...vaultFiles, childFilePath];
}

/**
 * The note a task's `parent_task` links to, or null (not set, broken link, or self-link).
 * Mirrors plugin `GoalTreeData.readParentTaskPath`.
 */
export function readParentTaskPath(
  sourcePath: string,
  frontmatter: Record<string, unknown> | null | undefined,
  vaultFiles: readonly string[],
): string | null {
  const linkpath = readWikilinkPath(frontmatter?.[PARENT_TASK_KEY]);
  if (!linkpath) return null;
  const canonicalSource = canonicalVaultPath(sourcePath, vaultFiles);
  const dest = resolveLink(linkpath, canonicalSource, vaultFiles);
  return dest && dest !== canonicalSource ? dest : null;
}

/**
 * Build `[[<linktext>]]` from `childFilePath` to `parentPath` using Obsidian's shortest link rule
 * and verify round-trip link resolution. Throws `conflict` if the link would not lead back to `parentPath`.
 */
export function parentTaskLink(
  parentPath: string,
  childFilePath: string,
  vaultFiles: readonly string[],
): string {
  const filesWithChild = vaultFilesWith(vaultFiles, childFilePath);
  const canonicalParent = canonicalVaultPath(parentPath, filesWithChild);
  const canonicalChild = canonicalVaultPath(childFilePath, filesWithChild);
  if (canonicalParent === canonicalChild) {
    throw new TcoError('conflict', 'A task cannot be its own parent.');
  }
  const link = `[[${shortestLinktext(canonicalParent, countNoteNames(filesWithChild))}]]`;
  const linkpath = readWikilinkPath(link);
  const resolved = linkpath ? resolveLink(linkpath, canonicalChild, filesWithChild) : null;
  if (resolved !== canonicalParent) {
    throw new TcoError(
      'conflict',
      `A link to ${canonicalParent} would not lead back to it ` +
      '(a [[link]] cannot hold its name as it is, for example # | ^ [ ] or a space at either end); nothing was written.',
    );
  }
  return link;
}

/** `parent_task: "[[<linktext>]]"` as `GoalTreeArrange.saveTreeArrangement` writes it. */
export function parentTaskValue(
  parentPath: string,
  childFilePath: string,
  vaultFiles: readonly string[],
): WrittenAs {
  const link = parentTaskLink(parentPath, childFilePath, vaultFiles);
  return new WrittenAs(link, [`${PARENT_TASK_KEY}: ${toYamlQuoted(link)}`]);
}

/**
 * Idempotent frontmatter updates for `tco edit --parent` / `--no-parent`:
 * - `--no-parent`: removes `parent_task` whenever Obsidian YAML 1.2 sees the key (including broken/malformed values).
 * - `--parent`: skips writing when Obsidian YAML 1.2 already resolves `parent_task` to the same parent file.
 */
export function parentTaskUpdates(
  choice: ParentTaskChoice,
  childFilePath: string,
  obsidianBefore: Record<string, unknown>,
): Array<[string, unknown]> {
  if (!choice.parent) {
    return Object.hasOwn(obsidianBefore, PARENT_TASK_KEY) ? [[PARENT_TASK_KEY, undefined]] : [];
  }
  const filesWithChild = vaultFilesWith(choice.vaultFiles, childFilePath);
  const canonicalParent = canonicalVaultPath(choice.parent.filePath, filesWithChild);
  if (readParentTaskPath(childFilePath, obsidianBefore, filesWithChild) === canonicalParent) {
    return [];
  }
  return [[PARENT_TASK_KEY, parentTaskValue(canonicalParent, childFilePath, filesWithChild)]];
}

/** Load vault-wide markdown paths and task-folder paths aligned to vault spelling. */
export async function listVaultAndTaskFiles(
  vault: Pick<VaultService, 'listMarkdownFiles'>,
  taskFolderPath: string,
): Promise<{ vaultFiles: readonly string[]; taskFiles: string[] }> {
  const walked = (await vault.listMarkdownFiles('')).sort();
  const taskFiles = inVaultSpelling(await vault.listMarkdownFiles(taskFolderPath), walked);
  const listed = new Set(walked);
  const vaultFiles = [...walked, ...taskFiles.filter(file => !listed.has(file))].sort();
  return { vaultFiles, taskFiles };
}

/**
 * Verify a parent taskId exists in the task folder and has a matching `taskId` under Obsidian YAML 1.2.
 * Returns the resolved parent task metadata aligned to `vaultFiles`.
 */
async function loadVerifiedParentTask(
  services: Pick<ParentResolveServices, 'vault' | 'pathService' | 'taskMutationService'>,
  parentTaskId: string,
): Promise<{ parent: ResolvedParentTask; vaultFiles: readonly string[]; taskFiles: string[] }> {
  const found = await services.taskMutationService.findTaskByTaskId(parentTaskId);
  if (!found) {
    throw new TcoError('not_found', `Task not found: ${parentTaskId}`);
  }
  const raw = await services.vault.readFile(found.filePath);
  const { hasBlock, frontmatter } = readObsidianFrontmatter(raw);
  if (!hasBlock || extractObsidianTaskId(frontmatter) !== parentTaskId) {
    throw new TcoError('not_found', `Task not found: ${parentTaskId}`);
  }
  const { vaultFiles, taskFiles } = await listVaultAndTaskFiles(
    services.vault,
    services.pathService.getTaskFolderPath(),
  );
  const filePath = canonicalVaultPath(found.filePath, vaultFiles);
  const title = displayTitle({ frontmatter, name: taskNoteName(filePath) });
  return {
    parent: { taskId: parentTaskId, title, filePath, frontmatter },
    vaultFiles,
    taskFiles,
  };
}

/**
 * Check that setting `childFilePath`'s `parent_task` to `parentPath` does not form a self-reference or cycle.
 * Follows existing `parent_task` links (under Obsidian YAML 1.2) within `taskFiles`, guarding against unrelated loops.
 */
export async function assertNoParentTaskCycle(
  vault: Pick<VaultService, 'readFile'>,
  childFilePath: string,
  parentPath: string,
  vaultFiles: readonly string[],
  taskFiles: readonly string[],
): Promise<void> {
  const canonicalChild = canonicalVaultPath(childFilePath, vaultFiles);
  const canonicalParent = canonicalVaultPath(parentPath, vaultFiles);
  if (canonicalParent === canonicalChild) {
    throw new TcoError('conflict', 'A task cannot be its own parent.');
  }
  const taskFileSet = new Set(taskFiles.map(file => canonicalVaultPath(file, vaultFiles)));
  const seen = new Set<string>();
  let current: string | null = canonicalParent;
  while (current && !seen.has(current)) {
    if (current === canonicalChild) {
      throw new TcoError('conflict', 'A task cannot sit under itself or a subtask below it.');
    }
    seen.add(current);
    if (!taskFileSet.has(current)) break;
    let raw: string;
    try {
      raw = await vault.readFile(current);
    } catch {
      break;
    }
    const { hasBlock, frontmatter } = readObsidianFrontmatter(raw);
    if (!hasBlock) break;
    current = readParentTaskPath(current, frontmatter, vaultFiles);
  }
}

export interface ChooseParentOptions {
  /** Task being edited (checked for self-reference, cycles, and exact link round-trip). */
  childTaskId?: string;
  childFilePath?: string;
  now?: Date;
}

/**
 * Resolve `--parent <selector>` against the vault, verifying Obsidian YAML 1.2 `taskId`,
 * link round-trip solvability, and (for `edit`) absence of self-references and cycles.
 */
export async function chooseParentTask(
  services: ParentResolveServices,
  selector: string,
  options: ChooseParentOptions = {},
): Promise<ParentTaskChosen> {
  parseTaskSelector(selector);
  const { taskId: parentTaskId } = await resolveTaskSelector(services, selector, {
    scope: 'task',
    now: options.now,
  });
  return verifyParentTaskId(services, parentTaskId, options);
}

/** Re-verify an already resolved parent task after a slow stdin read (TOCTOU protection). */
export async function revalidateParentTaskChoice(
  services: Pick<ParentResolveServices, 'vault' | 'pathService' | 'taskMutationService'>,
  choice: ParentTaskChoice,
  options: Omit<ChooseParentOptions, 'now'> = {},
): Promise<ParentTaskChoice> {
  if (!choice.parent) return choice;
  return verifyParentTaskId(services, choice.parent.taskId, options);
}

async function verifyParentTaskId(
  services: Pick<ParentResolveServices, 'vault' | 'pathService' | 'taskMutationService'>,
  parentTaskId: string,
  options: Omit<ChooseParentOptions, 'now'>,
): Promise<ParentTaskChosen> {
  if (options.childTaskId !== undefined && parentTaskId === options.childTaskId) {
    throw new TcoError('conflict', 'A task cannot be its own parent.');
  }
  const { parent, vaultFiles, taskFiles } = await loadVerifiedParentTask(services, parentTaskId);

  let childFilePath = options.childFilePath;
  if (childFilePath === undefined && options.childTaskId !== undefined) {
    const child = await services.taskMutationService.findTaskByTaskId(options.childTaskId);
    if (child) childFilePath = canonicalVaultPath(child.filePath, vaultFiles);
  }

  if (childFilePath !== undefined) {
    await assertNoParentTaskCycle(services.vault, childFilePath, parent.filePath, vaultFiles, taskFiles);
    parentTaskLink(parent.filePath, childFilePath, vaultFiles);
  } else {
    // Pre-check before `add` picks the final note name (e.g. rejects `#` / `|` / outer spaces before draining stdin).
    const probeChild = `${services.pathService.getTaskFolderPath()}/__tco_probe_child__.md`;
    parentTaskLink(parent.filePath, probeChild, vaultFiles);
  }

  return { parent, vaultFiles };
}

/**
 * Compute the `project` frontmatter value a new subtask inherits from its parent when neither
 * `--project` nor `--goal` was explicitly given. Preserves the parent's `project` text when it
 * still resolves to the same project note from `childFilePath`, otherwise builds a `[[shortestLinktext]]`.
 */
export function inheritedParentProject(
  parent: ResolvedParentTask,
  childFilePath: string,
  vaultFiles: readonly string[],
): string | undefined {
  const canonicalParent = canonicalVaultPath(parent.filePath, vaultFiles);
  const parentProjectPath = resolveTaskProjectPath(canonicalParent, parent.frontmatter, vaultFiles);
  const filesWithChild = vaultFilesWith(vaultFiles, childFilePath);
  const canonicalChild = canonicalVaultPath(childFilePath, filesWithChild);
  const rawProject = typeof parent.frontmatter.project === 'string' && parent.frontmatter.project.trim() !== ''
    ? parent.frontmatter.project
    : undefined;

  if (!parentProjectPath) return rawProject;

  if (rawProject) {
    const linkpath = readWikilinkPath(rawProject);
    if (linkpath && resolveLink(linkpath, canonicalChild, filesWithChild) === parentProjectPath) {
      return rawProject;
    }
  }

  const link = `[[${shortestLinktext(parentProjectPath, countNoteNames(filesWithChild))}]]`;
  const linkpath = readWikilinkPath(link);
  if (linkpath && resolveLink(linkpath, canonicalChild, filesWithChild) === parentProjectPath) {
    return link;
  }
  return rawProject;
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

/**
 * Load the direct parent and sorted direct subtasks of `targetFilePath` for `tco show`,
 * using Obsidian YAML 1.2 over all plugin task files in the task folder.
 */
export async function readTaskRelations(
  vault: Pick<VaultService, 'readFile' | 'listMarkdownFiles'>,
  pathService: Pick<PathService, 'getTaskFolderPath'>,
  targetFilePath: string,
  todayTaskPaths: ReadonlySet<string>,
): Promise<{ parent: TaskRef | null; subtasks: TaskRef[] }> {
  const taskFolderPath = pathService.getTaskFolderPath();
  const rawTaskFiles = await vault.listMarkdownFiles(taskFolderPath);
  // An unreadable sibling folder (e.g. AI logs) must not break `tco show`; fall back to the task folder.
  const walked = (await vault.listMarkdownFiles('').catch(() => rawTaskFiles)).sort();
  const taskFiles = inVaultSpelling(rawTaskFiles, walked);
  const listed = new Set(walked);
  const vaultFiles = [...walked, ...taskFiles.filter(file => !listed.has(file))].sort();
  const canonicalTarget = canonicalVaultPath(targetFilePath, vaultFiles);
  const canonicalTodayPaths = new Set(
    [...todayTaskPaths].map(path => canonicalVaultPath(path, vaultFiles)),
  );

  const inputs: TaskHierarchyNodeInput[] = [];
  for (const filePath of taskFiles) {
    let raw: string;
    try {
      raw = await vault.readFile(filePath);
    } catch {
      continue;
    }
    const { hasBlock, frontmatter } = readObsidianFrontmatter(raw);
    const isTarget = filePath === canonicalTarget;
    if (!isTarget && !isPluginTaskFile(raw, frontmatter)) continue;

    inputs.push({
      filePath,
      taskId: extractObsidianTaskId(frontmatter),
      title: displayTitle({ frontmatter, name: taskNoteName(filePath) }),
      order: readOrder(frontmatter[GOAL_TREE_ORDER_KEY]),
      isToday: canonicalTodayPaths.has(filePath),
      parentTaskPath: hasBlock ? readParentTaskPath(filePath, frontmatter, vaultFiles) : null,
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
