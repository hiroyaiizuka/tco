import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import type { FrontmatterService } from './FrontmatterService.js';
import type { SettingsService } from './SettingsService.js';
import {
  GOAL_SETUP_WARNINGS,
  type GoalNotesResult,
  type GoalRef,
  type GoalService,
  type GoalWarning,
  type ReadText,
} from './GoalService.js';
import {
  DEFAULT_PROJECT_TITLE_PREFIX,
  GOAL_LINK_KEY,
  inVaultSpelling,
  isProjectInstructionsFrontmatter,
  readLinkedGoalPath,
  resolveTaskProjectPath,
} from './goalConfig.js';
import { ancestorsOf } from './goalShow.js';
import { findProject } from './projectLookup.js';
import { linkProjectTasks, type ProjectTask } from './projectTasks.js';
import {
  instructionsText,
  projectLinkValue,
  readProjectInstructionsLink,
  readProjectStatus,
} from './projectConfig.js';
import { roomBeside } from './roomFolder.js';
import { countNoteNames, readWikilinkPath, resolveLink } from '../utils/wikilink.js';
import { taskNoteName } from '../utils/taskTitle.js';
import { projectName } from '../utils/projectName.js';

/** The note an AI run of the project's tasks gets as instructions, and that text. */
export interface ProjectInstructions {
  path: string;
  body: string;
}

/** The project's memory, `MEMORY.md` beside its `AGENTS.md`, and that text ('' when it has none). */
export interface ProjectMemory {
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

export type ProjectWarningCode =
  | 'projects-folder-missing' |
  'invalid-frontmatter' |
  'goal-not-found' |
  'instructions-not-found' |
  'memory-unreadable';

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

export type { ProjectTask };

export interface ProjectDetail {
  project: ProjectSummary & { frontmatter: Record<string, unknown> };
  body: string;
  goal: GoalRef | null;
  /** The goals above `goal`, top-level goal first. */
  ancestors: GoalRef[];
  tasks: ProjectTask[];
  instructions: ProjectInstructions | null;
  memory: ProjectMemory | null;
  warnings: Array<ProjectWarning | GoalWarning>;
}

/** One project note as read, before its tasks are counted. */
export interface LoadedProject extends Omit<ProjectSummary, 'hasInstructions' | 'taskCount'> {
  instructions: ProjectInstructions | null;
  /** The file `ai_instructions` leads to, with text or without; null when it leads nowhere. */
  instructionsPath: string | null;
  frontmatter: Record<string, unknown>;
  body: string;
  warnings: ProjectWarning[];
}

/** What resolving a project's links needs, read once per command. */
interface VaultIndex {
  goals: GoalNotesResult;
  vaultFiles: readonly string[];
  noteNames: ReadonlyMap<string, number>;
  readText: ReadText;
}

interface ProjectSet extends VaultIndex {
  projectsFolder: string;
  projects: LoadedProject[];
  /** Why the projects folder or every goal is missing, whichever project is asked for. */
  setupWarnings: Array<ProjectWarning | GoalWarning>;
}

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
    const tasks = await this.linkTasks(set);
    const shown = set.projects.filter(project => filter.status === undefined || project.status === filter.status);
    return {
      projectsFolder: set.projectsFolder,
      projects: shown.map(project => summarize(project, tasks)),
      warnings: [...set.setupWarnings, ...shown.flatMap(project => project.warnings)],
    };
  }

  /**
   * One project named by its vault path, note name, or display name, without
   * scanning task notes. Throws ProjectLookupError when none matches or several do.
   * `readText` reads the goal, project and instructions notes, for a command that keeps the version read.
   */
  async findProject(query: string, readText?: ReadText): Promise<{
    project: LoadedProject;
    vaultFiles: readonly string[];
    projectPaths: ReadonlySet<string>;
  }> {
    const set = await this.loadProjects(readText);
    const missingFolder = set.setupWarnings.find(warning => warning.code === 'projects-folder-missing');
    return {
      project: findProject(set.projects, query, missingFolder?.message),
      vaultFiles: set.vaultFiles,
      projectPaths: new Set(set.projects.map(project => project.path)),
    };
  }

  /**
   * One project named by its vault path, note name, or display name. Throws
   * ProjectLookupError when none matches or several do.
   */
  async showProject(query: string): Promise<ProjectDetail> {
    const set = await this.loadProjects();
    const missingFolder = set.setupWarnings.find(warning => warning.code === 'projects-folder-missing');
    const project = findProject(set.projects, query, missingFolder?.message);
    const tasks = await this.linkTasks(set);
    const goalNote = set.goals.goals.find(goal => goal.path === project.goal?.path);
    const ancestors = goalNote ? ancestorsOf(goalNote, set.goals.goals) : [];
    const goalChain = new Set([project.goal?.path, ...ancestors.map(goal => goal.path)]);
    const memory = await this.readMemory(project);
    return {
      project: { ...summarize(project, tasks), frontmatter: project.frontmatter },
      body: project.body,
      goal: project.goal,
      ancestors,
      tasks: tasks.get(project.path) ?? [],
      instructions: project.instructions,
      memory: memory.memory,
      warnings: [
        ...set.setupWarnings,
        ...project.warnings,
        ...memory.warnings,
        ...set.goals.warnings.filter(warning => goalChain.has(warning.path)),
      ],
    };
  }

  /**
   * The project's memory: the `MEMORY.md` beside the `AGENTS.md` its `ai_instructions` leads to (roomBeside, as the
   * plugin's besideNote finds it), read as instructions are. An empty one is still the memory, with body ''. Null
   * when `ai_instructions` leads to another note or nowhere, when there is no `MEMORY.md`, and when it leads out of
   * the vault (a symlink); null with a memory-unreadable warning when it or its folder cannot be read. Reads only.
   */
  async readMemory(project: LoadedProject): Promise<{ memory: ProjectMemory | null; warnings: ProjectWarning[] }> {
    if (project.instructionsPath === null) return { memory: null, warnings: [] };
    try {
      const { memory: path } = await roomBeside(this.vault, project.instructionsPath);
      return { memory: path === null ? null : { path, body: instructionsText(await this.vault.readFile(path)) }, warnings: [] };
    } catch (err) {
      return {
        memory: null,
        warnings: [{
          code: 'memory-unreadable',
          path: project.path,
          message: `The memory beside "${project.instructionsPath}" could not be read: ${errorText(err)}`,
        }],
      };
    }
  }

  /**
   * The project note a task belongs to, `project_path` else `project`, as the
   * plugin's resolveTaskProjectFile finds it, wherever the note is. Null when
   * the task has none, the note is gone, or it is an instructions note.
   */
  async projectOfTask(taskPath: string, frontmatter: Record<string, unknown>, goals: GoalNotesResult): Promise<LoadedProject | null> {
    const index = await this.vaultIndex(goals);
    const path = resolveTaskProjectPath(taskPath, frontmatter, index.vaultFiles);
    return path ? this.loadProject(path, index) : null;
  }

  /**
   * Cached version of `projectOfTask` for commands that resolve many tasks at once:
   * scans the vault once and loads each distinct project note at most once.
   */
  async loadTaskProjectResolver(
    goals: GoalNotesResult,
  ): Promise<(taskPath: string, frontmatter: Record<string, unknown>) => Promise<LoadedProject | null>> {
    const index = await this.vaultIndex(goals);
    const cache = new Map<string, Promise<LoadedProject | null>>();
    return (taskPath, frontmatter) => {
      const path = resolveTaskProjectPath(taskPath, frontmatter, index.vaultFiles);
      if (!path) return Promise.resolve(null);
      let loaded = cache.get(path);
      if (!loaded) {
        loaded = this.loadProject(path, index);
        cache.set(path, loaded);
      }
      return loaded;
    };
  }

  private async vaultIndex(goals: GoalNotesResult, readText: ReadText = path => this.vault.readFile(path)): Promise<VaultIndex> {
    // loadGoalNotes lists the vault only while goals are on and their folder exists.
    const vaultFiles = goals.vaultFiles.length > 0 ? goals.vaultFiles : (await this.vault.listMarkdownFiles('')).sort();
    return { goals, vaultFiles, noteNames: countNoteNames(vaultFiles), readText };
  }

  private async loadProjects(readText?: ReadText): Promise<ProjectSet> {
    const projectsFolder = this.pathService.getProjectFolderPath();
    const goals = await this.goalService.loadGoalNotes(readText);
    const setupWarnings: Array<ProjectWarning | GoalWarning> = [
      ...(this.vault.getFolderState(projectsFolder).exists
        ? []
        : [{ code: 'projects-folder-missing' as const, path: projectsFolder, message: `Projects folder "${projectsFolder}" does not exist` }]),
      ...goals.warnings.filter(warning => GOAL_SETUP_WARNINGS.has(warning.code)),
    ];
    const index = await this.vaultIndex(goals, readText);

    const projects: LoadedProject[] = [];
    for (const path of inVaultSpelling(await this.vault.listMarkdownFiles(projectsFolder), index.vaultFiles)) {
      const project = await this.loadProject(path, index);
      if (project) projects.push(project);
    }
    projects.sort(byName);
    return { ...index, projectsFolder, projects, setupWarnings };
  }

  /** Null for an instructions note, which no project list shows. */
  private async loadProject(path: string, { goals, vaultFiles, noteNames, readText }: VaultIndex): Promise<LoadedProject | null> {
    const warnings: ProjectWarning[] = [];
    let frontmatter: Record<string, unknown> = {};
    let body = '';
    try {
      ({ frontmatter, body } = this.frontmatterService.noteFromText(await readText(path)));
    } catch (err) {
      warnings.push({ code: 'invalid-frontmatter', path, message: `Failed to read the note: ${errorText(err)}` });
    }
    if (isProjectInstructionsFrontmatter(frontmatter)) return null;

    const prefix = this.settingsService.getSettings().projectTitlePrefix ?? DEFAULT_PROJECT_TITLE_PREFIX;
    const goal = this.linkedGoal(path, frontmatter, goals, vaultFiles, warnings);
    const instructionsPath = this.instructionsPath(path, frontmatter, vaultFiles, warnings);
    return {
      path,
      name: projectName(taskNoteName(path), frontmatter, prefix),
      status: readProjectStatus(frontmatter),
      goal,
      instructions: instructionsPath === null ? null : await this.readInstructions(path, instructionsPath, warnings, readText),
      instructionsPath,
      linkValue: projectLinkValue(path, noteNames),
      frontmatter,
      body,
      warnings,
    };
  }

  /**
   * The goal `goal` points at while goals are on; a link that misses the goals
   * folder is a warning, unless a setup warning already says why no goal is found.
   */
  private linkedGoal(
    path: string,
    frontmatter: Record<string, unknown>,
    goals: GoalNotesResult,
    vaultFiles: readonly string[],
    warnings: ProjectWarning[],
  ): GoalRef | null {
    if (goals.goalFeature === 'off' || !goals.goalsFolder) return null;
    if (goals.warnings.some(warning => GOAL_SETUP_WARNINGS.has(warning.code))) return null;
    const goalPath = readLinkedGoalPath(path, frontmatter, goals.goalsFolder, vaultFiles);
    const goal = goals.goals.find(note => note.path === goalPath);
    if (goal) return { path: goal.path, name: goal.name };
    const link = readWikilinkPath(frontmatter[GOAL_LINK_KEY]);
    if (link) {
      warnings.push({ code: 'goal-not-found', path, message: `goal "${link}" is not a note in ${goals.goalsFolder}; the project has no goal` });
    }
    return null;
  }

  /** The note `ai_instructions` links to; null with a warning when the link leads nowhere. */
  private instructionsPath(
    path: string,
    frontmatter: Record<string, unknown>,
    vaultFiles: readonly string[],
    warnings: ProjectWarning[],
  ): string | null {
    const link = readProjectInstructionsLink(frontmatter);
    if (!link) return null;
    const target = resolveLink(link, path, vaultFiles);
    if (!target) {
      warnings.push({ code: 'instructions-not-found', path, message: `ai_instructions "${link}" was not found; the project has no AI instructions` });
    }
    return target;
  }

  /** The note `ai_instructions` links to, when it has text (ProjectInstructionsStore.hasInstructions / read). */
  private async readInstructions(
    path: string,
    target: string,
    warnings: ProjectWarning[],
    readText: ReadText,
  ): Promise<ProjectInstructions | null> {
    try {
      const body = instructionsText(await readText(target));
      return body ? { path: target, body } : null;
    } catch (err) {
      warnings.push({ code: 'instructions-not-found', path, message: `ai_instructions "${target}" could not be read: ${errorText(err)}` });
      return null;
    }
  }

  private async linkTasks(set: ProjectSet): Promise<Map<string, ProjectTask[]>> {
    return linkProjectTasks(
      set.projects.map(project => project.path),
      await this.vault.listMarkdownFiles(this.pathService.getTaskFolderPath()),
      set.vaultFiles,
      async path => {
        try {
          return this.frontmatterService.noteFromText(await this.vault.readFile(path)).frontmatter;
        } catch {
          return null;
        }
      },
    );
  }
}

function summarize(project: LoadedProject, tasks: ReadonlyMap<string, readonly ProjectTask[]>): ProjectSummary {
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
