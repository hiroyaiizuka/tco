/**
 * TalkService - Builds `tco goal talk` and `tco project talk` AI session prompts
 * (brainstorm / advance). The target is named the way `goal show` / `project show`
 * / `project edit` name it (GoalService / ProjectService), so a query gives the
 * same note, candidates, `ambiguous` and `not_found` there and here. What the
 * prompt says about the target (its goal path, links, tasks) is read the way the
 * TaskChute plugin v3.1.3 reads it (goalSession.ts / GoalPath.ts /
 * ProjectInstructionsStore.findNote, Obsidian YAML 1.2 frontmatter), and the memory
 * and reference files beside AGENTS.md as PR #400's besideNote finds them
 * (roomFolder.ts roomBeside). Read-only: never writes to the vault or ~/.tcorc,
 * so unlike the plugin's session start it makes and links no room.
 */
import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import { GOAL_SETUP_WARNINGS, type GoalService, type GoalWarning } from './GoalService.js';
import type { ProjectService, ProjectWarning } from './ProjectService.js';
import type { InstructionsTarget, ProjectEditService } from './ProjectEditService.js';
import { GOAL_LINK_KEY, inVaultSpelling, readLinkedGoalPath, resolveTaskProjectPath } from './goalConfig.js';
import { readProjectInstructionsLink } from './projectConfig.js';
import { roomBeside } from './roomFolder.js';
import { buildGoalTalkPrompt, buildProjectTalkPrompt, isTalkMode, TALK_MODES, type TalkMode } from './goalTalkPrompt.js';
import {
  buildObsidianGoalPath,
  listObsidianProjectTaskNames,
  loadObsidianGoals,
  readObsidianNote,
  type ObsidianGoalsResult,
  type ParsedObsidianNote,
} from './talkVault.js';
import { FORBIDDEN_WIKILINK_CHARS, listVaultAndTaskFiles } from './taskParent.js';
import { taskNoteName } from '../utils/taskTitle.js';
import { nodeErrnoOf, TcoError } from '../utils/tcoError.js';
import { countNoteNames, readWikilinkPath, resolveLink, shortestLinktext } from '../utils/wikilink.js';

export type { TalkMode };
export { isTalkMode, TALK_MODES };

/** A talk request whose arguments were checked before anything was read. */
export interface TalkRequest {
  query: string;
  mode: TalkMode;
}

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

type TalkWarning = GoalWarning | ProjectWarning;

/**
 * Checks `--mode` and the target before any vault or settings read: an
 * unknown mode or a blank target is `invalid_argument` (TcoError).
 */
export function parseTalkRequest(kind: 'Goal' | 'Project', query: string, mode: string = 'brainstorm'): TalkRequest {
  if (!isTalkMode(mode)) {
    throw new TcoError('invalid_argument', `--mode must be one of ${TALK_MODES.join(', ')} (got "${mode}").`);
  }
  if (!query.trim()) {
    throw new TcoError('invalid_argument', `${kind} name must not be empty.`);
  }
  return { query, mode };
}

export class TalkService {
  constructor(
    private readonly vault: VaultService,
    private readonly pathService: PathService,
    private readonly goalService: GoalService,
    private readonly projectService: ProjectService,
    private readonly projectEditService: ProjectEditService,
  ) {}

  async goalTalk({ query, mode }: TalkRequest): Promise<TalkResult> {
    const target = await this.goalService.find(query);
    const goalsFolder = this.goalService.getGoalsFolder();
    const { vaultFiles } = await this.listVaultFiles(goalsFolder);
    const loaded = await loadObsidianGoals(this.vault, this.goalService, vaultFiles);
    const { goalPathBlock, warnings } = buildObsidianGoalPath(this.vault, target.path, loaded, this.goalService.getGoalTitlePrefix());

    const shortest = shortestLinktext(target.path, countNoteNames(vaultFiles));
    const linkUnresolvable = !loaded.goalsFolder || FORBIDDEN_WIKILINK_CHARS.test(shortest) ||
      readLinkedGoalPath(target.path, { [GOAL_LINK_KEY]: `[[${shortest}]]` }, loaded.goalsFolder, vaultFiles) !== target.path;

    const prompt = buildGoalTalkPrompt(
      {
        goalName: taskNoteName(target.path),
        goalNotePath: this.vault.resolve(target.path),
        goalPath: goalPathBlock,
        commands: { vaultRoot: this.vault.resolve(''), goalVaultPath: target.path, linkUnresolvable },
      },
      mode,
    );
    return { prompt, target: { kind: 'goal', path: target.path, name: target.name }, mode, warnings };
  }

  async projectTalk({ query, mode }: TalkRequest): Promise<TalkResult> {
    const { project: target, vaultFiles: editVaultFiles, projectPaths } = await this.projectService.findProject(query);
    const goalsFolder = this.goalService.isEnabled() ? this.goalService.getGoalsFolder() : null;
    const taskFolder = this.pathService.getTaskFolderPath();
    const { vaultFiles, taskFiles, walkedFolders } = await this.listVaultFiles(goalsFolder);
    const loadedGoals = await loadObsidianGoals(this.vault, this.goalService, vaultFiles);
    const note = await readObsidianNote(this.vault, target.path);

    const warnings: TalkWarning[] = loadedGoals.warnings.filter(w => GOAL_SETUP_WARNINGS.has(w.code));
    if (note.error) {
      warnings.push({ code: 'invalid-frontmatter', path: target.path, message: note.error });
    }

    const otherFiles = this.otherFilesOnce(walkedFolders);
    const instructions = await this.resolveInstructionsPath(target.path, note.frontmatter, vaultFiles, otherFiles, warnings);
    const instructionsPath = instructions === null ? null : this.vault.resolve(instructions);
    const { memoryPath, sourcesPath } = await this.besideInstructions(instructions);
    // Only brainstorm gives the project edit example this decides on.
    const instructionsElsewhere = mode === 'brainstorm' &&
      await this.writesInstructionsElsewhere(note, target.path, instructions, editVaultFiles, projectPaths);
    const { goalName, goalPathBlock } = this.resolveProjectGoal(target.path, note.frontmatter, loadedGoals, vaultFiles, warnings);
    const existingTasks = await listObsidianProjectTaskNames(this.vault, target.path, taskFiles, vaultFiles, otherFiles);

    // `tco project list`'s linkValue, taken from the same lookup: `[[note name]]` as the plugin writes it (the path
    // only when another note has the name). Not the vault path form: the plugin's task list matches note names only.
    const projectLinkValue = target.linkValue;
    const linktext = projectLinkValue.slice(2, -2);
    const sampleTaskPath = taskFolder ? `${taskFolder}/task.md` : 'task.md';
    const linkUnresolvable = FORBIDDEN_WIKILINK_CHARS.test(linktext) ||
      resolveTaskProjectPath(sampleTaskPath, { project: projectLinkValue }, vaultFiles) !== target.path;

    const prompt = buildProjectTalkPrompt(
      {
        projectName: taskNoteName(target.path),
        projectNotePath: this.vault.resolve(target.path),
        instructionsPath,
        memoryPath,
        sourcesPath,
        goalName,
        existingTasks,
        goalPath: goalPathBlock,
        commands: {
          vaultRoot: this.vault.resolve(''),
          projectVaultPath: target.path,
          projectLinkValue,
          linkUnresolvable,
          instructionsElsewhere,
        },
      },
      mode,
    );
    return { prompt, target: { kind: 'project', path: target.path, name: target.name }, mode, warnings };
  }

  /**
   * The markdown files a link can resolve to, the task folder's files, and the folders walked besides the root
   * for them (the root walk does not enter a symlinked folder).
   */
  private async listVaultFiles(
    goalsFolder: string | null,
  ): Promise<{ vaultFiles: readonly string[]; taskFiles: string[]; walkedFolders: string[] }> {
    const taskFolder = this.pathService.getTaskFolderPath();
    const existingGoalsFolder = goalsFolder && this.vault.getFolderState(goalsFolder).exists ? goalsFolder : null;
    const extraFolders = existingGoalsFolder ? [existingGoalsFolder, ...this.linkFolders()] : this.linkFolders();
    const { vaultFiles, taskFiles } = await listVaultAndTaskFiles(this.vault, taskFolder, extraFolders);
    return { vaultFiles, taskFiles, walkedFolders: [...new Set([taskFolder, ...extraFolders])] };
  }

  /**
   * The projects and AI rooms folders, walked only so links into them resolve. One whose real path is outside
   * the vault is left out: tco lists nothing there, and a talk does not fail for them. (Not the task folder:
   * PathService's folder lookup, which `goal show` and `tco list` run too, already fails when it is outside.)
   */
  private linkFolders(): string[] {
    return [this.pathService.getProjectFolderPath(), this.pathService.getAiProjectsPath()].filter(folder => {
      try {
        this.vault.resolve(folder);
        return true;
      } catch (error) {
        if (error instanceof TcoError && error.code === 'invalid_argument') return false;
        throw error;
      }
    });
  }

  /**
   * The files that are not in vaultFiles, of every other kind: the complement of listMarkdownFiles (which keeps only
   * names ending in lower-case `.md`, so `AGENTS.MD` is here). Walked from the root and the folders vaultFiles was
   * walked from, so both lists cover the same folders; listed once, and only when first asked for.
   */
  private otherFilesOnce(walkedFolders: readonly string[]): () => Promise<readonly string[]> {
    let listed: Promise<readonly string[]> | null = null;
    return () => {
      listed ??= Promise.all(['', ...walkedFolders].map(folder => this.vault.listFiles(folder)))
        .then(([root, ...folders]) => {
          // A folder set in another case lists its files in that case on a case-insensitive disk: take the vault's own.
          const files = new Set([root, ...folders.map(folder => inVaultSpelling(folder, root))].flat());
          return [...files].filter(file => !file.endsWith('.md')).sort();
        });
      return listed;
    };
  }

  /**
   * Matches plugin `ProjectInstructionsStore.findNote`: the vault path of the file
   * `ai_instructions` links to, of any kind (getFirstLinkpathDest gives any TFile),
   * even when AGENTS.md is empty.
   */
  private async resolveInstructionsPath(
    projectPath: string,
    frontmatter: Record<string, unknown>,
    vaultFiles: readonly string[],
    otherFiles: () => Promise<readonly string[]>,
    warnings: TalkWarning[],
  ): Promise<string | null> {
    const link = readProjectInstructionsLink(frontmatter);
    if (!link) return null;
    const target = resolveLink(link, projectPath, [...vaultFiles, ...await otherFiles()].sort());
    if (!target) {
      warnings.push({
        code: 'instructions-not-found',
        path: projectPath,
        message: `ai_instructions "${link}" was not found; the project has no AI instructions`,
      });
      return null;
    }
    return target;
  }

  /**
   * The memory and reference files beside the instructions the prompt names (roomBeside), read only: unlike the
   * plugin's session start, nothing is made or linked, so what is not there is left out of the prompt, as is what
   * cannot be listed and what leads out of the vault (a symlink): tco points the AI at nothing outside it.
   */
  private async besideInstructions(instructions: string | null): Promise<{ memoryPath: string | null; sourcesPath: string | null }> {
    const none = { memoryPath: null, sourcesPath: null };
    const unreadable = (error: unknown): boolean =>
      nodeErrnoOf(error) !== undefined || (error instanceof TcoError && error.code === 'invalid_argument');
    if (instructions === null) return none;
    let beside;
    try {
      beside = await roomBeside(this.vault, instructions);
    } catch (error) {
      if (unreadable(error)) return none;
      throw error;
    }
    const inVault = (path: string | null): string | null => {
      if (path === null) return null;
      try {
        return this.vault.resolve(path);
      } catch (error) {
        if (unreadable(error)) return null;
        throw error;
      }
    };
    return { memoryPath: inVault(beside.memory), sourcesPath: inVault(beside.sources) };
  }

  /**
   * Whether `tco project edit --instructions` would write somewhere other than `shown`, the AI instructions the prompt
   * names: it must rewrite that file in place, or make a new AI room when the prompt names none (as the plugin's save
   * does). Edit decides with ProjectEditService.instructionsTarget (merge keys read, Markdown notes only), refuses a
   * link to a project note and moves an old instructions note into a new room. True too when the note cannot be read
   * or edit cannot tell where it would write. Not checked: whether edit can then add `ai_instructions` to frontmatter
   * it cannot edit line by line (edit's `--dry-run` fails with io_error there and writes nothing).
   */
  private async writesInstructionsElsewhere(
    note: ParsedObsidianNote,
    projectPath: string,
    shown: string | null,
    vaultFiles: readonly string[],
    projectPaths: ReadonlySet<string>,
  ): Promise<boolean> {
    if (!note.readable) return true;
    let target: InstructionsTarget;
    try {
      target = await this.projectEditService.instructionsTarget(note.raw, projectPath, vaultFiles, projectPaths);
    } catch (error) {
      if (error instanceof TcoError || nodeErrnoOf(error) !== undefined) return true;
      throw error;
    }
    return shown === null ? target.kind !== 'new-room' : !(target.kind === 'in-place' && target.path === shown);
  }

  private resolveProjectGoal(
    projectPath: string,
    frontmatter: Record<string, unknown>,
    loadedGoals: ObsidianGoalsResult,
    vaultFiles: readonly string[],
    warnings: TalkWarning[],
  ): { goalName: string | null; goalPathBlock: string | null } {
    if (loadedGoals.goalFeature === 'off' || !loadedGoals.goalsFolder) {
      return { goalName: null, goalPathBlock: null };
    }
    if (loadedGoals.warnings.some(w => GOAL_SETUP_WARNINGS.has(w.code))) {
      return { goalName: null, goalPathBlock: null };
    }
    const goalPath = readLinkedGoalPath(projectPath, frontmatter, loadedGoals.goalsFolder, vaultFiles);
    const goalNote = goalPath ? loadedGoals.goals.find(g => g.path === goalPath) ?? null : null;
    if (!goalNote) {
      const link = readWikilinkPath(frontmatter[GOAL_LINK_KEY]);
      if (link) {
        warnings.push({
          code: 'goal-not-found',
          path: projectPath,
          message: `goal "${link}" is not a note in ${loadedGoals.goalsFolder}; the project has no goal`,
        });
      }
      return { goalName: null, goalPathBlock: null };
    }
    const { goalPathBlock, warnings: goalWarnings } = buildObsidianGoalPath(
      this.vault,
      goalNote.path,
      loadedGoals,
      this.goalService.getGoalTitlePrefix(),
    );
    for (const warning of goalWarnings) {
      if (!GOAL_SETUP_WARNINGS.has(warning.code)) warnings.push(warning);
    }
    return { goalName: taskNoteName(goalNote.path), goalPathBlock };
  }
}
