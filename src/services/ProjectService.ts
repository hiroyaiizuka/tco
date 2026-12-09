import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import type { FrontmatterService } from './FrontmatterService.js';
import type { SettingsService } from './SettingsService.js';
import {
  type GoalNotesResult,
  type GoalRef,
  type GoalService,
  type GoalWarning,
  type GoalWarningCode,
} from './GoalService.js';
import {
  DEFAULT_PROJECT_TITLE_PREFIX,
  GOAL_LINK_KEY,
  GOAL_TREE_ORDER_KEY,
  compareOrder,
  inVaultSpelling,
  isProjectInstructionsFrontmatter,
  readLinkedGoalPath,
  readOrder,
  resolveTaskProjectPath,
} from './goalConfig.js';
import { ancestorsOf } from './goalShow.js';
import { findProject } from './projectLookup.js';
import {
  countNoteNames,
  instructionsText,
  projectLinkValue,
  readProjectInstructionsLink,
  readProjectStatus,
} from './projectConfig.js';
import { readWikilinkPath, resolveLink } from '../utils/wikilink.js';
import { displayTitle, taskNoteName } from '../utils/taskTitle.js';
import { text } from '../utils/logKeys.js';
import { projectName } from '../utils/projectName.js';

/** The note an AI run of the project's tasks gets as instructions, and that text. */
export interface ProjectInstructions {
  path: string;
  body: string;
}

export interface ProjectSummary {
  path: string;
  name: string;
  /** `status` as written; `todo` when unset. */
  status: string;
  goal: GoalRef | null;
  /** Whether the project has instructions a run would get (`instructions` is not null). */
  hasInstructions: boolean;
  taskCount: number;
  /** What a task's `project` holds to link to this project, e.g. `[[Project - Launch]]`. */
  linkValue: string;
}

export interface ProjectTask {
  taskId: string | null;
  path: string;
  name: string;
}

export type ProjectWarningCode =
  | 'projects-folder-missing' |
  'invalid-frontmatter' |
  'goal-not-found' |
  'instructions-not-found';

export interface ProjectWarning {
  code: ProjectWarningCode;
  path: string;
  message: string;
}

export interface ProjectListResult {
  projectsFolder: string;
  projects: ProjectSummary[];
  warnings: Array<ProjectWarning | GoalWarning>;
}

export interface ProjectDetail {
  project: ProjectSummary & { frontmatter: Record<string, unknown> };
  body: string;
  goal: GoalRef | null;
  /** The goals above `goal`, top-level goal first. */
  ancestors: GoalRef[];
  tasks: ProjectTask[];
  instructions: ProjectInstructions | null;
  warnings: Array<ProjectWarning | GoalWarning>;
}

/** One project note as read, before its tasks are counted. */
interface LoadedProject extends Omit<ProjectSummary, 'hasInstructions' | 'taskCount'> {
  instructions: ProjectInstructions | null;
  frontmatter: Record<string, unknown>;
  body: string;
  warnings: ProjectWarning[];
}

/** What resolving a project's links needs, read once per command. */
interface VaultIndex {
  goals: GoalNotesResult;
  vaultFiles: readonly string[];
  noteNames: ReadonlyMap<string, number>;
}

interface ProjectSet extends VaultIndex {
  projectsFolder: string;
  projects: LoadedProject[];
  /** Why the projects folder or every goal is missing, whichever project is asked for. */
  setupWarnings: Array<ProjectWarning | GoalWarning>;
}

interface LinkedTask extends ProjectTask {
  order: number | null;
}

const GOAL_SETUP_WARNINGS: ReadonlySet<GoalWarningCode> = new Set(['goals-folder-unset', 'goals-folder-missing']);

function byName(left: { name: string; path: string }, right: { name: string; path: string }): number {
  return left.name.localeCompare(right.name, 'ja') || left.path.localeCompare(right.path, 'en');
}

/**
 * ProjectService - Reads project notes in the projects folder: their status,
 * goal (and the goals above it), AI instructions, and linked tasks.
 * Read-only: never writes to the vault or ~/.tcorc.
 */
export class ProjectService {
  constructor(
    private readonly vault: VaultService,
    private readonly pathService: PathService,
    private readonly frontmatterService: FrontmatterService,
    private readonly settingsService: SettingsService,
    private readonly goalService: GoalService,
  ) {}

  /** Every project note (sub folders too, instructions notes left out), by name; `status` keeps only that status. */
  async listProjects(filter: { status?: string } = {}): Promise<ProjectListResult> {
    const set = await this.loadProjects();
    const tasks = await this.tasksByProject(set);
    const shown = set.projects.filter(project => filter.status === undefined || project.status === filter.status);
    return {
      projectsFolder: set.projectsFolder,
      projects: shown.map(project => summarize(project, tasks)),
      warnings: [...set.setupWarnings, ...shown.flatMap(project => project.warnings)],
    };
  }

  /**
   * One project named by its vault path, note name, or display name. Throws
   * ProjectLookupError when none matches or several do.
   */
  async showProject(query: string): Promise<ProjectDetail> {
    const set = await this.loadProjects();
    const project = findProject(set.projects, query);
    const tasks = await this.tasksByProject(set);
    const goalNote = set.goals.goals.find(goal => goal.path === project.goal?.path);
    const ancestors = goalNote ? ancestorsOf(goalNote, set.goals.goals) : [];
    const goalChain = new Set([project.goal?.path, ...ancestors.map(goal => goal.path)]);
    return {
      project: { ...summarize(project, tasks), frontmatter: project.frontmatter },
      body: project.body,
      goal: project.goal,
      ancestors,
      tasks: (tasks.get(project.path) ?? []).map(({ taskId, path, name }) => ({ taskId, path, name })),
      instructions: project.instructions,
      warnings: [...set.setupWarnings, ...project.warnings, ...set.goals.warnings.filter(warning => goalChain.has(warning.path))],
    };
  }

  private async loadProjects(): Promise<ProjectSet> {
    const projectsFolder = this.pathService.getProjectFolderPath();
    const goals = await this.goalService.loadGoalNotes();
    const setupWarnings: Array<ProjectWarning | GoalWarning> = [
      ...(this.vault.getFolderState(projectsFolder).exists
        ? []
        : [{ code: 'projects-folder-missing' as const, path: projectsFolder, message: `Projects folder "${projectsFolder}" does not exist` }]),
      ...goals.warnings.filter(warning => GOAL_SETUP_WARNINGS.has(warning.code)),
    ];
    // loadGoalNotes lists the vault only while goals are on and their folder exists.
    const vaultFiles = goals.vaultFiles.length > 0 ? goals.vaultFiles : (await this.vault.listMarkdownFiles('')).sort();
    const index: VaultIndex = { goals, vaultFiles, noteNames: countNoteNames(vaultFiles) };

    const projects: LoadedProject[] = [];
    for (const path of inVaultSpelling(await this.vault.listMarkdownFiles(projectsFolder), vaultFiles)) {
      const project = await this.loadProject(path, index);
      if (project) projects.push(project);
    }
    projects.sort(byName);
    return { ...index, projectsFolder, projects, setupWarnings };
  }

  /** Null for an instructions note, which no project list shows. */
  private async loadProject(path: string, { goals, vaultFiles, noteNames }: VaultIndex): Promise<LoadedProject | null> {
    const warnings: ProjectWarning[] = [];
    let frontmatter: Record<string, unknown> = {};
    let body = '';
    try {
      ({ frontmatter, body } = this.frontmatterService.noteFromText(await this.vault.readFile(path)));
    } catch (err) {
      warnings.push({ code: 'invalid-frontmatter', path, message: `Failed to read the note: ${errorText(err)}` });
    }
    if (isProjectInstructionsFrontmatter(frontmatter)) return null;

    const prefix = this.settingsService.getSettings().projectTitlePrefix ?? DEFAULT_PROJECT_TITLE_PREFIX;
    return {
      path,
      name: projectName(taskNoteName(path).normalize('NFC'), frontmatter, prefix),
      status: readProjectStatus(frontmatter),
      goal: this.linkedGoal(path, frontmatter, goals, vaultFiles, warnings),
      instructions: await this.readInstructions(path, frontmatter, vaultFiles, warnings),
      linkValue: projectLinkValue(path, noteNames),
      frontmatter,
      body,
      warnings,
    };
  }

  /** The goal `goal` points at while goals are on; a link that misses the goals folder is a warning. */
  private linkedGoal(
    path: string,
    frontmatter: Record<string, unknown>,
    goals: GoalNotesResult,
    vaultFiles: readonly string[],
    warnings: ProjectWarning[],
  ): GoalRef | null {
    if (goals.goalFeature === 'off' || !goals.goalsFolder) return null;
    const goalPath = readLinkedGoalPath(path, frontmatter, goals.goalsFolder, vaultFiles);
    const goal = goals.goals.find(note => note.path === goalPath);
    if (goal) return { path: goal.path, name: goal.name };
    const link = readWikilinkPath(frontmatter[GOAL_LINK_KEY]);
    if (link) {
      warnings.push({ code: 'goal-not-found', path, message: `goal "${link}" is not a note in ${goals.goalsFolder}; the project has no goal` });
    }
    return null;
  }

  /** The note `ai_instructions` links to, when it has text (ProjectInstructionsStore.hasInstructions / read). */
  private async readInstructions(
    path: string,
    frontmatter: Record<string, unknown>,
    vaultFiles: readonly string[],
    warnings: ProjectWarning[],
  ): Promise<ProjectInstructions | null> {
    const link = readProjectInstructionsLink(frontmatter);
    if (!link) return null;
    const target = resolveLink(link, path, vaultFiles);
    if (!target) {
      warnings.push({ code: 'instructions-not-found', path, message: `ai_instructions "${link}" was not found; the project has no AI instructions` });
      return null;
    }
    try {
      const body = instructionsText(await this.vault.readFile(target));
      return body ? { path: target, body } : null;
    } catch (err) {
      warnings.push({ code: 'instructions-not-found', path, message: `ai_instructions "${target}" could not be read: ${errorText(err)}` });
      return null;
    }
  }

  /**
   * The tasks in the task folder linked to each project (`project_path`, else
   * the `project` link; ProjectInstructionsProvider.resolveTaskProjectFile),
   * in `goal_order`, then by name.
   */
  private async tasksByProject(set: ProjectSet): Promise<Map<string, LinkedTask[]>> {
    const byProject = new Map<string, LinkedTask[]>(set.projects.map(project => [project.path, []]));
    for (const path of await this.vault.listMarkdownFiles(this.pathService.getTaskFolderPath())) {
      let frontmatter: Record<string, unknown>;
      try {
        frontmatter = this.frontmatterService.noteFromText(await this.vault.readFile(path)).frontmatter;
      } catch {
        continue;
      }
      const list = byProject.get(resolveTaskProjectPath(path, frontmatter, set.vaultFiles) ?? '');
      list?.push({
        taskId: text(frontmatter.taskId) ?? text(frontmatter.taskchuteId) ?? null,
        path,
        name: displayTitle({ frontmatter, name: taskNoteName(path) }),
        order: readOrder(frontmatter[GOAL_TREE_ORDER_KEY]),
      });
    }
    for (const list of byProject.values()) {
      list.sort((left, right) => compareOrder(left.order, right.order) || byName(left, right));
    }
    return byProject;
  }
}

function summarize(project: LoadedProject, tasks: ReadonlyMap<string, readonly LinkedTask[]>): ProjectSummary {
  return {
    path: project.path,
    name: project.name,
    status: project.status,
    goal: project.goal,
    hasInstructions: project.instructions !== null,
    taskCount: tasks.get(project.path)?.length ?? 0,
    linkValue: project.linkValue,
  };
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
