import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import type { FrontmatterService } from './FrontmatterService.js';
import { SETTINGS_PATH, type SettingsService } from './SettingsService.js';
import { resolveLink } from '../utils/wikilink.js';
import { taskNoteName } from '../utils/taskTitle.js';
import {
  DEFAULT_GOAL_TITLE_PREFIX,
  compareGoals,
  goalName,
  isGoalFeatureEnabled,
  isGoalPath,
  isProjectInstructionsFrontmatter,
  pickEffectiveGoal,
  reachesNode,
  readGoalFields,
  readLinkedGoalPath,
  resolveTaskProjectPath,
  type EffectiveGoalSource,
  type GoalFields,
  type GoalStatus,
} from './goalConfig.js';

export { readLinkedGoalPath, resolveTaskProjectPath };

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
  'parent-cycle';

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
  vaultFiles: string[];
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
   * by the plugin's `compareGoals`.
   */
  async loadGoalNotes(): Promise<GoalNotesResult> {
    const goalsFolder = this.getGoalsFolder();
    if (!this.isEnabled()) {
      return { goalFeature: 'off', goalsFolder, goals: [], warnings: [], vaultFiles: [] };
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
      };
    }

    const goalFiles = (await this.vault.listMarkdownFiles(goalsFolder)).sort();
    const vaultFiles = (await this.vault.listMarkdownFiles('')).sort();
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
      });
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
    return { goalFeature: 'on', goalsFolder, goals, warnings, vaultFiles };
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
    const projectCounts = new Map<string, number>(goals.map(g => [g.path, 0]));
    const taskCounts = new Map<string, number>(goals.map(g => [g.path, 0]));
    const projectFrontmatterCache = new Map<string, Record<string, unknown> | null>();

    const readProjectFrontmatter = async (projectPath: string): Promise<Record<string, unknown> | null> => {
      if (projectFrontmatterCache.has(projectPath)) {
        return projectFrontmatterCache.get(projectPath) ?? null;
      }
      const fm = await this.readFrontmatter(projectPath);
      projectFrontmatterCache.set(projectPath, fm);
      return fm;
    };

    // Count projects whose `goal` points to a goal in goalsFolder (excluding project-instructions notes).
    const projectFolder = this.pathService.getProjectFolderPath();
    for (const projectPath of await this.vault.listMarkdownFiles(projectFolder)) {
      const fm = await readProjectFrontmatter(projectPath);
      if (!fm || isProjectInstructionsFrontmatter(fm)) continue;
      const goalPath = readLinkedGoalPath(projectPath, fm, goalsFolder, vaultFiles);
      if (goalPath && projectCounts.has(goalPath)) {
        projectCounts.set(goalPath, (projectCounts.get(goalPath) ?? 0) + 1);
      }
    }

    // Count tasks by their effective goal (task's own `goal`, else its project's `goal`).
    const taskFolder = this.pathService.getTaskFolderPath();
    for (const taskPath of await this.vault.listMarkdownFiles(taskFolder)) {
      const fm = await this.readFrontmatter(taskPath);
      if (!fm) continue;
      const resolved = await this.resolveTaskGoalFromContext(taskPath, fm, goalsFolder, vaultFiles, readProjectFrontmatter);
      if (resolved && taskCounts.has(resolved.goalPath)) {
        taskCounts.set(resolved.goalPath, (taskCounts.get(resolved.goalPath) ?? 0) + 1);
      }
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
   * Resolves a task's effective goal (own `goal` if it resolves to a goal note in
   * `goalsFolder`, otherwise inherited from its project's `goal`). Reusable by
   * LEV-465 (`tco show`/`tco list`) and LEV-467 (`tco goal show`).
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

    const resolved = await this.resolveTaskGoalFromContext(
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

  private async resolveTaskGoalFromContext(
    taskPath: string,
    frontmatter: Record<string, unknown> | null | undefined,
    goalsFolder: string,
    vaultFiles: readonly string[],
    readProjectFrontmatter: (projectPath: string) => Promise<Record<string, unknown> | null>,
  ): Promise<{ goalPath: string; source: EffectiveGoalSource; projectPath: string | null } | null> {
    const own = readLinkedGoalPath(taskPath, frontmatter, goalsFolder, vaultFiles);
    const projectPath = resolveTaskProjectPath(taskPath, frontmatter, vaultFiles);
    const inherited = projectPath
      ? readLinkedGoalPath(projectPath, await readProjectFrontmatter(projectPath), goalsFolder, vaultFiles)
      : null;
    const effective = pickEffectiveGoal(own, inherited);
    return effective ? { goalPath: effective.goal, source: effective.source, projectPath } : null;
  }

  private async readFrontmatter(
    filePath: string,
    onError?: (err: unknown) => void,
  ): Promise<Record<string, unknown> | null> {
    try {
      const raw = await this.vault.readFile(filePath);
      return this.frontmatterService.noteFromText(raw).frontmatter;
    } catch (err) {
      onError?.(err);
      return null;
    }
  }
}
