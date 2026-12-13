/**
 * TalkService - Builds `tco goal talk` and `tco project talk` AI session prompts
 * (brainstorm / advance) from vault notes, matching TaskChute plugin v3.1.3
 * (goalSession.ts / GoalPath.ts / ProjectInstructionsStore.findNote) and
 * Obsidian YAML 1.2 frontmatter parsing. Read-only: never writes to the vault
 * or ~/.tcorc.
 */
import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import type { SettingsService } from './SettingsService.js';
import { GOAL_SETUP_WARNINGS, type GoalService, type GoalWarning } from './GoalService.js';
import type { ProjectWarning } from './ProjectService.js';
import {
  DEFAULT_PROJECT_TITLE_PREFIX,
  GOAL_FEATURE_OFF_MESSAGE,
  GOAL_LINK_KEY,
  inVaultSpelling,
  isProjectInstructionsFrontmatter,
  readLinkedGoalPath,
  resolveTaskProjectPath,
} from './goalConfig.js';
import { findGoal, GoalLookupError } from './goalLookup.js';
import { readProjectInstructionsLink } from './projectConfig.js';
import { findProject } from './projectLookup.js';
import {
  buildGoalTalkPrompt,
  buildProjectTalkPrompt,
  isTalkMode,
  TALK_MODES,
  type TalkMode,
} from './goalTalkPrompt.js';
import {
  buildObsidianGoalPath,
  listObsidianProjectTaskNames,
  loadObsidianGoals,
  readObsidianNote,
  type ObsidianGoalsResult,
} from './talkVault.js';
import { FORBIDDEN_WIKILINK_CHARS, listVaultAndTaskFiles } from './taskParent.js';
import { projectName } from '../utils/projectName.js';
import { taskNoteName } from '../utils/taskTitle.js';
import { TcoError } from '../utils/tcoError.js';
import { countNoteNames, readWikilinkPath, resolveLink, shortestLinktext } from '../utils/wikilink.js';

export type { TalkMode };
export { isTalkMode, TALK_MODES };

export interface TalkTarget {
  kind: 'goal' | 'project';
  path: string;
  name: string;
}

export interface TalkResult {
  prompt: string;
  target: TalkTarget;
  mode: TalkMode;
  warnings: Array<GoalWarning | ProjectWarning>;
}

interface ObsidianProjectEntry {
  path: string;
  name: string;
  frontmatter: Record<string, unknown>;
  error: string | null;
}

function validateTalkInput(kind: 'Goal' | 'Project', query: string, mode: string): TalkMode {
  if (!isTalkMode(mode)) {
    throw new TcoError('invalid_argument', `--mode must be one of ${TALK_MODES.join(', ')} (got "${mode}").`);
  }
  if (!query.trim()) {
    throw new TcoError('invalid_argument', `${kind} name must not be empty.`);
  }
  return mode;
}

export class TalkService {
  constructor(
    private readonly vault: VaultService,
    private readonly pathService: PathService,
    private readonly settingsService: SettingsService,
    private readonly goalService: GoalService,
  ) {}

  async goalTalk(query: string, modeInput: string = 'brainstorm'): Promise<TalkResult> {
    const mode = validateTalkInput('Goal', query, modeInput);
    if (!this.goalService.isEnabled()) {
      throw new GoalLookupError(GOAL_FEATURE_OFF_MESSAGE);
    }
    const goalsFolder = this.goalService.getGoalsFolder();
    const { vaultFiles } = await this.listVaultFiles(goalsFolder);
    const loaded = await loadObsidianGoals(this.vault, this.goalService, vaultFiles);
    const goal = findGoal(loaded, query);
    const activeGoalsFolder = loaded.goalsFolder!;
    const { goalPathBlock, warnings } = buildObsidianGoalPath(
      this.vault,
      goal,
      loaded,
      this.goalService.getGoalTitlePrefix(),
    );

    const noteNames = countNoteNames(vaultFiles);
    const shortest = shortestLinktext(goal.path, noteNames);
    const linkUnresolvable = FORBIDDEN_WIKILINK_CHARS.test(shortest) ||
      readLinkedGoalPath(goal.path, { [GOAL_LINK_KEY]: `[[${shortest}]]` }, activeGoalsFolder, vaultFiles) !== goal.path;

    const prompt = buildGoalTalkPrompt(
      {
        goalName: taskNoteName(goal.path),
        goalNotePath: this.vault.resolve(goal.path),
        goalVaultPath: goal.path,
        goalPath: goalPathBlock,
        linkUnresolvable,
      },
      mode,
    );
    return {
      prompt,
      target: { kind: 'goal', path: goal.path, name: goal.name },
      mode,
      warnings,
    };
  }

  async projectTalk(query: string, modeInput: string = 'brainstorm'): Promise<TalkResult> {
    const mode = validateTalkInput('Project', query, modeInput);
    const goalsEnabled = this.goalService.isEnabled();
    const goalsFolder = goalsEnabled ? this.goalService.getGoalsFolder() : null;
    const projectsFolder = this.pathService.getProjectFolderPath();
    const taskFolder = this.pathService.getTaskFolderPath();
    const { vaultFiles, taskFiles } = await this.listVaultFiles(goalsFolder);
    const loadedGoals = await loadObsidianGoals(this.vault, this.goalService, vaultFiles);

    const setupWarnings: Array<GoalWarning | ProjectWarning> = [
      ...(this.vault.getFolderState(projectsFolder).exists
        ? []
        : [{ code: 'projects-folder-missing' as const, path: projectsFolder, message: `Projects folder "${projectsFolder}" does not exist` }]),
      ...loadedGoals.warnings.filter(w => GOAL_SETUP_WARNINGS.has(w.code)),
    ];

    const projectPrefix = this.settingsService.getSettings().projectTitlePrefix ?? DEFAULT_PROJECT_TITLE_PREFIX;
    const projectFiles = inVaultSpelling(await this.vault.listMarkdownFiles(projectsFolder), vaultFiles);
    const projects: ObsidianProjectEntry[] = [];
    for (const path of projectFiles) {
      const note = await readObsidianNote(this.vault, path);
      if (isProjectInstructionsFrontmatter(note.frontmatter)) continue;
      projects.push({
        path,
        name: projectName(taskNoteName(path), note.frontmatter, projectPrefix),
        frontmatter: note.frontmatter,
        error: note.error,
      });
    }
    const missingFolder = setupWarnings.find(w => w.code === 'projects-folder-missing');
    const project = findProject(projects, query, missingFolder?.message);

    const warnings: Array<GoalWarning | ProjectWarning> = [...setupWarnings];
    if (project.error) {
      warnings.push({ code: 'invalid-frontmatter', path: project.path, message: `Failed to read the note: ${project.error}` });
    }

    const instructionsPath = this.resolveInstructionsPath(project.path, project.frontmatter, vaultFiles, warnings);
    const { goalName: goalBasename, goalPathBlock } = this.resolveProjectGoal(project, loadedGoals, vaultFiles, warnings);
    const existingTasks = await listObsidianProjectTaskNames(this.vault, project.path, taskFiles, vaultFiles);

    const noteNames = countNoteNames(vaultFiles);
    const shortest = shortestLinktext(project.path, noteNames);
    const linkValue = `[[${shortest}]]`;
    const sampleTaskPath = taskFolder ? `${taskFolder}/task.md` : 'task.md';
    const linkUnresolvable = FORBIDDEN_WIKILINK_CHARS.test(shortest) ||
      resolveTaskProjectPath(sampleTaskPath, { project: linkValue }, vaultFiles) !== project.path;

    const prompt = buildProjectTalkPrompt(
      {
        projectName: taskNoteName(project.path),
        projectNotePath: this.vault.resolve(project.path),
        projectVaultPath: project.path,
        projectLinkValue: linkValue,
        instructionsPath,
        goalName: goalBasename,
        existingTasks,
        goalPath: goalPathBlock,
        linkUnresolvable,
      },
      mode,
    );
    return {
      prompt,
      target: { kind: 'project', path: project.path, name: project.name },
      mode,
      warnings,
    };
  }

  private async listVaultFiles(goalsFolder: string | null): Promise<{ vaultFiles: readonly string[]; taskFiles: string[] }> {
    const taskFolder = this.pathService.getTaskFolderPath();
    const projectsFolder = this.pathService.getProjectFolderPath();
    const aiProjectsFolder = this.pathService.getAiProjectsPath();
    const existingGoalsFolder = goalsFolder && this.vault.getFolderState(goalsFolder).exists ? goalsFolder : null;
    return listVaultAndTaskFiles(this.vault, taskFolder, [existingGoalsFolder, projectsFolder, aiProjectsFolder]);
  }

  /** Matches plugin `ProjectInstructionsStore.findNote`: returns the absolute path even when AGENTS.md is empty. */
  private resolveInstructionsPath(
    projectPath: string,
    frontmatter: Record<string, unknown>,
    vaultFiles: readonly string[],
    warnings: Array<GoalWarning | ProjectWarning>,
  ): string | null {
    const link = readProjectInstructionsLink(frontmatter);
    if (!link) return null;
    const target = resolveLink(link, projectPath, vaultFiles);
    if (!target) {
      warnings.push({
        code: 'instructions-not-found',
        path: projectPath,
        message: `ai_instructions "${link}" was not found; the project has no AI instructions`,
      });
      return null;
    }
    return this.vault.resolve(target);
  }

  private resolveProjectGoal(
    project: ObsidianProjectEntry,
    loadedGoals: ObsidianGoalsResult,
    vaultFiles: readonly string[],
    warnings: Array<GoalWarning | ProjectWarning>,
  ): { goalName: string | null; goalPathBlock: string | null } {
    if (loadedGoals.goalFeature === 'off' || !loadedGoals.goalsFolder) {
      return { goalName: null, goalPathBlock: null };
    }
    if (loadedGoals.warnings.some(w => GOAL_SETUP_WARNINGS.has(w.code))) {
      return { goalName: null, goalPathBlock: null };
    }
    const goalPath = readLinkedGoalPath(project.path, project.frontmatter, loadedGoals.goalsFolder, vaultFiles);
    const goalNote = goalPath ? loadedGoals.goals.find(g => g.path === goalPath) ?? null : null;
    if (!goalNote) {
      const link = readWikilinkPath(project.frontmatter[GOAL_LINK_KEY]);
      if (link) {
        warnings.push({
          code: 'goal-not-found',
          path: project.path,
          message: `goal "${link}" is not a note in ${loadedGoals.goalsFolder}; the project has no goal`,
        });
      }
      return { goalName: null, goalPathBlock: null };
    }
    const { goalPathBlock, warnings: goalWarnings } = buildObsidianGoalPath(
      this.vault,
      goalNote,
      loadedGoals,
      this.goalService.getGoalTitlePrefix(),
    );
    for (const warning of goalWarnings) {
      if (!GOAL_SETUP_WARNINGS.has(warning.code)) warnings.push(warning);
    }
    return { goalName: taskNoteName(goalNote.path), goalPathBlock };
  }
}
