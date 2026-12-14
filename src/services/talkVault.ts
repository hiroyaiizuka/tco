/**
 * Obsidian YAML 1.2 vault readers for TalkService: reads goal notes, parent
 * links (ignoring YAML 1.1 merge keys and invalid `--- ` delimiters), and
 * goal-path blocks (`subject: 'goal'`). Read-only.
 *
 * A note that cannot be read is not the same as one whose frontmatter does not
 * parse. Obsidian indexes the second without its frontmatter and still reads
 * its text; the plugin's goalPathBlockFor gets an error from cachedRead on the
 * first, and gives no goal path at all (null).
 */
import type { VaultService } from './VaultService.js';
import { SETTINGS_PATH } from './SettingsService.js';
import {
  GOAL_SETUP_WARNINGS,
  type GoalNote,
  type GoalNotesResult,
  type GoalService,
  type GoalWarning,
} from './GoalService.js';
import {
  compareGoals,
  goalName,
  goalNameAsListed,
  inVaultSpelling,
  isGoalPath,
  reachesNode,
  readGoalFields,
  resolveTaskProjectPath,
} from './goalConfig.js';
import { GOAL_PATH_MAX_DEPTH, collectGoalChain, goalSections } from './goalSections.js';
import { buildGoalPathBlock } from './aiContextPrompt.js';
import { hasObsidianFrontMatter, readFrontMatter } from '../utils/obsidianFrontmatter.js';
import { displayTitle, taskNoteName } from '../utils/taskTitle.js';
import { resolveLink } from '../utils/wikilink.js';

export interface ParsedObsidianNote {
  raw: string;
  frontmatter: Record<string, unknown>;
  /** False when the file could not be read at all (its text is then ''). */
  readable: boolean;
  /** What went wrong, for a warning: the read, or else the frontmatter's YAML; null when nothing did. */
  error: string | null;
}

export interface ObsidianGoalsResult extends GoalNotesResult {
  rawByPath: ReadonlyMap<string, string>;
  /** Goal notes that could not be read (not those whose frontmatter did not parse). */
  unreadable: ReadonlySet<string>;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Reads a note and parses its frontmatter using Obsidian's YAML 1.2 parser (`yaml` v2). */
export async function readObsidianNote(vault: VaultService, filePath: string): Promise<ParsedObsidianNote> {
  let raw: string;
  try {
    raw = await vault.readFile(filePath);
  } catch (err) {
    return { raw: '', frontmatter: {}, readable: false, error: `Failed to read the note: ${errorText(err)}` };
  }
  const unbommed = raw.replace(/^\uFEFF/, '');
  if (!hasObsidianFrontMatter(unbommed)) {
    return { raw, frontmatter: {}, readable: true, error: null };
  }
  try {
    return { raw, frontmatter: readFrontMatter(unbommed), readable: true, error: null };
  } catch (err) {
    return { raw, frontmatter: {}, readable: true, error: `Failed to parse frontmatter: ${errorText(err)}` };
  }
}

/** Loads all goal notes with Obsidian YAML 1.2 frontmatter parsing and cycle detection. */
export async function loadObsidianGoals(
  vault: VaultService,
  goalService: GoalService,
  vaultFiles: readonly string[],
): Promise<ObsidianGoalsResult> {
  const goalsFolder = goalService.getGoalsFolder();
  if (!goalService.isEnabled()) {
    return {
      goalFeature: 'off', goalsFolder, goals: [], warnings: [], vaultFiles, linkedParents: new Map(), rawByPath: new Map(), unreadable: new Set(),
    };
  }
  if (!goalsFolder) {
    return {
      goalFeature: 'on',
      goalsFolder: null,
      goals: [],
      warnings: [{
        code: 'goals-folder-unset',
        path: SETTINGS_PATH,
        message: `goalFeatureEnabled is on, but goalsFolder is not set in ${SETTINGS_PATH}`,
      }],
      vaultFiles,
      linkedParents: new Map(),
      rawByPath: new Map(),
      unreadable: new Set(),
    };
  }
  if (!vault.getFolderState(goalsFolder).exists) {
    return {
      goalFeature: 'on',
      goalsFolder,
      goals: [],
      warnings: [{
        code: 'goals-folder-missing',
        path: goalsFolder,
        message: `Goals folder "${goalsFolder}" does not exist`,
      }],
      vaultFiles,
      linkedParents: new Map(),
      rawByPath: new Map(),
      unreadable: new Set(),
    };
  }

  const goalFiles = inVaultSpelling(await vault.listMarkdownFiles(goalsFolder), vaultFiles);
  const prefix = goalService.getGoalTitlePrefix();
  const warnings: GoalWarning[] = [];
  const rawByPath = new Map<string, string>();
  const unreadable = new Set<string>();
  const rawEntries: Array<{ path: string; name: string; fields: ReturnType<typeof readGoalFields> }> = [];
  const entryByPath = new Map<string, { path: string; name: string; fields: ReturnType<typeof readGoalFields> }>();

  for (const filePath of goalFiles) {
    const note = await readObsidianNote(vault, filePath);
    if (note.error) {
      warnings.push({ code: 'invalid-frontmatter', path: filePath, message: note.error });
    }
    if (!note.readable) unreadable.add(filePath);
    rawByPath.set(filePath, note.raw);
    const entry = { path: filePath, name: goalName(taskNoteName(filePath), prefix), fields: readGoalFields(note.frontmatter) };
    rawEntries.push(entry);
    entryByPath.set(filePath, entry);
  }

  const linkedParents = new Map<string, string | null>();
  for (const entry of rawEntries) {
    const parentLink = entry.fields.parentLink;
    if (!parentLink) {
      linkedParents.set(entry.path, null);
      continue;
    }
    const target = resolveLink(parentLink, entry.path, vaultFiles);
    if (!target) {
      linkedParents.set(entry.path, null);
      warnings.push({ code: 'parent-not-found', path: entry.path, message: `parent_goal "${parentLink}" was not found; treated as a top-level goal` });
    } else if (target === entry.path) {
      linkedParents.set(entry.path, null);
      warnings.push({ code: 'parent-self', path: entry.path, message: `parent_goal "${parentLink}" points to itself; treated as a top-level goal` });
    } else if (!isGoalPath(target, goalsFolder) || !entryByPath.has(target)) {
      linkedParents.set(entry.path, null);
      warnings.push({
        code: 'parent-outside-goals-folder',
        path: entry.path,
        message: `parent_goal "${parentLink}" resolves to "${target}" outside "${goalsFolder}"; treated as a top-level goal`,
      });
    } else {
      linkedParents.set(entry.path, target);
    }
  }

  const cyclePaths = new Set<string>();
  for (const entry of rawEntries) {
    const parentPath = linkedParents.get(entry.path) ?? null;
    if (parentPath && reachesNode(entry.path, parentPath, linkedParents)) {
      cyclePaths.add(entry.path);
      warnings.push({ code: 'parent-cycle', path: entry.path, message: `parent_goal "${entry.fields.parentLink}" forms a cycle; treated as a top-level goal` });
    }
  }

  const goals: GoalNote[] = rawEntries.map(entry => {
    const parentPath = cyclePaths.has(entry.path) ? null : (linkedParents.get(entry.path) ?? null);
    const parentEntry = parentPath ? entryByPath.get(parentPath) ?? null : null;
    return {
      path: entry.path,
      name: entry.name,
      parent: parentEntry ? { path: parentEntry.path, name: parentEntry.name } : null,
      status: entry.fields.status,
      due: entry.fields.due,
      order: entry.fields.order,
    };
  });
  goals.sort(compareGoals);
  return { goalFeature: 'on', goalsFolder, goals, warnings, vaultFiles, linkedParents, rawByPath, unreadable };
}

/**
 * The `# ゴールの道筋` block (`subject: 'goal'`) for the goal at `goalPath`, and
 * the warnings about goals on it. Null, as the plugin's goalPathBlockFor gives,
 * when a goal on the path could not be read; its warning stays.
 */
export function buildObsidianGoalPath(
  vault: VaultService,
  goalPath: string,
  loaded: ObsidianGoalsResult,
  goalPrefix: string,
): { goalPathBlock: string | null; warnings: GoalWarning[] } {
  const byPath = new Map(loaded.goals.map(note => [note.path, note]));
  const goal = byPath.get(goalPath);
  const parentOf = (note: GoalNote): GoalNote | null => {
    const parent = loaded.linkedParents.get(note.path);
    return parent ? byPath.get(parent) ?? null : null;
  };
  const chain = goal ? collectGoalChain(goal, parentOf, GOAL_PATH_MAX_DEPTH).reverse() : [];
  const onPath = new Set([goalPath, ...chain.map(note => note.path)]);
  const warnings = loaded.warnings.filter(w => GOAL_SETUP_WARNINGS.has(w.code) || onPath.has(w.path));
  if (chain.length === 0 || chain.some(note => loaded.unreadable.has(note.path))) {
    return { goalPathBlock: null, warnings };
  }
  const entries = chain.map(note => ({
    name: goalNameAsListed(taskNoteName(note.path), goalPrefix),
    ...goalSections(loaded.rawByPath.get(note.path) ?? ''),
    notePath: vault.resolve(note.path),
  }));
  return { goalPathBlock: buildGoalPathBlock(entries, { subject: 'goal', askForProgress: false }), warnings };
}

/** Compares strings by Unicode code point, whatever the locale (UTF-16 order differs past U+FFFF). */
function compareCodePoints(left: string, right: string): number {
  const a = Array.from(left, char => char.codePointAt(0) ?? 0);
  const b = Array.from(right, char => char.codePointAt(0) ?? 0);
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

/**
 * Lists display names of all tasks linked to `projectPath` under Obsidian YAML 1.2
 * (`project_path` else `project`), subtasks included: the set and the text the
 * plugin's goal tree gives a project session (GoalTreeView.runProjectSession).
 * The plugin lists them in Obsidian's in-memory folder order (folder.children),
 * which the disk cannot give back, so tco lists them by vault path, compared
 * by code point. A task whose `project_path` names a file of another kind
 * belongs to that file, as in the plugin; `otherFiles` gives those files, and
 * is asked for only when a task has a `project_path`.
 */
export async function listObsidianProjectTaskNames(
  vault: VaultService,
  projectPath: string,
  taskFiles: readonly string[],
  vaultFiles: readonly string[],
  otherFiles: () => Promise<readonly string[]>,
): Promise<string[]> {
  const matched: Array<{ name: string; path: string }> = [];
  for (const taskPath of taskFiles) {
    const note = await readObsidianNote(vault, taskPath);
    if (note.error) continue;
    const explicit = note.frontmatter.project_path;
    const others = typeof explicit === 'string' && explicit.trim() ? await otherFiles() : [];
    if (resolveTaskProjectPath(taskPath, note.frontmatter, vaultFiles, others) !== projectPath) continue;
    matched.push({ name: displayTitle({ frontmatter: note.frontmatter, name: taskNoteName(taskPath) }), path: taskPath });
  }
  matched.sort((left, right) => compareCodePoints(left.path, right.path));
  return matched.map(task => task.name);
}
