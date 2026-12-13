/**
 * Vault-backed parent task resolution and stdin revalidation (`add / edit --parent`).
 * Re-exports pure helpers (`taskParentLinks.ts`) and cycle/hijack guards (`taskParentGuards.ts`).
 */
import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import { inVaultSpelling } from './goalConfig.js';
import { parseTaskSelector, resolveTaskSelector, type TaskSelectorServices } from './taskSelector.js';
import {
  assertNewChildDoesNotBreakAncestorLinks,
  assertNoParentTaskCycle,
} from './taskParentGuards.js';
import {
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
} from './taskParentLinks.js';
import { displayTitle, taskNoteName } from '../utils/taskTitle.js';
import { TcoError } from '../utils/tcoError.js';

export {
  assertNewChildDoesNotBreakAncestorLinks,
  assertNoParentTaskCycle,
} from './taskParentGuards.js';

export {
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
  pathService: Pick<PathService, 'getTaskFolderPath'> &
    Partial<Pick<PathService, 'getGoalFolderPath' | 'getProjectFolderPath'>>;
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

/** Load vault-wide markdown paths and task-folder (plus configured goal/project folder) paths aligned to vault spelling. */
export async function listVaultAndTaskFiles(
  vault: Pick<VaultService, 'listMarkdownFiles'>,
  taskFolderPath: string,
  extraFolders: readonly (string | null | undefined)[] = [],
): Promise<{ vaultFiles: readonly string[]; taskFiles: string[] }> {
  const walked = (await vault.listMarkdownFiles('')).sort();
  const taskFiles = inVaultSpelling(await vault.listMarkdownFiles(taskFolderPath), walked);
  const merged = new Set(walked);
  for (const file of taskFiles) merged.add(file);
  const seenFolders = new Set<string>([taskFolderPath]);
  for (const folder of extraFolders) {
    if (!folder || seenFolders.has(folder)) continue;
    seenFolders.add(folder);
    const folderFiles = inVaultSpelling(await vault.listMarkdownFiles(folder), walked);
    for (const file of folderFiles) merged.add(file);
  }
  const vaultFiles = [...merged].sort();
  return { vaultFiles, taskFiles };
}

/** Find and verify a child edit target note under Obsidian YAML 1.2 before reading stdin. */
export async function verifyEditChildTask(
  services: Pick<ParentResolveServices, 'vault' | 'taskMutationService'>,
  childTaskId: string,
): Promise<{ filePath: string; frontmatter: Record<string, unknown> }> {
  const found = await services.taskMutationService.findTaskByTaskId(childTaskId);
  if (!found) {
    throw new TcoError('not_found', `Task not found: ${childTaskId}`);
  }
  const raw = await services.vault.readFile(found.filePath);
  const frontmatter = assertObsidianEditTarget(raw, childTaskId);
  return { filePath: found.filePath, frontmatter };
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
    [
      services.pathService.getGoalFolderPath?.(),
      services.pathService.getProjectFolderPath?.(),
    ],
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
 * Resolve `--parent <selector>` against the vault, verifying Obsidian YAML 1.2 `taskId`,
 * link round-trip solvability, forbidden wikilink characters (when writing a new link),
 * cycle freedom, and (for `add`) non-hijacking of ancestor/project/goal links.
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
  let childFrontmatter: Record<string, unknown> | undefined;
  if (options.childTaskId !== undefined) {
    const child = await verifyEditChildTask(services, options.childTaskId);
    if (childFilePath === undefined) childFilePath = child.filePath;
    childFrontmatter = child.frontmatter;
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
    const alreadySameParent = !options.isNewChild &&
      childFrontmatter !== undefined &&
      readParentTaskPath(canonicalChild, childFrontmatter, filesForCheck) === parent.filePath;
    if (!alreadySameParent) {
      parentTaskLink(parent.filePath, childFilePath, filesForCheck);
    }
    if (options.isNewChild) {
      await assertNewChildDoesNotBreakAncestorLinks(services.vault, ancestors, childFilePath, vaultFiles);
    }
  }

  return { parent, vaultFiles };
}
