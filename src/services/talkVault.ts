/**
 * Obsidian YAML 1.2 vault readers for TalkService: reads goal notes, parent
 * links (ignoring YAML 1.1 merge keys and invalid `--- ` delimiters), and
 * goal-path blocks (`subject: 'goal'`). Read-only.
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
  GOAL_TREE_ORDER_KEY,
  compareGoals,
  compareOrder,
  goalName,
  goalNameAsListed,
  inVaultSpelling,
  isGoalPath,
  reachesNode,
  readGoalFields,
  readOrder,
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
  error: string | null;
}

export interface ObsidianGoalsResult extends GoalNotesResult {
  rawByPath: ReadonlyMap<string, string>;
}

/** Reads a note and parses its frontmatter using Obsidian's YAML 1.2 parser (`yaml` v2). */
export async function readObsidianNote(vault: VaultService, filePath: string): Promise<ParsedObsidianNote> {
  let raw: string;
  try {
    raw = await vault.readFile(filePath);
  } catch (err) {
    return { raw: '', frontmatter: {}, error: err instanceof Error ? err.message : String(err) };
  }
  const unbommed = raw.replace(/^\uFEFF/, '');
  if (!hasObsidianFrontMatter(unbommed)) {
    return { raw, frontmatter: {}, error: null };
  }
  try {
    return { raw, frontmatter: readFrontMatter(unbommed), error: null };
  } catch (err) {
    return { raw, frontmatter: {}, error: err instanceof Error ? err.message : String(err) };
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
    return { goalFeature: 'off', goalsFolder, goals: [], warnings: [], vaultFiles, linkedParents: new Map(), rawByPath: new Map() };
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
    };
  }

  const goalFiles = inVaultSpelling(await vault.listMarkdownFiles(goalsFolder), vaultFiles);
  const prefix = goalService.getGoalTitlePrefix();
  const warnings: GoalWarning[] = [];
  const rawByPath = new Map<string, string>();
  const rawEntries: Array<{ path: string; name: string; fields: ReturnType<typeof readGoalFields> }> = [];
  const entryByPath = new Map<string, { path: string; name: string; fields: ReturnType<typeof readGoalFields> }>();

  for (const filePath of goalFiles) {
    const note = await readObsidianNote(vault, filePath);
    if (note.error) {
      warnings.push({ code: 'invalid-frontmatter', path: filePath, message: `Failed to parse frontmatter: ${note.error}` });
    }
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
  return { goalFeature: 'on', goalsFolder, goals, warnings, vaultFiles, linkedParents, rawByPath };
}

/** Builds the `# ゴールの道筋` block (`subject: 'goal'`) and filters warnings to goals on the path. */
export function buildObsidianGoalPath(
  vault: VaultService,
  goal: GoalNote,
  loaded: ObsidianGoalsResult,
  goalPrefix: string,
): { goalPathBlock: string | null; warnings: GoalWarning[] } {
  const byPath = new Map(loaded.goals.map(note => [note.path, note]));
  const parentOf = (note: GoalNote): GoalNote | null => {
    const parent = loaded.linkedParents.get(note.path);
    return parent ? byPath.get(parent) ?? null : null;
  };
  const chain = collectGoalChain(goal, parentOf, GOAL_PATH_MAX_DEPTH).reverse();
  const entries = chain.map(note => ({
    name: goalNameAsListed(taskNoteName(note.path), goalPrefix),
    ...goalSections(loaded.rawByPath.get(note.path) ?? ''),
    notePath: vault.resolve(note.path),
  }));
  const onPath = new Set(chain.map(note => note.path));
  return {
    goalPathBlock: buildGoalPathBlock(entries, { subject: 'goal', askForProgress: false }),
    warnings: loaded.warnings.filter(w => GOAL_SETUP_WARNINGS.has(w.code) || onPath.has(w.path)),
  };
}

/**
 * Lists display names of all tasks linked to `projectPath` under Obsidian YAML 1.2
 * (`project_path` else `project`), sorted deterministically by `goal_order` -> name -> path.
 */
export async function listObsidianProjectTaskNames(
  vault: VaultService,
  projectPath: string,
  taskFiles: readonly string[],
  vaultFiles: readonly string[],
): Promise<string[]> {
  const matched: Array<{ name: string; path: string; order: number | null }> = [];
  for (const taskPath of taskFiles) {
    const note = await readObsidianNote(vault, taskPath);
    if (note.error) continue;
    if (resolveTaskProjectPath(taskPath, note.frontmatter, vaultFiles) !== projectPath) continue;
    matched.push({
      name: displayTitle({ frontmatter: note.frontmatter, name: taskNoteName(taskPath) }),
      path: taskPath,
      order: readOrder(note.frontmatter[GOAL_TREE_ORDER_KEY]),
    });
  }
  matched.sort((left, right) =>
    compareOrder(left.order, right.order) ||
    left.name.localeCompare(right.name, 'ja') ||
    left.path.localeCompare(right.path, 'en'));
  return matched.map(task => task.name);
}
