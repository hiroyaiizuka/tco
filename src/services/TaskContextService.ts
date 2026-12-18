import type { VaultService } from './VaultService.js';
import type { SettingsService } from './SettingsService.js';
import type { TaskMutationService } from './TaskMutationService.js';
import { GOAL_SETUP_WARNINGS, type GoalNote, type GoalNotesResult, type GoalService, type GoalWarning } from './GoalService.js';
import type { LoadedProject, ProjectInstructions, ProjectService, ProjectWarning } from './ProjectService.js';
import { readProjectMemory, type ProjectMemory } from './projectMemory.js';
import { DEFAULT_PROJECT_TITLE_PREFIX, goalNameAsListed, type EffectiveGoalSource } from './goalConfig.js';
import { collectGoalChain, goalSections } from './goalSections.js';
import { composeContextPrompt } from './aiContextPrompt.js';
import { displayTitle, taskNoteName } from '../utils/taskTitle.js';
import { frontmatterDate } from '../utils/date.js';
import { isAiTask } from '../utils/aiTask.js';
import { readRecipe } from '../utils/aiTaskRead.js';
import { instructionsProjectName } from '../utils/projectName.js';
import { TcoError } from '../utils/tcoError.js';

export interface GoalPathEntry {
  name: string;
  /** The note's section as written, not shortened. */
  purpose: string;
  successLine: string;
  /** Vault path of the goal note. */
  notePath: string;
}

export interface TaskContext {
  task: { taskId: string; path: string; name: string; targetDate: string | null; isAiTask: boolean };
  project: { path: string; name: string; status: string } | null;
  /** The task's effective goal: its own `goal`, else its project's. */
  goal: { path: string; name: string; source: EffectiveGoalSource } | null;
  /** The effective goal and the goals above it, top-level goal first. */
  goalPath: GoalPathEntry[];
  instructions: ProjectInstructions | null;
  /** Left out unless contextOf is asked for it. */
  memory?: ProjectMemory | null;
  recipe: { path: string } | null;
  warnings: Array<ProjectWarning | GoalWarning>;
}

export interface TaskContextResult {
  context: TaskContext;
  /** What the plugin puts ahead of an AI task's own request when it runs it; '' when the task has neither part. */
  prompt: string;
}

/**
 * TaskContextService - What one task is for: its goal path, project, AI
 * instructions and recipe, read the way the plugin reads them when it starts
 * an AI task, and the project's memory, which that prompt does not carry yet
 * (projectMemory.ts). Read-only: never writes to the vault or ~/.tcorc.
 */
export class TaskContextService {
  constructor(
    private readonly vault: VaultService,
    private readonly settingsService: SettingsService,
    private readonly taskMutationService: TaskMutationService,
    private readonly goalService: GoalService,
    private readonly projectService: ProjectService,
  ) {}

  /** The context of the first note with `taskId`; throws when there is none. `withMemory` reads the project's memory too. */
  async contextOf(taskId: string, { withMemory = false }: { withMemory?: boolean } = {}): Promise<TaskContextResult> {
    const found = await this.taskMutationService.findTaskByTaskId(taskId);
    if (!found) throw new TcoError('not_found', `Task not found: ${taskId}`);
    const { filePath, frontmatter } = found;
    const goals = await this.goalService.loadGoalNotes();
    const resolved = await this.goalService.resolveTaskGoal(filePath, frontmatter, goals);
    const goalPath = resolved ? await this.readGoalPath(resolved.goal, goals) : [];
    const project = await this.projectService.projectOfTask(filePath, frontmatter, goals);
    const memory = withMemory ? await readProjectMemory(this.vault, project) : null;
    const recipe = isAiTask(frontmatter) ? readRecipe(frontmatter) : null;
    // The plugin asks for progress unless the run carries a recipe (RecipeContextProvider.getSnapshot).
    const askForProgress = !(this.settingsService.getSettings().recipeFeatureEnabled === true && readRecipe(frontmatter) !== null);
    const onPath = new Set(goalPath.map(entry => entry.notePath));

    const context: TaskContext = {
      task: {
        taskId,
        path: filePath,
        name: displayTitle({ frontmatter, name: taskNoteName(filePath) }),
        targetDate: frontmatterDate(frontmatter.target_date) ?? null,
        isAiTask: isAiTask(frontmatter),
      },
      project: project && { path: project.path, name: project.name, status: project.status },
      goal: resolved && { path: resolved.goal.path, name: resolved.goal.name, source: resolved.source },
      goalPath,
      instructions: project?.instructions ?? null,
      ...(memory && { memory: memory.memory }),
      recipe: recipe === null ? null : { path: recipe },
      warnings: [
        ...goals.warnings.filter(warning => GOAL_SETUP_WARNINGS.has(warning.code) || onPath.has(warning.path)),
        ...(project?.warnings ?? []),
        ...memory?.warnings ?? [],
      ],
    };
    return { context, prompt: this.prompt(goalPath, askForProgress, project) };
  }

  /** `goal` and its parents as their links are written (a loop ends it), top-down. */
  private async readGoalPath(goal: GoalNote, goals: GoalNotesResult): Promise<GoalPathEntry[]> {
    const byPath = new Map(goals.goals.map(note => [note.path, note]));
    const parentOf = (note: GoalNote): GoalNote | null => {
      const parent = goals.linkedParents.get(note.path);
      return parent ? byPath.get(parent) ?? null : null;
    };
    const chain = collectGoalChain(goal, parentOf).reverse();
    return Promise.all(chain.map(async note => ({
      name: note.name,
      // loadGoalNotes has already warned (invalid-frontmatter) about a note it cannot read.
      ...goalSections(await this.vault.readFile(note.path).catch(() => '')),
      notePath: note.path,
    })));
  }

  /**
   * The plugin names a goal by its file name as listed (not made NFC) and a
   * note by its absolute path under the vault folder.
   */
  private prompt(goalPath: readonly GoalPathEntry[], askForProgress: boolean, project: LoadedProject | null): string {
    const prefix = this.settingsService.getSettings().projectTitlePrefix ?? DEFAULT_PROJECT_TITLE_PREFIX;
    const goalPrefix = this.goalService.getGoalTitlePrefix();
    return composeContextPrompt({
      goalPath: goalPath.map(entry => ({
        ...entry,
        name: goalNameAsListed(taskNoteName(entry.notePath), goalPrefix),
        notePath: this.vault.resolve(entry.notePath),
      })),
      askForProgress,
      projectInstructions: project?.instructions
        ? {
            projectName: instructionsProjectName(taskNoteName(project.path), prefix),
            text: project.instructions.body,
            notePath: this.vault.resolve(project.instructions.path),
          }
        : null,
    });
  }
}
