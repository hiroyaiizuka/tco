/**
 * Goal configuration, frontmatter readers, display naming, and ordering rules.
 * Mirrors the TaskChute plugin's GoalConfig.ts / EffectiveGoal.ts / ProjectInstructionsConfig.ts (v3.1.1).
 */
import type { TaskChuteSettings } from '../types/index.js';
import type { VaultService } from './VaultService.js';
import { obsidianNormalizePath } from '../utils/obsidianFrontmatter.js';
import { findVaultFile, readWikilinkPath, resolveLink } from '../utils/wikilink.js';
import { TcoError } from '../utils/tcoError.js';

export const GOAL_PARENT_KEY = 'parent_goal';
export const GOAL_STATUS_KEY = 'status';
export const GOAL_DUE_KEY = 'due';
export const GOAL_ORDER_KEY = 'order';
export const GOAL_LINK_KEY = 'goal';
export const GOAL_TREE_ORDER_KEY = 'goal_order';
export const PARENT_TASK_KEY = 'parent_task';

export const GOAL_FEATURE_OFF_MESSAGE = 'Goal feature is off (goalFeatureEnabled is not enabled in plugin settings).';
export const GOALS_FOLDER_UNSET_MESSAGE = 'Goals folder is not configured (goalsFolder is not set in .obsidian/plugins/taskchute-plus/data.json).';
export const GOAL_CYCLE_ERROR_MESSAGE = 'A goal cannot sit under itself or a goal below it.';

export const DEFAULT_GOAL_TITLE_PREFIX = 'Goal - ';
export const DEFAULT_PROJECT_TITLE_PREFIX = 'Project - ';

export const GOAL_TEMPLATE_HEADINGS = {
  purpose: '目的',
  successLine: '達成ライン',
  notes: 'メモ',
} as const;

export const TASKCHUTE_KIND_KEY = 'taskchute_kind';
export const PROJECT_INSTRUCTIONS_KIND = 'project-instructions';

export const GOAL_STATUSES = ['todo', 'in-progress', 'done'] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];

export function isGoalStatus(value: string): value is GoalStatus {
  return (GOAL_STATUSES as readonly string[]).includes(value);
}

export interface GoalFields {
  /** Link path of the parent goal, or null for a top-level goal. */
  parentLink: string | null;
  status: GoalStatus;
  /** YYYY-MM-DD, or null. */
  due: string | null;
  /** Place among its siblings, or null (after the ordered ones, by name). */
  order: number | null;
}

export type EffectiveGoalSource = 'task' | 'project';

export interface EffectiveGoal<T> {
  goal: T;
  source: EffectiveGoalSource;
}

export function isGoalFeatureEnabled(settings: Pick<TaskChuteSettings, 'goalFeatureEnabled'>): boolean {
  return settings.goalFeatureEnabled === true;
}

/** Whether this frontmatter marks a project AI instructions note (skipped by project lists). */
export function isProjectInstructionsFrontmatter(
  frontmatter: Record<string, unknown> | null | undefined,
): boolean {
  return frontmatter?.[TASKCHUTE_KIND_KEY] === PROJECT_INSTRUCTIONS_KIND;
}

export function readGoalFields(frontmatter: Record<string, unknown> | null | undefined): GoalFields {
  const fm = frontmatter && typeof frontmatter === 'object' ? frontmatter : {};
  return {
    parentLink: readWikilinkPath(fm[GOAL_PARENT_KEY]),
    status: readGoalStatus(fm[GOAL_STATUS_KEY]),
    due: readDue(fm[GOAL_DUE_KEY]),
    order: readOrder(fm[GOAL_ORDER_KEY]),
  };
}

export function readGoalStatus(value: unknown): GoalStatus {
  if (typeof value !== 'string') return 'todo';
  const normalized = value.trim().toLowerCase().replace(/[\s_]+/g, '-');
  if (normalized === 'done' || normalized === 'completed') return 'done';
  if (normalized === 'in-progress') return 'in-progress';
  return 'todo';
}

/** A saved place among siblings (a number, or a numeric string), or null. */
export function readOrder(value: unknown): number | null {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) ? number : null;
}

/** Saved places first, in order; 0 when neither, or both the same, decide. */
export function compareOrder(left: number | null, right: number | null): number {
  if (left !== null && right !== null) return left - right;
  if (left !== null) return -1;
  if (right !== null) return 1;
  return 0;
}

/**
 * Siblings in their saved order (`order`), then the rest by name.
 * Matches the plugin's compareGoals exactly.
 */
export function compareGoals(
  left: { name: string; order: number | null },
  right: { name: string; order: number | null },
): number {
  return compareOrder(left.order, right.order) || left.name.localeCompare(right.name, 'ja');
}

export function readDue(value: unknown): string | null {
  // YAML turns an unquoted date (or !!timestamp) into a Date.
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return null;
  // A day the calendar does not have (2026-02-31) is malformed, like any hand-written mistake.
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? trimmed
    : null;
}

export function validateGoalDue(value: string): string {
  const parsed = readDue(value);
  if (!parsed) {
    throw new TcoError('invalid_argument', `--due must be a valid calendar date in YYYY-MM-DD format (got "${value}").`);
  }
  return parsed;
}

/** The body a new goal note starts with (matches plugin's goalNoteTemplate). */
export function goalNoteTemplate(headings: {
  purpose: string;
  successLine: string;
  notes: string;
} = GOAL_TEMPLATE_HEADINGS): string {
  return [`## ${headings.purpose}`, '', '', `## ${headings.successLine}`, '', '', `## ${headings.notes}`, '', ''].join('\n');
}

/** A goal note's file name as it can be saved (matches plugin's sanitizeGoalFileName). */
export function sanitizeGoalFileName(name: string): string {
  return name
    .normalize('NFKC')
    .replace(/\p{C}+/gu, '')
    .replace(/[\\/:|<>?*"#^[\]]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '')
    .replace(/\.+$/, '')
    .trim();
}

/** Normalizes a goalTitlePrefix the same way the plugin's setGoalTitlePrefix does. */
export function normalizeGoalTitlePrefix(prefix: string | null | undefined): string {
  const sample = sanitizeGoalFileName(`${prefix ?? ''}x`);
  return sample.endsWith('x') ? sample.slice(0, -1) : '';
}

/** The file name for a new goal called `name`: the prefix put in front, once (matches plugin's goalFileName). */
export function goalFileName(name: string, prefix: string = DEFAULT_GOAL_TITLE_PREFIX): string {
  const trimmed = name.trim();
  const normalizedPrefix = normalizeGoalTitlePrefix(prefix);
  if (!normalizedPrefix || sanitizeGoalFileName(trimmed).startsWith(normalizedPrefix)) return trimmed;
  return `${normalizedPrefix}${trimmed}`;
}

/** The display name of a goal note: its file basename without the configured prefix. */
export function goalName(basename: string, prefix: string = DEFAULT_GOAL_TITLE_PREFIX): string {
  return goalNameAsListed(basename.normalize('NFC'), prefix);
}

/** The plugin's goalName: the file name as Obsidian lists it (not made NFC), without the prefix. */
export function goalNameAsListed(basename: string, prefix: string = DEFAULT_GOAL_TITLE_PREFIX): string {
  const normalizedPrefix = normalizeGoalTitlePrefix(prefix);
  return normalizedPrefix && basename.startsWith(normalizedPrefix)
    ? basename.slice(normalizedPrefix.length).trimStart() || basename
    : basename;
}

/** The pure effective-goal rule: task's own goal beats inherited project goal. */
export function pickEffectiveGoal<T>(taskGoal: T | null, projectGoal: T | null): EffectiveGoal<T> | null {
  if (taskGoal !== null) return { goal: taskGoal, source: 'task' };
  if (projectGoal !== null) return { goal: projectGoal, source: 'project' };
  return null;
}

/**
 * A folder listing in the spelling of `vaultFiles`, sorted. A folder listing
 * starts with the folder as set while links resolve to the spelling on disk,
 * and the two differ for an NFD folder, or a setting in another case, on
 * macOS. Exact spellings win; a file `vaultFiles` lacks (under a symlinked
 * folder, which the vault-wide walk skips) keeps its spelling.
 */
export function inVaultSpelling(folderFiles: readonly string[], vaultFiles: readonly string[]): string[] {
  return folderFiles.map(file => findVaultFile(file, vaultFiles, { anyCase: true }) ?? file).sort();
}

/**
 * The files a link can lead to besides the Markdown notes, of every other kind (getFirstLinkpathDest gives any
 * TFile): the complement of listMarkdownFiles, which keeps only names ending in lower-case `.md`, so `AGENTS.MD` is
 * here. Walked from the root and `folders` (the root walk does not enter a symlinked folder), sorted.
 */
export async function listOtherFiles(vault: Pick<VaultService, 'listFiles'>, folders: readonly string[]): Promise<string[]> {
  const [root, ...walked] = await Promise.all(['', ...folders].map(folder => vault.listFiles(folder)));
  // A folder set in another case lists its files in that case on a case-insensitive disk: take the vault's own.
  const files = new Set([root, ...walked.map(folder => inVaultSpelling(folder, root))].flat());
  return [...files].filter(file => !file.endsWith('.md')).sort();
}

/**
 * Whether `filePath` is a markdown note inside `goalsFolder`. Unicode forms
 * compare alike, so a folder set in NFC matches its NFD name on a macOS disk.
 */
export function isGoalPath(filePath: string, goalsFolder: string): boolean {
  const normFile = filePath.replace(/\\/g, '/').replace(/^\/+/, '').normalize('NFC');
  const normFolder = goalsFolder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').normalize('NFC');
  if (!normFolder) return false;
  return normFile.endsWith('.md') && normFile.startsWith(`${normFolder}/`);
}

/**
 * The goal note a note's `goal` frontmatter points at, or null (not set, gone,
 * not a markdown file, or outside `goalsFolder`). Mirrors plugin EffectiveGoal.readLinkedGoal.
 */
export function readLinkedGoalPath(
  sourcePath: string,
  frontmatter: Record<string, unknown> | null | undefined,
  goalsFolder: string,
  vaultFiles: readonly string[],
): string | null {
  const linkpath = readWikilinkPath(frontmatter?.[GOAL_LINK_KEY]);
  if (!linkpath) return null;
  const dest = resolveLink(linkpath, sourcePath, vaultFiles);
  if (!dest || !isGoalPath(dest, goalsFolder)) return null;
  return dest;
}

/**
 * The project note a task belongs to: `project_path` when set and pointing to an
 * existing vault file, otherwise `project: "[[Name]]"` resolved from `taskPath`.
 * Mirrors plugin ProjectInstructionsProvider.resolveTaskProjectFile. The plugin
 * takes `project_path` to a file of any kind; `otherFiles` lists the files besides
 * the Markdown `vaultFiles` it may name (none unless a caller lists them).
 */
export function resolveTaskProjectPath(
  taskPath: string,
  frontmatter: Record<string, unknown> | null | undefined,
  vaultFiles: readonly string[],
  otherFiles: readonly string[] = [],
): string | null {
  if (!frontmatter) return null;
  const explicit = frontmatter.project_path;
  if (typeof explicit === 'string' && explicit.trim()) {
    const normalized = obsidianNormalizePath(explicit.trim());
    if (normalized !== '/') {
      const found = findVaultFile(normalized, vaultFiles) ?? findVaultFile(normalized, otherFiles);
      if (found) return found;
    }
  }
  const linkpath = readWikilinkPath(frontmatter.project);
  if (!linkpath) return null;
  return resolveLink(linkpath, taskPath, vaultFiles);
}

/** Whether walking `parentOf` from `startPath` reaches `targetPath` (cycle detection). */
export function reachesNode(
  targetPath: string,
  startPath: string,
  parentOf: ReadonlyMap<string, string | null>,
): boolean {
  const seen = new Set<string>();
  let current: string | null = startPath;
  while (current && !seen.has(current)) {
    if (current === targetPath) return true;
    seen.add(current);
    current = parentOf.get(current) ?? null;
  }
  return false;
}
