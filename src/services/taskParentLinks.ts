/**
 * Pure subtask (`parent_task`) wikilink helpers, YAML 1.2 verification, project inheritance,
 * and ancestor link-hijacking checks (v3.1.3 parity).
 */
import { PARENT_TASK_KEY, resolveTaskProjectPath } from './goalConfig.js';
import { toYamlQuoted } from '../utils/aiTaskNote.js';
import { WrittenAs } from '../utils/noteText.js';
import { hasObsidianFrontMatter, readFrontMatter } from '../utils/obsidianFrontmatter.js';
import { TcoError } from '../utils/tcoError.js';
import { countNoteNames, findVaultFile, readWikilinkPath, resolveLink, shortestLinktext } from '../utils/wikilink.js';

/** Characters that cannot sit inside a newly written Obsidian wikilink target (`# | ^ [ ]`). */
export const FORBIDDEN_WIKILINK_CHARS = /[#^|[\]]/;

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

export interface InheritedParentProject {
  project?: string;
  projectPath?: string;
}

export interface VisitedTaskNode {
  filePath: string;
  frontmatter: Record<string, unknown>;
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

/**
 * Verify an edit target note for `--parent` / `--no-parent` under Obsidian YAML 1.2:
 * - Unrecognized/malformed frontmatter delimiters (`--- `) or YAML 1.2 parse error -> `io_error`.
 * - Valid frontmatter block whose YAML 1.2 `taskId` does not match (e.g. YAML 1.1 `<<: *base` only) -> `not_found`.
 */
export function assertObsidianEditTarget(raw: string, taskId: string): void {
  const unbommed = raw.replace(/^\uFEFF/, '');
  if (!hasObsidianFrontMatter(unbommed)) {
    throw new TcoError(
      'io_error',
      'Obsidian could not read back the updated parent_task from this note\'s frontmatter (check its "---" delimiters); nothing was written.',
    );
  }
  let frontmatter: Record<string, unknown>;
  try {
    frontmatter = readFrontMatter(unbommed);
  } catch {
    throw new TcoError(
      'io_error',
      'Obsidian could not read back the updated parent_task from this note\'s frontmatter (check its "---" delimiters); nothing was written.',
    );
  }
  if (extractObsidianTaskId(frontmatter) !== taskId) {
    throw new TcoError('not_found', `Task not found: ${taskId}`);
  }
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
 * and verify forbidden characters (`# | ^ [ ]`) plus round-trip link resolution.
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
  const linktext = shortestLinktext(canonicalParent, countNoteNames(filesWithChild));
  const link = `[[${linktext}]]`;
  const linkpath = readWikilinkPath(link);
  const resolved = linkpath ? resolveLink(linkpath, canonicalChild, filesWithChild) : null;
  if (FORBIDDEN_WIKILINK_CHARS.test(linktext) || resolved !== canonicalParent) {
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

/**
 * Reject adding a new child note at `childFilePath` if its presence would hijack any existing
 * `project`, `goal`, or `parent_task` link of `parent` or its ancestors.
 */
export function assertNewChildDoesNotBreakAncestorLinks(
  ancestors: readonly VisitedTaskNode[],
  childFilePath: string,
  vaultFiles: readonly string[],
): void {
  const filesWithChild = vaultFilesWith(vaultFiles, childFilePath);
  for (const ancestor of ancestors) {
    const beforeProject = resolveTaskProjectPath(ancestor.filePath, ancestor.frontmatter, vaultFiles);
    const afterProject = resolveTaskProjectPath(ancestor.filePath, ancestor.frontmatter, filesWithChild);
    if (beforeProject !== afterProject) {
      throw new TcoError(
        'conflict',
        `Creating ${childFilePath} would hijack the project link of ancestor task ${ancestor.filePath} ` +
        `(resolved to ${beforeProject ?? '(none)'} before, ${afterProject ?? '(none)'} after); choose a different task name. Nothing was written.`,
      );
    }

    const goalLinkpath = readWikilinkPath(ancestor.frontmatter.goal);
    if (goalLinkpath) {
      const beforeGoal = resolveLink(goalLinkpath, ancestor.filePath, vaultFiles);
      const afterGoal = resolveLink(goalLinkpath, ancestor.filePath, filesWithChild);
      if (beforeGoal !== afterGoal) {
        throw new TcoError(
          'conflict',
          `Creating ${childFilePath} would hijack the goal link of ancestor task ${ancestor.filePath} ` +
          `(resolved to ${beforeGoal ?? '(none)'} before, ${afterGoal ?? '(none)'} after); choose a different task name. Nothing was written.`,
        );
      }
    }

    const beforeParent = readParentTaskPath(ancestor.filePath, ancestor.frontmatter, vaultFiles);
    const afterParent = readParentTaskPath(ancestor.filePath, ancestor.frontmatter, filesWithChild);
    if (beforeParent !== afterParent) {
      throw new TcoError(
        'conflict',
        `Creating ${childFilePath} would hijack the parent_task link of ancestor task ${ancestor.filePath} ` +
        `(resolved to ${beforeParent ?? '(none)'} before, ${afterParent ?? '(none)'} after); choose a different task name. Nothing was written.`,
      );
    }
  }
}

/**
 * Compute the `project` / `project_path` frontmatter value a new subtask inherits from its parent
 * when neither `--project` nor `--goal` was explicitly given. Falls back to `project_path` if the
 * resolved project note's filename cannot be represented as a valid wikilink (e.g. `C#.md`).
 */
export function inheritedParentProject(
  parent: ResolvedParentTask,
  childFilePath: string,
  vaultFiles: readonly string[],
): InheritedParentProject {
  const canonicalParent = canonicalVaultPath(parent.filePath, vaultFiles);
  const parentProjectPath = resolveTaskProjectPath(canonicalParent, parent.frontmatter, vaultFiles);
  const filesWithChild = vaultFilesWith(vaultFiles, childFilePath);
  const canonicalChild = canonicalVaultPath(childFilePath, filesWithChild);
  const rawProject = typeof parent.frontmatter.project === 'string' && parent.frontmatter.project.trim() !== ''
    ? parent.frontmatter.project
    : undefined;

  if (!parentProjectPath) {
    return rawProject ? { project: rawProject } : {};
  }

  if (rawProject) {
    const linkpath = readWikilinkPath(rawProject);
    if (
      linkpath &&
      !FORBIDDEN_WIKILINK_CHARS.test(linkpath) &&
      resolveLink(linkpath, canonicalChild, filesWithChild) === parentProjectPath
    ) {
      return { project: rawProject };
    }
  }

  const shortest = shortestLinktext(parentProjectPath, countNoteNames(filesWithChild));
  if (!FORBIDDEN_WIKILINK_CHARS.test(shortest)) {
    const link = `[[${shortest}]]`;
    const linkpath = readWikilinkPath(link);
    if (linkpath && resolveLink(linkpath, canonicalChild, filesWithChild) === parentProjectPath) {
      return { project: link };
    }
  }

  return { projectPath: parentProjectPath };
}
