/**
 * tco project add: a project note made the way the TaskChute plugin's
 * ProjectBoardService.createProject makes one (src/services/projects/ProjectBoardService.ts,
 * 3.1.1, the release plugin-e2e runs), then linked to a goal as its project dialog links
 * one (saveProjectGoal, then setNoteGoal), with an AI room made for it as
 * ProjectInstructionsStore makes one when an AI session starts (roomPlan.ts: a folder
 * of its name that is nobody's is used as it is). Everything is decided
 * before anything is written, so a refusal leaves the vault as it was; a write
 * that fails partway is undone (what this run made is removed again).
 */
import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import type { SettingsService } from './SettingsService.js';
import type { GoalRef, GoalService } from './GoalService.js';
import { DEFAULT_PROJECT_TITLE_PREFIX, GOAL_LINK_KEY, inVaultSpelling, isProjectInstructionsFrontmatter, resolveTaskProjectPath } from './goalConfig.js';
import { projectLinkValue } from './projectConfig.js';
import { chooseTaskGoal, goalLink, goalRef, ownGoalUpdates, type GoalChosen } from './taskGoal.js';
import { obsidianNormalizePath, processFrontMatter, readFrontMatter } from '../utils/obsidianFrontmatter.js';
import { countNoteNames, findVaultFile } from '../utils/wikilink.js';
import { withRoomLink } from './projectRoom.js';
import { madeOutside, planRoom, removeMade, undoOutcome, whyKeepRoom, writeRoom, type MadeInVault, type RoomPlan } from './roomPlan.js';
import { NoteWrites } from './noteEdits.js';
import { classifyError, TcoError } from '../utils/tcoError.js';

/** The plugin's ProjectBoardStatus. */
export const PROJECT_STATUSES = ['todo', 'in-progress', 'done'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export function isProjectStatus(value: string): value is ProjectStatus {
  return (PROJECT_STATUSES as readonly string[]).includes(value);
}

export interface ProjectCreateRequest {
  /** The name as typed; the title prefix and the file name rules are applied here. */
  title: string;
  status: ProjectStatus;
  /** A goal's vault path, note name or display name, as tco goal show takes it; null for none. */
  goal: string | null;
}

export interface ProjectCreateWarning {
  code: 'template-not-found' | 'template-unreadable' | 'project-link-unresolvable';
  path: string;
  message: string;
}

/** A new project note, decided whole before anything is written. */
export interface ProjectNotePlan {
  /** The projects folder, made when missing. */
  folder: string;
  path: string;
  content: string;
  /** The template the note was made from, or null. */
  template: string | null;
  goal: GoalRef | null;
  /** The AI room made or completed with the note, which the note links to with ai_instructions. */
  room: RoomPlan;
  warnings: ProjectCreateWarning[];
}

/** What a project's note name keeps of the title (the plugin's sanitizeFileTitle). */
export function sanitizeFileTitle(title: string): string {
  return title
    .normalize('NFKC')
    .replace(/\p{C}+/gu, '')
    .replace(/[\\/:|<>?*"]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '')
    .replace(/\.+$/, '')
    .trim();
}

/** The note name createProject gives a title: the prefix put ahead unless it is there already, then sanitizeFileTitle. */
export function projectFileBase(title: string, prefix: string): string {
  const rawTitle = title.trim();
  const prefixedTitle = prefix.length > 0 && !rawTitle.startsWith(prefix) ? `${prefix}${rawTitle}` : rawTitle;
  return sanitizeFileTitle(prefixedTitle || rawTitle || 'project') || 'project';
}

/**
 * The text createProject leaves in the note: the template's text, else its
 * own `status` and `start` lines, after its processFrontMatter (no title,
 * priority, order, completed, created, updated; `status` and `start` set).
 */
export function newProjectNoteText(template: string | null, status: ProjectStatus, today: string): string {
  const initial = template ?? ['---', `status: ${status}`, `start: ${today}`, '---', ''].join('\n');
  return processFrontMatter(initial, frontmatter => {
    delete frontmatter.title;
    frontmatter.status = status;
    delete frontmatter.priority;
    delete frontmatter.order;
    frontmatter.start = today;
    delete frontmatter.completed;
    delete frontmatter.created;
    delete frontmatter.updated;
  });
}

/** saveProjectGoal: the goal's link, unless the note's own `goal` already leads to it. */
function withGoal(text: string, choice: GoalChosen, notePath: string): string {
  if (ownGoalUpdates(choice, notePath, readFrontMatter(text)).length === 0) return text;
  const link = goalLink(choice, notePath);
  return processFrontMatter(text, frontmatter => {
    frontmatter[GOAL_LINK_KEY] = link;
  });
}

export class ProjectCreateService {
  constructor(
    private readonly vault: VaultService,
    private readonly pathService: PathService,
    private readonly settingsService: SettingsService,
    private readonly goalService: GoalService,
  ) {}

  /**
   * The note `request` makes, writing nothing. Throws on an empty name, a
   * projects folder outside the vault, a goal not named by exactly one goal
   * note (GoalLookupError), or a template whose frontmatter is not YAML or
   * makes an instructions note.
   */
  async plan(request: ProjectCreateRequest, today: string): Promise<ProjectNotePlan> {
    if (!request.title.trim()) throw new TcoError('invalid_argument', 'The project name must not be empty.');
    const settings = this.settingsService.getSettings();
    const folder = this.pathService.getProjectFolderPath();
    this.vault.resolve(folder);
    const roomsRoot = this.pathService.getAiProjectsPath();
    this.vault.resolve(roomsRoot);
    const choice = request.goal === null ? null : await chooseTaskGoal(this.goalService, request.goal);

    const path = this.freePath(folder, projectFileBase(request.title, settings.projectTitlePrefix ?? DEFAULT_PROJECT_TITLE_PREFIX));
    const files = (await this.vault.listMarkdownFiles('')).sort();
    const warnings: ProjectCreateWarning[] = [];
    const template = await this.readTemplate(settings.projectTemplatePath, files, warnings);
    let content = newProjectNoteText(template ? template.text : null, request.status, today);
    if (isProjectInstructionsFrontmatter(readFrontMatter(content))) {
      throw new TcoError('conflict', `The template ${template?.path ?? ''} makes an AI instructions note (taskchute_kind: project-instructions), ` +
        'which no project list shows, not a project; nothing was written.');
    }
    if (choice?.goal) content = withGoal(content, choice, path);
    const room = await planRoom(this.vault, {
      root: roomsRoot,
      basename: path.slice(path.lastIndexOf('/') + 1, -'.md'.length),
      projectPath: null,
      // The projects folder's notes too: the vault-wide walk skips a symlinked one, which Obsidian follows.
      vaultFiles: [...new Set([...files, ...inVaultSpelling(await this.vault.listMarkdownFiles(folder), files)])].sort(),
      brokenLink: null,
      agentsText: '',
      writesText: false,
    });
    content = withRoomLink(content, room.room);
    const withNote = [...files, path];
    if (resolveTaskProjectPath(path, { project: projectLinkValue(path, countNoteNames(withNote)) }, withNote) !== path) {
      warnings.push({
        code: 'project-link-unresolvable',
        path,
        message: 'The note name cannot be held in a [[link]] (it has a #), so tco edit --project cannot link a task to this project; ' +
          'rename the note in Obsidian',
      });
    }
    return {
      folder,
      path,
      content,
      template: template?.path ?? null,
      goal: choice ? goalRef(choice) : null,
      room,
      warnings,
    };
  }

  /**
   * Makes the missing folders, what the room lacks, and the note last, so
   * no note links to a room that is not there. Never replaces anything; when
   * a step fails, removes what the earlier steps made and rethrows, but leaves
   * the room when another note may link into it by then (whyKeepRoom).
   */
  async write(plan: ProjectNotePlan): Promise<void> {
    const made: MadeInVault = { files: [], folders: [], filled: false };
    const notes = new NoteWrites(this.vault);
    try {
      await this.vault.ensureVaultDir(plan.folder, made.folders);
      await writeRoom(this.vault, plan.room, made, notes);
      if (!(await this.vault.createFile(plan.path, plan.content))) {
        throw new TcoError('conflict', `${plan.path} appeared while the project was being made; run the command again.`);
      }
    } catch (err) {
      const notRestored = await notes.takeBack();
      if (made.files.length === 0 && made.folders.length === 0 && !made.filled) throw err;
      const room = plan.room.room.path;
      // No note of this run is there: the one at plan.path, if any, is another run's.
      const why = await whyKeepRoom(this.vault, plan.room, made, { root: this.pathService.getAiProjectsPath(), projects: plan.folder, except: null });
      const left = [...notRestored, ...await removeMade(this.vault, why === null ? made : madeOutside(made, room))];
      const msg = err instanceof Error ? err.message : String(err);
      const code = left.length === 0 && why === null && classifyError(err).code === 'conflict' ? 'conflict' : 'io_error';
      throw new TcoError(code, `${msg} ${undoOutcome(why === null ? null : { room, why }, left)}`);
    }
  }

  /** createProject's name: `<base>.md`, else `<base> 1.md`, `<base> 2.md`… whichever is not on disk. */
  private freePath(folder: string, base: string): string {
    const pathOf = (fileBase: string): string => obsidianNormalizePath(`${folder}/${fileBase}.md`);
    let fileBase = base;
    for (let attempt = 1; this.vault.fileExists(pathOf(fileBase)); attempt += 1) {
      fileBase = sanitizeFileTitle(`${base} ${attempt}`) || `${base} ${attempt}`;
    }
    return pathOf(fileBase);
  }

  /**
   * projectTemplatePath's note, found as getAbstractFileByPath finds it (the
   * path as written, case and all) and read as Obsidian reads it (no byte
   * order mark). The plugin goes on without a template it cannot find, and
   * with an empty one it cannot read; so does tco, with a warning.
   */
  private async readTemplate(
    setting: string | null | undefined,
    vaultFiles: readonly string[],
    warnings: ProjectCreateWarning[],
  ): Promise<{ path: string | null; text: string } | null> {
    const wanted = setting?.trim();
    if (!wanted) return null;
    const path = findVaultFile(obsidianNormalizePath(wanted), vaultFiles);
    if (!path) {
      warnings.push({
        code: 'template-not-found',
        path: wanted,
        message: `projectTemplatePath "${wanted}" is not a note in the vault; the project was made without a template, as the plugin does`,
      });
      return null;
    }
    try {
      return { path, text: (await this.vault.readFile(path)).replace(/^\uFEFF/, '') };
    } catch (err) {
      warnings.push({
        code: 'template-unreadable',
        path,
        message: `The template could not be read (${err instanceof Error ? err.message : String(err)}); ` +
          'the project was made from an empty one, as the plugin does',
      });
      return { path: null, text: '' };
    }
  }
}
