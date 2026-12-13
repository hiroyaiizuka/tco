/**
 * Vault-backed parent task resolution, cycle checking, and stdin revalidation (`add / edit --parent`).
 * Re-exports pure link and YAML 1.2 helpers from `taskParentLinks.ts`.
 */
import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import { inVaultSpelling } from './goalConfig.js';
import { parseTaskSelector, resolveTaskSelector, type TaskSelectorServices } from './taskSelector.js';
import {
  assertNewChildDoesNotBreakAncestorLinks,
  assertObsidianEditTarget,
  canonicalVaultPath,
  extractObsidianTaskId,
  parentTaskLink,
  readObsidianFrontmatter,
  readParentTaskPath,
  vaultFilesWith,
  type ParentTaskChoice,
  type ParentTaskChosen,
  type ResolvedParentTask,
  type VisitedTaskNode,
} from './taskParentLinks.js';
import { displayTitle, taskNoteName } from '../utils/taskTitle.js';
import { TcoError } from '../utils/tcoError.js';

export {
  assertNewChildDoesNotBreakAncestorLinks,
  assertObsidianEditTarget,
  canonicalVaultPath,
  extractObsidianTaskId,
  FORBIDDEN_WIKILINK_CHARS,
  inheritedParentProject,
  parentTaskLink,
  parentTaskRef,
  parentTaskUpdates,
  parentTaskValue,
  readObsidianFrontmatter,
  readParentTaskPath,
  vaultFilesWith,
  type InheritedParentProject,
  type ParentTaskChoice,
  type ParentTaskChosen,
  type ResolvedParentTask,
  type TaskRef,
  type VisitedTaskNode,
} from './taskParentLinks.js';

export interface ParentResolveServices extends TaskSelectorServices {
  vault: Pick<VaultService, 'readFile' | 'listMarkdownFiles'>;
  pathService: Pick<PathService, 'getTaskFolderPath'>;
}

export interface ChooseParentOptions {
  /** Existing task being edited (`edit --parent`). */
  childTaskId?: string;
  /** Existing or planned new task file path (`add --parent` passes the candidate/final path). */
  childFilePath?: string;
  /** True when `childFilePath` is a new note not yet on disk (`tco add --parent`). */
  isNewChild?: boolean;
  now?: Date;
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

/** Find and verify a child edit target note under Obsidian YAML 1.2 before reading stdin. */
export async function verifyEditChildTask(
  services: Pick<ParentResolveServices, 'vault' | 'taskMutationService'>,
  childTaskId: string,
): Promise<{ filePath: string }> {
  const found = await services.taskMutationService.findTaskByTaskId(childTaskId);
  if (!found) {
    throw new TcoError('not_found', `Task not found: ${childTaskId}`);
  }
  const raw = await services.vault.readFile(found.filePath);
  assertObsidianEditTarget(raw, childTaskId);
  return { filePath: found.filePath };
}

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
 * Throws `io_error` if any ancestor task cannot be read (never silently breaks the chain).
 * Returns the visited ancestor task nodes (starting with `parentPath`).
 */
export async function assertNoParentTaskCycle(
  vault: Pick<VaultService, 'readFile'>,
  childFilePath: string,
  parentPath: string,
  vaultFiles: readonly string[],
  taskFiles: readonly string[],
): Promise<VisitedTaskNode[]> {
  const canonicalChild = canonicalVaultPath(childFilePath, vaultFiles);
  const canonicalParent = canonicalVaultPath(parentPath, vaultFiles);
  if (canonicalParent === canonicalChild) {
    throw new TcoError('conflict', 'A task cannot be its own parent.');
  }
  const taskFileSet = new Set(taskFiles.map(file => canonicalVaultPath(file, vaultFiles)));
  const visited: VisitedTaskNode[] = [];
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
    } catch (err) {
      throw new TcoError(
        'io_error',
        `Cannot read ancestor task ${current} while checking parent_task cycle: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }
    const { hasBlock, frontmatter } = readObsidianFrontmatter(raw);
    if (!hasBlock) break;
    visited.push({ filePath: current, frontmatter });
    current = readParentTaskPath(current, frontmatter, vaultFiles);
  }
  return visited;
}

/**
 * Resolve `--parent <selector>` against the vault, verifying Obsidian YAML 1.2 `taskId`,
 * link round-trip solvability, forbidden wikilink characters, cycle freedom, and (for `add`)
 * non-hijacking of ancestor links.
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
  let childFilePath = options.childFilePath;
  if (options.childTaskId !== undefined) {
    if (childFilePath === undefined) {
      const child = await verifyEditChildTask(services, options.childTaskId);
      childFilePath = child.filePath;
    }
    if (parentTaskId === options.childTaskId) {
      throw new TcoError('conflict', 'A task cannot be its own parent.');
    }
  }

  const { parent, vaultFiles, taskFiles } = await loadVerifiedParentTask(services, parentTaskId);
  if (childFilePath !== undefined) {
    const filesForCheck = options.isNewChild ? vaultFilesWith(vaultFiles, childFilePath) : vaultFiles;
    const canonicalChild = canonicalVaultPath(childFilePath, filesForCheck);
    const taskFilesForCheck = options.isNewChild && !taskFiles.includes(canonicalChild)
      ? [...taskFiles, childFilePath]
      : taskFiles;
    const ancestors = await assertNoParentTaskCycle(
      services.vault,
      childFilePath,
      parent.filePath,
      filesForCheck,
      taskFilesForCheck,
    );
    parentTaskLink(parent.filePath, childFilePath, filesForCheck);
    if (options.isNewChild) {
      assertNewChildDoesNotBreakAncestorLinks(ancestors, childFilePath, vaultFiles);
    }
  }

  return { parent, vaultFiles };
}
