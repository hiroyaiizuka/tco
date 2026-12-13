/**
 * Cycle detection and ancestor link-hijacking guards for `tco add / edit --parent`
 * (Obsidian YAML 1.2 parity).
 */
import type { VaultService } from './VaultService.js';
import { GOAL_LINK_KEY, GOAL_PARENT_KEY, resolveTaskProjectPath } from './goalConfig.js';
import {
  canonicalVaultPath,
  readObsidianFrontmatter,
  readParentTaskPath,
  vaultFilesWith,
  type VisitedTaskNode,
} from './taskParentLinks.js';
import { TcoError } from '../utils/tcoError.js';
import { readWikilinkPath, resolveLink } from '../utils/wikilink.js';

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
 * Reject adding a new child note at `childFilePath` if its presence would hijack any existing
 * `project`, `goal`, `parent_task`, resolved project's `goal`, or goal chain's `parent_goal` link.
 */
export async function assertNewChildDoesNotBreakAncestorLinks(
  vault: Pick<VaultService, 'readFile'>,
  ancestors: readonly VisitedTaskNode[],
  childFilePath: string,
  vaultFiles: readonly string[],
): Promise<void> {
  const filesWithChild = vaultFilesWith(vaultFiles, childFilePath);
  const noteCache = new Map<string, { hasBlock: boolean; frontmatter: Record<string, unknown> }>();
  const checkedProjects = new Set<string>();
  const checkedGoals = new Set<string>();

  const readCached = async (path: string) => {
    const cached = noteCache.get(path);
    if (cached) return cached;
    let raw: string;
    try {
      raw = await vault.readFile(path);
    } catch (err) {
      throw new TcoError(
        'io_error',
        `Cannot read ${path} while checking ancestor links: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }
    const parsed = readObsidianFrontmatter(raw);
    noteCache.set(path, parsed);
    return parsed;
  };

  const assertLinkStable = (
    kind: string,
    ownerLabel: string,
    before: string | null,
    after: string | null,
  ): void => {
    if (before !== after) {
      throw new TcoError(
        'conflict',
        `Creating ${childFilePath} would hijack the ${kind} link of ${ownerLabel} ` +
        `(resolved to ${before ?? '(none)'} before, ${after ?? '(none)'} after); choose a different task name. Nothing was written.`,
      );
    }
  };

  const assertGoalChainStable = async (startGoalPath: string): Promise<void> => {
    let current: string | null = startGoalPath;
    const seen = new Set<string>();
    while (current && !seen.has(current) && !checkedGoals.has(current)) {
      seen.add(current);
      checkedGoals.add(current);
      const { hasBlock, frontmatter } = await readCached(current);
      if (!hasBlock) break;
      const parentGoalLink = readWikilinkPath(frontmatter[GOAL_PARENT_KEY]);
      if (!parentGoalLink) break;
      const before = resolveLink(parentGoalLink, current, vaultFiles);
      const after = resolveLink(parentGoalLink, current, filesWithChild);
      assertLinkStable('parent_goal', `goal ${current}`, before, after);
      current = before;
    }
  };

  for (const ancestor of ancestors) {
    const beforeProject = resolveTaskProjectPath(ancestor.filePath, ancestor.frontmatter, vaultFiles);
    const afterProject = resolveTaskProjectPath(ancestor.filePath, ancestor.frontmatter, filesWithChild);
    assertLinkStable('project', `ancestor task ${ancestor.filePath}`, beforeProject, afterProject);

    if (beforeProject && !checkedProjects.has(beforeProject)) {
      checkedProjects.add(beforeProject);
      const proj = await readCached(beforeProject);
      if (proj.hasBlock) {
        const projGoalLink = readWikilinkPath(proj.frontmatter[GOAL_LINK_KEY]);
        if (projGoalLink) {
          const beforeProjGoal = resolveLink(projGoalLink, beforeProject, vaultFiles);
          const afterProjGoal = resolveLink(projGoalLink, beforeProject, filesWithChild);
          assertLinkStable('goal', `project ${beforeProject}`, beforeProjGoal, afterProjGoal);
          if (beforeProjGoal) await assertGoalChainStable(beforeProjGoal);
        }
      }
    }

    const goalLinkpath = readWikilinkPath(ancestor.frontmatter[GOAL_LINK_KEY]);
    if (goalLinkpath) {
      const beforeGoal = resolveLink(goalLinkpath, ancestor.filePath, vaultFiles);
      const afterGoal = resolveLink(goalLinkpath, ancestor.filePath, filesWithChild);
      assertLinkStable('goal', `ancestor task ${ancestor.filePath}`, beforeGoal, afterGoal);
      if (beforeGoal) await assertGoalChainStable(beforeGoal);
    }

    const beforeParent = readParentTaskPath(ancestor.filePath, ancestor.frontmatter, vaultFiles);
    const afterParent = readParentTaskPath(ancestor.filePath, ancestor.frontmatter, filesWithChild);
    assertLinkStable('parent_task', `ancestor task ${ancestor.filePath}`, beforeParent, afterParent);
  }
}
