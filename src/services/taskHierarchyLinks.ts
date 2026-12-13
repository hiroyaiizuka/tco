/**
 * Unreadable-safe wikilink resolution and Obsidian YAML 1.2 effective-goal checking
 * for `tco show` subtask hierarchy (v3.1.3 EffectiveGoal.ts & GoalTreeData.ts parity).
 */
import { GOAL_LINK_KEY, isGoalPath, PARENT_TASK_KEY } from './goalConfig.js';
import { canonicalVaultPath } from './taskParentLinks.js';
import { obsidianNormalizePath } from '../utils/obsidianFrontmatter.js';
import { findVaultFile, readWikilinkPath, resolveLink } from '../utils/wikilink.js';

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
 * Minimum slash-depth of any markdown file inside `dirNfc` that could suffix-match `targetNfc`,
 * accounting for overlapping path segments between the tail of `dirNfc` and the directory prefix
 * of `targetNfc` (e.g. `dir = "Other/G/H"`, `target = "G/H/Deep"` -> overlap `G/H` -> `Other/G/H/Deep.md`, depth 3).
 */
export function minUnreadableMatchDepth(dirNfc: string, targetNfc: string): number {
  const dirSegs = dirNfc === '' ? [] : dirNfc.split('/');
  const targetSegs = targetNfc.split('/');
  const maxPossible = Math.min(dirSegs.length, targetSegs.length - 1);
  let maxOverlap = 0;
  for (let k = 1; k <= maxPossible; k++) {
    let allMatch = true;
    for (let i = 0; i < k; i++) {
      if (dirSegs[dirSegs.length - k + i].toLowerCase() !== targetSegs[i].toLowerCase()) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) maxOverlap = k;
  }
  return dirSegs.length + targetSegs.length - maxOverlap - 1;
}

/**
 * Resolve `linkpath` from `sourcePath` when parts of the vault could not be listed (`unreadableDirs`).
 * Returns `dest` only when no file hidden inside `unreadableDirs` could outrank `dest`
 * under Obsidian's wikilink resolution tiers; otherwise returns `null` rather than guessing.
 */
export function resolveLinkWithUnreadable(
  linkpath: string,
  sourcePath: string,
  vaultFiles: readonly string[],
  unreadableDirs: readonly string[],
): string | null {
  const canonicalSource = canonicalVaultPath(sourcePath, vaultFiles);
  const dest = resolveLink(linkpath, canonicalSource, vaultFiles);
  if (!dest) return null;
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
  for (const dir of unreadableNorm) {
    if (minUnreadableMatchDepth(dir, targetNfc) <= destDepth) return null;
  }
  return dest;
}

/** Resolve `parent_task` safely in the presence of `unreadableDirs`, ignoring self-links. */
export function resolveParentTaskPathWithUnreadable(
  sourcePath: string,
  frontmatter: Record<string, unknown> | null | undefined,
  vaultFiles: readonly string[],
  unreadableDirs: readonly string[],
): string | null {
  const linkpath = readWikilinkPath(frontmatter?.[PARENT_TASK_KEY]);
  if (!linkpath) return null;
  const canonicalSource = canonicalVaultPath(sourcePath, vaultFiles);
  const dest = resolveLinkWithUnreadable(linkpath, canonicalSource, vaultFiles, unreadableDirs);
  return dest && dest !== canonicalSource ? dest : null;
}

function isUnderUnreadableDir(normalizedPath: string, unreadableDirs: readonly string[]): boolean {
  if (unreadableDirs.length === 0) return false;
  const normPath = normalizedPath.toLowerCase();
  if (!normPath || normPath === '/') return false;
  for (const dir of unreadableDirs) {
    const normDir = obsidianNormalizePath(dir).toLowerCase();
    if (normDir === '/' || normPath === normDir || normPath.startsWith(`${normDir}/`)) {
      return true;
    }
  }
  return false;
}

export function resolveProjectPathWithUnreadable(
  taskPath: string,
  frontmatter: Record<string, unknown>,
  vaultFiles: readonly string[],
  unreadableDirs: readonly string[],
): string | null {
  const explicit = frontmatter.project_path;
  if (typeof explicit === 'string' && explicit.trim()) {
    const normalized = obsidianNormalizePath(explicit.trim());
    if (normalized !== '/') {
      const found = findVaultFile(normalized, vaultFiles);
      if (found) return found;
      if (isUnderUnreadableDir(normalized, unreadableDirs)) return null;
    }
  }
  const linkpath = readWikilinkPath(frontmatter.project);
  if (!linkpath) return null;
  return resolveLinkWithUnreadable(linkpath, taskPath, vaultFiles, unreadableDirs);
}

export interface EffectiveGoalCheckInput {
  taskPath: string;
  frontmatter: Record<string, unknown>;
  goalsFolder: string;
  vaultFiles: readonly string[];
  unreadableDirs: readonly string[];
  readProjectObsidian: (
    projectPath: string,
  ) => Promise<{ hasBlock: boolean; frontmatter: Record<string, unknown> } | null>;
}

/**
 * Whether `taskPath` has an effective goal under Obsidian YAML 1.2 (own `goal` or project's `goal`),
 * mirroring plugin `EffectiveGoal.resolveTaskGoal` without expanding YAML 1.1 merge keys and
 * without guessing across `unreadableDirs`.
 */
export async function hasEffectiveObsidianGoal(input: EffectiveGoalCheckInput): Promise<boolean> {
  const { taskPath, frontmatter, goalsFolder, vaultFiles, unreadableDirs, readProjectObsidian } = input;

  const ownGoalLink = readWikilinkPath(frontmatter[GOAL_LINK_KEY]);
  if (ownGoalLink) {
    const ownDest = resolveLinkWithUnreadable(ownGoalLink, taskPath, vaultFiles, unreadableDirs);
    if (ownDest && isGoalPath(ownDest, goalsFolder)) return true;
  }

  const projectPath = resolveProjectPathWithUnreadable(taskPath, frontmatter, vaultFiles, unreadableDirs);
  if (!projectPath) return false;

  const projectNote = await readProjectObsidian(projectPath);
  if (!projectNote?.hasBlock) return false;

  const projGoalLink = readWikilinkPath(projectNote.frontmatter[GOAL_LINK_KEY]);
  if (!projGoalLink) return false;
  const projGoalDest = resolveLinkWithUnreadable(projGoalLink, projectPath, vaultFiles, unreadableDirs);
  return projGoalDest !== null && isGoalPath(projGoalDest, goalsFolder);
}
