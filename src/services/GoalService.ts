import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import type { FrontmatterService } from './FrontmatterService.js';
import { SETTINGS_PATH, type SettingsService } from './SettingsService.js';
import { resolveLink } from '../utils/wikilink.js';
import { taskNoteName } from '../utils/taskTitle.js';
import {
  DEFAULT_GOAL_TITLE_PREFIX,
  DEFAULT_PROJECT_TITLE_PREFIX,
  compareGoals,
  goalName,
  inVaultSpelling,
  isGoalFeatureEnabled,
  isGoalPath,
  reachesNode,
  readGoalFields,
  type EffectiveGoalSource,
  type GoalFields,
  type GoalStatus,
} from './goalConfig.js';
import { readGoalLinks, resolveEffectiveGoalPath, type GoalLinks } from './goalLinks.js';
import { buildGoalShow, type GoalShowResult } from './goalShow.js';
import { findGoal } from './goalLookup.js';
import { TcoError } from '../utils/tcoError.js';

/** Reads a note's text by its vault path. */
export type ReadText = (path: string) => Promise<string>;

export interface GoalRef {
  path: string;
  name: string;
}

export interface GoalNote {
  path: string;
  name: string;
  parent: GoalRef | null;
  status: GoalStatus;
  due: string | null;
  order: number | null;
}

export interface GoalListItem extends GoalNote {
  projectCount: number;
  taskCount: number;
}

export interface GoalTreeItem extends GoalListItem {
  children: GoalTreeItem[];
}

export type GoalWarningCode =
  | 'goals-folder-unset' |
  'goals-folder-missing' |
  'invalid-frontmatter' |
  'parent-not-found' |
  'parent-outside-goals-folder' |
  'parent-self' |
  'parent-cycle' |
  'project-goal-not-inherited';

/** Why no goal is found at all, whichever goal is asked for. */
export const GOAL_SETUP_WARNINGS: ReadonlySet<GoalWarningCode> = new Set(['goals-folder-unset', 'goals-folder-missing']);

export interface GoalWarning {
  code: GoalWarningCode;
  path: string;
  message: string;
}

export interface GoalNotesResult {
  goalFeature: 'on' | 'off';
  goalsFolder: string | null;
  goals: GoalNote[];
  warnings: GoalWarning[];
  vaultFiles: readonly string[];
  /**
   * Each goal's parent as its `parent_goal` resolves, before loops are cut
   * (the plugin's GoalRepository.read(...).parent); null for a top-level goal.
   */
  linkedParents: ReadonlyMap<string, string | null>;
}

export interface GoalListResult {
  goalFeature: 'on' | 'off';
  goalsFolder: string | null;
  goals: GoalListItem[];
  warnings: GoalWarning[];
}

export interface GoalTreeResult {
  goalFeature: 'on' | 'off';
  goalsFolder: string | null;
  goals: GoalTreeItem[];
  warnings: GoalWarning[];
}

export interface ResolvedTaskGoal {
  goal: GoalNote;
  source: EffectiveGoalSource;
  projectPath: string | null;
}

interface RawGoalEntry {
  path: string;
  name: string;
  fields: GoalFields;
}

/** Once a goal is found, goals are on and `goalsFolder` is set. */
export function goalsFolderOf(loaded: GoalNotesResult): string {
  if (!loaded.goalsFolder) throw new TcoError('goal_feature_off', 'goalsFolder is not set');
  return loaded.goalsFolder;
}

/**
 * GoalService - Reads goal notes, resolves parent links (including cycles),
 * computes effective task goals, and builds the goal list and tree.
 * Read-only: never writes to the vault or ~/.tcorc.
 */
export class GoalService {
  constructor(
    private readonly vault: VaultService,
    private readonly pathService: PathService,
    private readonly frontmatterService: FrontmatterService,
    private readonly settingsService: SettingsService,
  ) {}

  isEnabled(): boolean {
    return isGoalFeatureEnabled(this.settingsService.getSettings());
  }

  getGoalsFolder(): string | null {
    return this.pathService.getGoalFolderPath();
  }

  getGoalTitlePrefix(): string {
    const prefix = this.settingsService.getSettings().goalTitlePrefix;
    return typeof prefix === 'string' ? prefix : DEFAULT_GOAL_TITLE_PREFIX;
  }

  /**
   * Loads all goal notes from `goalsFolder`, resolves `parent_goal` links,
   * breaks cycles by placing cycle members at the root with warnings, and sorts
   * by the plugin's `compareGoals`. `readText` reads each goal note, for a command that keeps the version read.
   */
  async loadGoalNotes(readText?: ReadText): Promise<GoalNotesResult> {
    const goalsFolder = this.getGoalsFolder();
    if (!this.isEnabled()) {
      return { goalFeature: 'off', goalsFolder, goals: [], warnings: [], vaultFiles: [], linkedParents: new Map() };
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
        vaultFiles: [],
        linkedParents: new Map(),
      };
    }

    if (!this.vault.getFolderState(goalsFolder).exists) {
      return {
        goalFeature: 'on',
        goalsFolder,
        goals: [],
        warnings: [{
          code: 'goals-folder-missing',
          path: goalsFolder,
          message: `Goals folder "${goalsFolder}" does not exist`,
        }],
        vaultFiles: [],
        linkedParents: new Map(),
      };
    }

    const walked = (await this.vault.listMarkdownFiles('')).sort();
    const goalFiles = inVaultSpelling(await this.vault.listMarkdownFiles(goalsFolder), walked);
    // The vault-wide walk skips a symlinked folder that the goals folder listing follows. Obsidian follows it, so links reach those goals too.
    const listed = new Set(walked);
    const vaultFiles = [...walked, ...goalFiles.filter(file => !listed.has(file))].sort();
    const prefix = this.getGoalTitlePrefix();
    const warnings: GoalWarning[] = [];

    const rawEntries: RawGoalEntry[] = [];
    const rawByPath = new Map<string, RawGoalEntry>();

    for (const filePath of goalFiles) {
      const fm = await this.readFrontmatter(filePath, err => {
        warnings.push({
          code: 'invalid-frontmatter',
          path: filePath,
          message: `Failed to parse frontmatter: ${err instanceof Error ? err.message : String(err)}`,
        });
      }, readText);
      const entry: RawGoalEntry = {
        path: filePath,
        name: goalName(taskNoteName(filePath), prefix),
        fields: readGoalFields(fm),
      };
      rawEntries.push(entry);
      rawByPath.set(filePath, entry);
    }

    const resolvedParentOf = new Map<string, string | null>();
    for (const entry of rawEntries) {
      const parentLink = entry.fields.parentLink;
      if (!parentLink) {
        resolvedParentOf.set(entry.path, null);
        continue;
      }

      const target = resolveLink(parentLink, entry.path, vaultFiles);
      if (!target) {
        resolvedParentOf.set(entry.path, null);
        warnings.push({
          code: 'parent-not-found',
          path: entry.path,
          message: `parent_goal "${parentLink}" was not found; treated as a top-level goal`,
        });
      } else if (target === entry.path) {
        resolvedParentOf.set(entry.path, null);
        warnings.push({
          code: 'parent-self',
          path: entry.path,
          message: `parent_goal "${parentLink}" points to itself; treated as a top-level goal`,
        });
      } else if (!isGoalPath(target, goalsFolder) || !rawByPath.has(target)) {
        resolvedParentOf.set(entry.path, null);
        warnings.push({
          code: 'parent-outside-goals-folder',
          path: entry.path,
          message: `parent_goal "${parentLink}" resolves to "${target}" outside "${goalsFolder}"; treated as a top-level goal`,
        });
      } else {
        resolvedParentOf.set(entry.path, target);
      }
    }

    // Detect cycles: every goal whose ancestor chain reaches itself is placed at root (matches plugin GoalTreeModel).
    const cyclePaths = new Set<string>();
    for (const entry of rawEntries) {
      const parentPath = resolvedParentOf.get(entry.path) ?? null;
      if (!parentPath) continue;
      if (reachesNode(entry.path, parentPath, resolvedParentOf)) {
        cyclePaths.add(entry.path);
        warnings.push({
          code: 'parent-cycle',
          path: entry.path,
          message: `parent_goal "${entry.fields.parentLink}" forms a cycle; treated as a top-level goal`,
        });
      }
    }

    const goals: GoalNote[] = rawEntries.map(entry => {
      const parentPath = cyclePaths.has(entry.path) ? null : (resolvedParentOf.get(entry.path) ?? null);
      const parentEntry = parentPath ? rawByPath.get(parentPath) ?? null : null;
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
    return { goalFeature: 'on', goalsFolder, goals, warnings, vaultFiles, linkedParents: resolvedParentOf };
  }

  /**
   * Lists every goal note with its linked project count and effective task count,
   * sorted by the plugin's `compareGoals`.
   */
  async listGoals(): Promise<GoalListResult> {
    const loaded = await this.loadGoalNotes();
    if (loaded.goalFeature === 'off' || !loaded.goalsFolder || loaded.goals.length === 0) {
      return {
        goalFeature: loaded.goalFeature,
        goalsFolder: loaded.goalsFolder,
        goals: [],
        warnings: loaded.warnings,
      };
    }

    const { goalsFolder, goals, warnings, vaultFiles } = loaded;
    const links = await this.readLinks(goalsFolder, vaultFiles);
    const projectCounts = new Map<string, number>();
    for (const project of links.projects) {
      projectCounts.set(project.goalPath, (projectCounts.get(project.goalPath) ?? 0) + 1);
    }
    const taskCounts = new Map<string, number>();
    for (const task of links.tasks) {
      taskCounts.set(task.goalPath, (taskCounts.get(task.goalPath) ?? 0) + 1);
    }

    const items: GoalListItem[] = goals.map(goal => ({
      ...goal,
      projectCount: projectCounts.get(goal.path) ?? 0,
      taskCount: taskCounts.get(goal.path) ?? 0,
    }));

    return { goalFeature: 'on', goalsFolder, goals: items, warnings };
  }

  /**
   * Builds the goal tree from `listGoals()`, nesting children under their parent
   * and sorting siblings at every level by `compareGoals`.
   */
  async buildGoalTree(): Promise<GoalTreeResult> {
    const listed = await this.listGoals();
    if (listed.goalFeature === 'off' || listed.goals.length === 0) {
      return {
        goalFeature: listed.goalFeature,
        goalsFolder: listed.goalsFolder,
        goals: [],
        warnings: listed.warnings,
      };
    }

    const nodes = new Map<string, GoalTreeItem>();
    for (const item of listed.goals) {
      nodes.set(item.path, { ...item, children: [] });
    }

    const roots: GoalTreeItem[] = [];
    for (const node of nodes.values()) {
      const parent = node.parent ? nodes.get(node.parent.path) : undefined;
      if (parent) {
        parent.children.push(node);
      } else {
        roots.push(node);
      }
    }

    const sortRec = (list: GoalTreeItem[]): void => {
      list.sort(compareGoals);
      for (const item of list) sortRec(item.children);
    };
    sortRec(roots);

    return {
      goalFeature: listed.goalFeature,
      goalsFolder: listed.goalsFolder,
      goals: roots,
      warnings: listed.warnings,
    };
  }

  /**
   * The one goal `query` names: its vault path or note name (with or without
   * `.md`), or its display name (without `goalTitlePrefix`). Throws
   * GoalLookupError when goals are off, when nothing matches, or when two or
   * more goals match (listing them as `candidates`).
   */
  async find(query: string, preloaded?: GoalNotesResult): Promise<GoalNote> {
    return findGoal(preloaded ?? await this.loadGoalNotes(), query);
  }

  /**
   * One goal (see `find`) with its note's text, purpose and success line, its
   * ancestors (top-level first), child goals, linked projects, and the tasks
   * whose effective goal it is.
   */
  async showGoal(query: string): Promise<GoalShowResult> {
    const loaded = await this.loadGoalNotes();
    const goal = await this.find(query, loaded);
    return buildGoalShow({
      goal,
      goals: loaded.goals,
      warnings: loaded.warnings,
      links: await this.readLinks(goalsFolderOf(loaded), loaded.vaultFiles),
      raw: await this.vault.readFile(goal.path),
    });
  }

  /**
   * Resolves a task's effective goal (own `goal` if it resolves to a goal note in
   * `goalsFolder`, otherwise inherited from its project's `goal`).
   */
  async resolveTaskGoal(
    taskPath: string,
    frontmatter: Record<string, unknown> | null | undefined,
    preloaded?: GoalNotesResult,
  ): Promise<ResolvedTaskGoal | null> {
    const loaded = preloaded ?? await this.loadGoalNotes();
    if (loaded.goalFeature === 'off' || !loaded.goalsFolder || loaded.goals.length === 0) {
      return null;
    }

    const resolved = await resolveEffectiveGoalPath(
      taskPath,
      frontmatter,
      loaded.goalsFolder,
      loaded.vaultFiles,
      projectPath => this.readFrontmatter(projectPath),
    );
    if (!resolved) return null;

    const goal = loaded.goals.find(g => g.path === resolved.goalPath);
    if (!goal) return null;
    return {
      goal,
      source: resolved.source,
      projectPath: resolved.projectPath,
    };
  }

  private async readLinks(goalsFolder: string, vaultFiles: readonly string[]): Promise<GoalLinks> {
    const prefix = this.settingsService.getSettings().projectTitlePrefix;
    return readGoalLinks({
      goalsFolder,
      vaultFiles,
      projectFiles: inVaultSpelling(await this.vault.listMarkdownFiles(this.pathService.getProjectFolderPath()), vaultFiles),
      taskFiles: await this.vault.listMarkdownFiles(this.pathService.getTaskFolderPath()),
      projectTitlePrefix: typeof prefix === 'string' ? prefix : DEFAULT_PROJECT_TITLE_PREFIX,
      readFrontmatter: filePath => this.readFrontmatter(filePath),
    });
  }

  private async readFrontmatter(
    filePath: string,
    onError?: (err: unknown) => void,
    readText: ReadText = path => this.vault.readFile(path),
  ): Promise<Record<string, unknown> | null> {
    try {
      const raw = await readText(filePath);
      return this.frontmatterService.noteFromText(raw).frontmatter;
    } catch (err) {
      onError?.(err);
      return null;
    }
  }
}
