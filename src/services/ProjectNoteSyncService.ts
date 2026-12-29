import type { FrontmatterService } from './FrontmatterService.js';
import { TRIES } from './RunningTaskService.js';
import { StopCommentReceipt, type StoppedTimer } from './stopCommentReceipt.js';
import { isNoteChanged, NOTE_CHANGED, type VaultFileSnapshot, type VaultService } from './VaultService.js';
import { isProjectInstructionsFrontmatter, resolveTaskProjectPath } from './goalConfig.js';
import {
  addRunningLogEntry,
  ensureLogSection,
  findLogSection,
  formatExecutionCommentLines,
  formatRunningCommentLines,
  setExecutionCommentEntry,
  splitLogSection,
  type LogMutationResult,
} from './projectNoteLogMarkdown.js';
import { displayTitle } from '../utils/taskTitle.js';
import { classifyError, TcoError } from '../utils/tcoError.js';
import { UNPARSED } from '../utils/unreadable.js';
import { readWikilinkPath } from '../utils/wikilink.js';

/** Heading added when a project note has no log section yet (matches plugin Japanese UI and `tco context --format prompt`). */
export const PROJECT_LOG_HEADING = '## ログ';

export interface ProjectNoteSyncWarning {
  code: 'project-not-found' | 'comment-not-in-project-note' | 'invalid-frontmatter';
  path: string;
  message: string;
}

export interface ProjectNoteSyncResult {
  changed: boolean;
  projectPath: string | null;
  warnings: ProjectNoteSyncWarning[];
}

export interface RunningCommentSyncParams {
  taskPath: string;
  frontmatter: Record<string, unknown> | null | undefined;
  dateKey: string;
  taskTitle: string;
  at: number;
  text: string;
  /** What the caller saved before, and what to do then: said when the note keeps changing. */
  saved: string;
}

export interface ExecutionCommentSyncParams {
  timer?: StoppedTimer;
  taskPath: string;
  frontmatter: Record<string, unknown> | null | undefined;
  dateKey: string;
  taskTitle: string;
  previousText?: string;
  nextText: string;
  /** As in RunningCommentSyncParams. */
  saved: string;
  /** The same for any other failure, when that leaves another state than a note that keeps changing. */
  savedOtherwise?: (err: unknown) => string;
}

/**
 * Display title for a task in a project note's log section, mirroring the
 * plugin's `ProjectNoteSyncService.resolveTaskDisplayTitle`:
 * note's displayTitle (`title` trimmed -> note basename) -> logged/running `taskTitle` -> `'Untitled task'`.
 */
export function resolveTaskDisplayTitle(
  task: { frontmatter: Record<string, unknown>; name: string } | null | undefined,
  fallbackTitle?: string,
): string {
  const candidates = [
    task ? displayTitle(task) : undefined,
    fallbackTitle,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      const trimmed = candidate.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return 'Untitled task';
}

export function configuredProjectLabel(frontmatter: Record<string, unknown> | null | undefined): string | null {
  if (!frontmatter) return null;
  const explicit = typeof frontmatter.project_path === 'string' ? frontmatter.project_path.trim() : '';
  if (explicit.length > 0) return explicit;
  const rawProject = typeof frontmatter.project === 'string' ? frontmatter.project.trim() : '';
  if (rawProject.length > 0) return readWikilinkPath(rawProject) ?? rawProject;
  return null;
}

function projectNotFoundWarning(taskPath: string, label: string): ProjectNoteSyncWarning {
  return {
    code: 'project-not-found',
    path: taskPath,
    message: `Project note for "${label}" was not found; the comment was not copied to a project note.`,
  };
}

function joinLogSection(before: string, body: string, after: string): string {
  const needsNewline = body.length > 0 && !before.endsWith('\n') && !body.startsWith('\n');
  return `${before}${needsNewline ? '\n' : ''}${body}${after}`;
}

/**
 * Syncs running and post-execution task comments into the linked project note's
 * log section, matching TaskChute plugin's `ProjectNoteSyncService` (v3.1.3 / LEV-462).
 *
 * The comment itself is saved by then, and only added to what the note holds: a note that changed since tco read it
 * is read again, unlike the notes other commands write, and the comment added to what is there by now. A planned copy
 * replaces nothing, and is planned whatever happens to the note meanwhile.
 *
 * All reads and writes go through `VaultService` so `--dry-run` and `TCO_READONLY=1`
 * automatically plan or refuse project note updates.
 */
export class ProjectNoteSyncService {
  constructor(
    private readonly vault: VaultService,
    private readonly frontmatterService: FrontmatterService,
  ) {}

  uncertainProject(path: string, action: 'stop' | 'review' | 'comment' | 'moved-comment'): ProjectNoteSyncWarning {
    const saved = action === 'comment' || action === 'moved-comment'
      ? 'The comment is saved with the timer'
      : action === 'stop' ? 'The run is saved and its timer is stopped' : 'The review is saved in the execution log';
    const why = action === 'comment' ? 'the note at the timer path has no taskId' : 'tco could not identify the task note uniquely after it moved';
    const message = this.vault.planned
      ? `${why}, so it would copy nothing to a project note.`
      : `${saved}: do not run the command again. ${why}, so it copied nothing to a project note this time. Check the project note before editing it by hand.`;
    return { code: 'project-not-found', path, message };
  }

  /** Copies a running task comment (`HH:MM ...`) into the linked project note. */
  async syncRunningComment(params: RunningCommentSyncParams): Promise<ProjectNoteSyncResult> {
    const lines = formatRunningCommentLines(params.at, params.text);
    if (lines.length === 0) return { changed: false, projectPath: null, warnings: [] };

    return this.sync(params, content => this.applyLogMutation(content, true, (body, options) =>
      addRunningLogEntry(body, params.dateKey, params.taskTitle, lines, options),
    ));
  }

  /** Copies, updates, or clears a post-execution comment (`✓ ...`) in the linked project note. */
  async syncExecutionComment(params: ExecutionCommentSyncParams): Promise<ProjectNoteSyncResult> {
    const removing = formatExecutionCommentLines(params.nextText).length === 0;
    if (removing && !params.previousText?.trim()) {
      return { changed: false, projectPath: null, warnings: [] };
    }

    let absent: true | undefined;
    const synced = await this.sync(params, content => this.applyLogMutation(content, !removing, (body, options) => {
      const result = setExecutionCommentEntry(body, params.dateKey, params.taskTitle, params.previousText, params.nextText, options);
      absent = result.absent;
      return result;
    }));
    const path = synced.projectPath;
    if (!absent || !path) return synced;
    const message = `The project note ${path} does not have this comment, and tco did not add it. If you want it there, add it by hand; the note may still have the comment from before.`;
    return { ...synced, warnings: [{ code: 'comment-not-in-project-note', path, message }] };
  }

  /** Fail as `err` does, and say what the command had `saved` by then: nothing when it only plans. */
  failAfterSaving(err: unknown, saved: string): never {
    if (this.vault.planned) throw err;
    const { code, message, details } = classifyError(err);
    throw new TcoError(code, `${message.replace(/\.$/u, '')}. ${saved}`, { details, cause: err });
  }

  async clearStopReceipt(timer: StoppedTimer): Promise<void> {
    await new StopCommentReceipt(this.vault, timer).clear();
  }

  /** Find the note, read it and write what `change` makes of it: all of it again when the note changed in between. */
  private async sync(
    params: RunningCommentSyncParams | ExecutionCommentSyncParams,
    change: (content: string) => string | null,
  ): Promise<ProjectNoteSyncResult> {
    const { taskPath, frontmatter, saved } = params;
    if (frontmatter === UNPARSED) {
      // A run before this one may have made the copy while the note was whole: not told that the project note lacks it.
      const kept = 'at' in params ? 'The comment is saved with the task' : `The ${params.timer ? 'run is saved in the execution log with its comment, and its timer is stopped' : 'review is saved in the execution log'}`;
      // An emptied comment ('') is not none (undefined): the note may have the one from before it was emptied.
      const byHand = 'at' in params || params.previousText === undefined
        ? 'look in its note first, and add the comment by hand only if it is not there.'
        : 'look in its note for the comment of this run only, and leave every other line as it is: an earlier one may still be there, on a ✓ line with its further lines indented under it. If you can tell which ✓ line is this run\'s, put the new comment in place of that line and the lines of its comment under it, unless they are the new comment already, or take the line out together with them if you cleared the comment. Leave what is under it but not of that comment, such as a line added by hand. If you can tell that no ✓ line is this run\'s, add the new comment, if you gave one. If you cannot tell, change nothing. Leave the HH:MM lines and the comments of other runs as they are.';
      const why = `tco could not parse the frontmatter of ${taskPath}, so it cannot tell whether the task has a project`;
      const message = this.vault.planned ? `${why}, and would copy nothing to a project note.` : `${kept}: do not run the command again. ${why}, and copied the comment to no project note this time. If the task has a project, ${byHand}`;
      return { changed: false, projectPath: null, warnings: [{ code: 'invalid-frontmatter', path: taskPath, message }] };
    }
    const fail = (err: unknown): never => this.failAfterSaving(err,
      `It failed while copying the comment to the project note. ${('savedOtherwise' in params && params.savedOtherwise?.(err)) || saved}`);
    for (let left = TRIES; ; left -= 1) {
      const { note, warnings } = await this.resolveProjectNote(taskPath, frontmatter).catch(fail);
      if (!note) return { changed: false, projectPath: null, warnings };
      const { path, read } = note;
      const next = change(read.content);
      if (next === null) return { changed: false, projectPath: path, warnings: [] };
      try {
        if ('timer' in params && params.timer) {
          const receipt = new StopCommentReceipt(this.vault, params.timer);
          const changed = await receipt.copy(path, params.nextText, read, next);
          return { changed, projectPath: path, warnings: [] };
        }
        if (this.vault.planned) await this.vault.writeFile(path, next);
        else await this.vault.writeFileIfUnchanged(path, next, read);
        return { changed: true, projectPath: path, warnings: [] };
      } catch (err) {
        if (!isNoteChanged(err)) return fail(err);
        if (left > 1) continue;
        throw new TcoError('conflict', `${path} kept changing while tco was copying the comment into it, so tco did not write it. ${saved}`, { details: NOTE_CHANGED });
      }
    }
  }

  private async resolveProjectNote(
    taskPath: string,
    frontmatter: Record<string, unknown> | null | undefined,
  ): Promise<{ note?: { path: string; read: VaultFileSnapshot }; warnings: ProjectNoteSyncWarning[] }> {
    const label = configuredProjectLabel(frontmatter);
    if (!label) return { warnings: [] };

    const vaultFiles = (await this.vault.listMarkdownFiles('')).sort();
    const projectPath = resolveTaskProjectPath(taskPath, frontmatter, vaultFiles);
    if (!projectPath) return { warnings: [projectNotFoundWarning(taskPath, label)] };

    const read = await this.vault.readNote(projectPath);
    let projectFrontmatter: Record<string, unknown> = {};
    try {
      projectFrontmatter = this.frontmatterService.noteFromText(read.content).frontmatter;
    } catch {
      // Malformed YAML in the project note: keep treating it as a regular note, not an instructions note.
    }
    if (isProjectInstructionsFrontmatter(projectFrontmatter)) return { warnings: [projectNotFoundWarning(taskPath, label)] };

    return { note: { path: projectPath, read }, warnings: [] };
  }

  private applyLogMutation(
    content: string,
    createSection: boolean,
    mutate: (body: string, options: { hasAfter: boolean }) => LogMutationResult,
  ): string | null {
    let source = content;
    let position: number;
    if (createSection) {
      const ensured = ensureLogSection(content, PROJECT_LOG_HEADING);
      source = ensured.content;
      position = ensured.position;
    } else {
      const found = findLogSection(content);
      if (!found.exists) return null;
      position = found.position;
    }
    const { before, body, after } = splitLogSection(source, position);
    const result = mutate(body, { hasAfter: after.length > 0 });
    return result.changed ? joinLogSection(before, result.body, after) : null;
  }
}
