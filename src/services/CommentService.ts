import type { DayComment, ExecutionReview, RunningTaskRecord, TaskInstance, TaskLogEntry } from '../types/index.js';
import type { ConfigService } from './ConfigService.js';
import type { DayStateService } from './DayStateService.js';
import { entryOfRow, recordedAfter, type ExecutionLogService } from './ExecutionLogService.js';
import type { FrontmatterService } from './FrontmatterService.js';
import { missingRecordedId, movedCommentNote } from './movedCommentNote.js';
import { canBeOf } from './notesOfRecords.js';
import {
  resolveTaskDisplayTitle,
  type ProjectNoteSyncService,
  type ProjectNoteSyncWarning,
} from './ProjectNoteSyncService.js';
import { noteOfTimers, type TimerNoteServices } from './runningNote.js';
import { refuseUndecidedRun } from './runsOfTasks.js';
import type { TaskExecutionService } from './TaskExecutionService.js';
import type { TaskLoaderService } from './TaskLoaderService.js';
import type { TaskMutationService } from './TaskMutationService.js';
import { reviewOf } from './TaskStateService.js';
import { createDayComment } from '../utils/dayComments.js';
import { formatDate, timeToSeconds } from '../utils/date.js';
import { text } from '../utils/logKeys.js';
import { hasReview } from '../utils/review.js';
import { isValidTaskId } from '../utils/security.js';
import { isAiTask } from '../utils/aiTask.js';
import { taskNoteName } from '../utils/taskTitle.js';
import { TcoError } from '../utils/tcoError.js';
import { isMissing, isUnparsed, UNPARSED } from '../utils/unreadable.js';

export interface CommentResult {
  taskId?: string;
  instanceId?: string;
  date: string;
  comment: DayComment;
  warnings: ProjectNoteSyncWarning[];
}

export interface ReviewResult {
  taskId: string;
  instanceId: string;
  date: string;
  executionComment: string | null;
  focusLevel: number | null;
  energyLevel: number | null;
  warnings: ProjectNoteSyncWarning[];
}

/**
 * Comments, written where the plugin keeps them:
 *
 * - a running task's comment and the day's comment go into `days[dateKey].comments`
 *   of `<log>/YYYY-MM-state.json` (DayStateStoreService.addCommentTo). The plugin
 *   watches that file and merges comments by id, so the write itself reaches it;
 * - a finished execution's comment and levels go into tco's inbox as one upsert of
 *   the whole entry (TaskCompletionController.saveTaskComment › appendCommentDelta).
 */
export class CommentService {
  constructor(
    private readonly configService: ConfigService,
    private readonly dayStateService: DayStateService,
    private readonly executionLogService: ExecutionLogService,
    private readonly taskExecutionService: TaskExecutionService,
    private readonly taskMutationService: TaskMutationService,
    private readonly taskLoaderService: TaskLoaderService,
    private readonly frontmatterService: FrontmatterService,
    private readonly projectNoteSyncService: ProjectNoteSyncService,
  ) {}

  /** Comment on the timer `taskId` runs on `boardDate` (the plugin's leave-running-comment). */
  async commentOnRunning(taskId: string, boardDate: string, input: string, now: Date, vault: TimerNoteServices['vault'], instanceId?: string): Promise<CommentResult> {
    const body = requireText(input);
    const record = await this.taskExecutionService.findRunningRecord(taskId, boardDate, instanceId);
    if (!record.instanceId) {
      throw new TcoError('conflict', `The running record of ${taskId} has no instanceId (started in an older plugin); comment on it in Obsidian.`);
    }
    // canCommentWhileRunning: only a row the board shows as running, and not an AI
    // task's (its run keeps its own log). A hidden or deleted timer has no row; one whose note does not parse has.
    const { instances: rows } = await this.taskLoaderService.loadDay(record.date, now, { unparsed: true });
    const row = rows.find(inst => inst.state === 'running' && inst.instanceId === record.instanceId);
    if (!row) {
      throw new TcoError('conflict', `Task ${taskId} is not shown as running on ${record.date} (its timer is hidden or deleted there).`);
    }
    if (isAiTask(row.task.frontmatter)) {
      throw new TcoError('ai_task', `Task ${taskId} is an AI task; the plugin takes comments only on human tasks.`);
    }
    const target = await this.runningCommentTarget(vault, taskId, record, row);
    const comment = createDayComment(body, now, record.instanceId);
    await this.appendComment(record.date, comment);
    if (typeof target !== 'string') {
      return { taskId, instanceId: record.instanceId, date: record.date, comment, warnings: [target] };
    }

    const parsedStart = new Date(record.startTime);
    const logDate = !Number.isNaN(parsedStart.getTime()) ? formatDate(parsedStart) : record.date;
    const synced = await this.projectNoteSyncService.syncRunningComment({
      taskPath: row.task.filePath,
      frontmatter: row.task.frontmatter,
      ...(target === 'unparsed' && { taskPath: record.taskPath, frontmatter: UNPARSED }),
      dateKey: logDate,
      taskTitle: resolveTaskDisplayTitle(row.task, record.taskTitle),
      at: comment.at,
      text: comment.text,
      saved: 'The comment is saved with the task: do not run the command again, or the task has it twice. ' +
        `The note does not have it. Copy it there by hand; "tco list ${record.date} --json" shows it.`,
    });
    return { taskId, instanceId: record.instanceId, date: record.date, comment, warnings: synced.warnings };
  }

  /** A comment belongs to a timer by instanceId. Copying it also requires identifying the note. */
  private async runningCommentTarget(
    vault: TimerNoteServices['vault'], taskId: string, record: RunningTaskRecord, { task: row, timers }: TaskInstance,
  ): Promise<'row' | 'unparsed' | ProjectNoteSyncWarning> {
    const { taskPath } = record;
    const { data, error }: { data?: Record<string, unknown>; error?: unknown } = await this.frontmatterService.parseFrontmatter(taskPath).catch((failed: unknown) => ({ error: failed }));
    const isAnothers = data !== undefined && !canBeOf({ taskId }, { taskId: text(data.taskId) });
    const withoutId = data && missingRecordedId(record, data);
    const unparsed = isUnparsed(error);
    if (taskPath === row.filePath && !withoutId && !isAnothers && !unparsed) return 'row';
    const notes = text(data?.taskId) === taskId ? [] : await this.taskMutationService.findTasksByTaskId(taskId);
    const hasProject = [row, { frontmatter: data }, ...notes].some(({ frontmatter }) => text(frontmatter?.project_path) ?? text(frontmatter?.project));
    const timer = timers?.length === 1 ? timers[0] : undefined;
    const sameTimer = timer && timer.taskId === taskId && record.taskId === taskId && timer.taskPath === taskPath &&
      timer.instanceId === record.instanceId && timer.startTime === record.startTime;
    if (withoutId && notes.length === 0) {
      if (row.filePath !== taskPath || !sameTimer) {
        throw new TcoError('conflict', `The note at ${taskPath} has no taskId and the timer is ambiguous. No comment was saved or copied.`);
      }
      return hasProject ? this.projectNoteSyncService.uncertainProject(taskPath, 'comment') : 'row';
    }
    if (!hasProject && (error === undefined || isMissing(error) || unparsed)) return unparsed ? 'unparsed' : 'row';
    await noteOfTimers({ vault, taskMutationService: this.taskMutationService }, taskId, [{ taskPath, error, isAnothers }], undefined, row.filePath);
    const missing = error !== undefined && isMissing(error);
    if (withoutId || isAnothers || missing) {
      const moved = await movedCommentNote(this.taskLoaderService, taskId, withoutId ? data : undefined);
      const movedFromPath = missing || (isAnothers && isValidTaskId(text(data?.taskId) ?? ''));
      if (moved === 'uncertain' && movedFromPath && sameTimer && row.taskId === taskId &&
        notes.length === 1 && notes[0].filePath === row.filePath) {
        // A day comment is shared by every run of this instanceId. loadDay can omit an unreadable log.
        const executions = await this.executionLogService.loadExecutionsForDate(record.date, { strict: true });
        if (!executions.some(entry => text(entry.instanceId) === record.instanceId)) {
          return this.projectNoteSyncService.uncertainProject(taskPath, 'moved-comment');
        }
      }
      if (moved === 'uncertain' || moved?.filePath !== row.filePath) {
        throw new TcoError('conflict', `Cannot identify the moved note of ${taskId} uniquely. No comment was saved or copied. Check the task notes in Obsidian.`);
      }
    }
    return 'row';
  }

  /** The day's comment ("today's comments"), kept on `dateKey`. */
  async commentOnDay(dateKey: string, input: string, now: Date): Promise<CommentResult> {
    const comment = createDayComment(requireText(input), now);
    await this.appendComment(dateKey, comment);
    return { date: dateKey, comment, warnings: [] };
  }

  /**
   * Leave a comment and levels on a finished execution of `taskId` on `dateKey`:
   * the one `instanceId` names, or the one that stopped last. Fields not given
   * keep their stored values.
   */
  async review(
    taskId: string,
    dateKey: string,
    review: ExecutionReview,
    now: Date,
    instanceId?: string,
  ): Promise<ReviewResult> {
    if (!hasReview(review)) throw new TcoError('invalid_argument', 'Pass at least one of --comment, --focus or --energy.');
    const target = await this.findExecution(taskId, dateKey, now, instanceId);
    const previousText = typeof target.executionComment === 'string' ? target.executionComment : undefined;

    // The whole entry goes back so the plugin's merge keeps every field; only the
    // line's own id and time are new, so it wins over the entry it replaces.
    const payload: TaskLogEntry = { ...target };
    delete payload.entryId;
    delete payload.recordedAt;
    for (const [key, value] of Object.entries(review)) {
      if (value !== undefined) payload[key] = value;
    }
    payload.isCompleted = true;

    const recordedAt = recordedAfter(typeof target.recordedAt === 'string' ? target.recordedAt : undefined, now);
    const deviceId = await this.configService.getOrCreateDeviceId();
    await this.executionLogService.appendUpsert(deviceId, dateKey, payload, recordedAt);
    await this.dayStateService.touchMonth(dateKey.slice(0, 7), now).catch((err: unknown) => this.projectNoteSyncService.failAfterSaving(err,
      `The review is saved in the execution log: do not run the command again. With --comment, the task's project note, if any, is as it was: change it by hand; "tco log ${dateKey} --json" shows the review.`));

    let warnings: ProjectNoteSyncWarning[] = [];
    if (review.executionComment !== undefined && (review.executionComment.trim() || previousText?.trim())) {
      const note = await this.taskNoteFor(target, taskId);
      if (note === 'uncertain') {
        warnings = [this.projectNoteSyncService.uncertainProject(text(target.taskPath) ?? taskId, 'review')];
      } else if (note) {
        const synced = await this.projectNoteSyncService.syncExecutionComment({
          taskPath: note.filePath,
          frontmatter: note.frontmatter,
          dateKey,
          taskTitle: resolveTaskDisplayTitle(
            { frontmatter: note.frontmatter, name: note.name },
            text(target.taskTitle) ?? text(target.taskName),
          ),
          previousText,
          nextText: review.executionComment,
          saved: 'The review is saved in the execution log: do not run the command again, which would not put the note right. ' +
            `The note may still have the comment from before. Change it by hand; "tco log ${dateKey} --json" shows the comment as it is saved.`,
        });
        warnings = synced.warnings;
      }
    }

    const shown = reviewOf(payload);
    return {
      taskId,
      instanceId: text(payload.instanceId)!,
      date: dateKey,
      executionComment: shown.executionComment ?? null,
      focusLevel: shown.focusLevel ?? null,
      energyLevel: shown.energyLevel ?? null,
      warnings,
    };
  }

  /**
   * Resolves the task note's frontmatter for project-note sync: reads `entry.taskPath`
   * first, then looks for a unique match when the note was moved or deleted, or another task's is there now.
   * A note that does not parse is there (UNPARSED): the comment is not another's note to have.
   */
  private async taskNoteFor(
    entry: TaskLogEntry,
    taskId: string,
  ): Promise<{ filePath: string; name: string; frontmatter: Record<string, unknown> } | 'uncertain' | null> {
    const taskPath = text(entry.taskPath);
    if (taskPath) {
      const parsed = await this.frontmatterService.parseFrontmatter(taskPath)
        .then(note => note.data)
        .catch((err: unknown) => (isUnparsed(err) ? UNPARSED : null));
      if (parsed && missingRecordedId(entry, parsed)) {
        return movedCommentNote(this.taskLoaderService, taskId, parsed);
      }
      if (parsed && canBeOf(entry, { taskId: text(parsed.taskId) })) {
        return { filePath: taskPath, name: taskNoteName(taskPath), frontmatter: parsed };
      }
    }
    return movedCommentNote(this.taskLoaderService, text(entry.taskId) ?? taskId);
  }

  private async appendComment(dateKey: string, comment: DayComment): Promise<void> {
    await this.dayStateService.updateDay(dateKey, day => {
      // null reads as no comments, as in the plugin; anything else that is not a list is left for a person.
      const existing: unknown = day.comments ?? [];
      if (!Array.isArray(existing)) {
        throw new TcoError('io_error', `days.${dateKey}.comments in the state file is not a list; fix the file before adding a comment.`);
      }
      day.comments = [...(existing as DayComment[]), comment];
    });
  }

  /**
   * The log entry of a done row `tco list` shows for the task that day (so not
   * one hidden or deleted on the board), found by the row's instanceId. Its stored values go back into the log, so
   * a log that cannot be read is an error, not a day without it; and so is a run that may be another task's.
   */
  private async findExecution(taskId: string, dateKey: string, now: Date, instanceId?: string): Promise<TaskLogEntry> {
    const { instances, executions, undecided } = await this.taskLoaderService.loadDay(dateKey, now, { strictLog: true });
    refuseUndecidedRun(undecided, taskId, dateKey, 'Leave its comment in Obsidian. --instance names another run of the task.', instanceId?.trim());
    const rows = instances.filter(inst => inst.state === 'done' && inst.task.taskId === taskId);
    const row = instanceId !== undefined
      ? rows.find(candidate => candidate.instanceId === instanceId.trim())
      : rows.reduce<TaskInstance | undefined>(
          (latest, candidate) => (!latest || stopMoment(candidate) >= stopMoment(latest) ? candidate : latest),
          undefined,
        );
    if (row) {
      const { entry, sharingId } = entryOfRow(executions, row);
      // A legacy entry without an instanceId: the plugin's merge would skip the upsert.
      if (!entry) throw new TcoError('conflict', `The execution of ${taskId} on ${dateKey} has no instanceId; leave its comment in Obsidian.`);
      // The plugin merges an upsert into the first entry with its instanceId; with two, that may be the other run.
      if (sharingId > 1) {
        throw new TcoError('ambiguous', `Two executions of ${taskId} on ${dateKey} share the instanceId ${row.instanceId}; leave its comment in Obsidian.`);
      }
      return entry;
    }
    if (instanceId !== undefined) throw new TcoError('not_found', `No finished execution ${instanceId} of ${taskId} on ${dateKey}.`);
    const task = await this.taskMutationService.findTaskByTaskId(taskId);
    throw new TcoError('not_found', task
      ? `Task ${taskId} has no finished execution on ${dateKey}. Pass --date with the day it ran (a run past midnight is logged on the day it started).`
      : `Task not found: ${taskId}`);
  }
}

/**
 * When an execution of the day stopped, in seconds from that day's midnight: a
 * run that went past midnight stops the next day (stopTime earlier than startTime).
 */
function stopMoment(row: TaskInstance): number {
  const start = timeToSeconds(row.startTime);
  const stop = timeToSeconds(row.stopTime);
  if (stop === undefined) return -1;
  return start !== undefined && stop < start ? stop + 24 * 60 * 60 : stop;
}

/** The plugin trims a comment and drops a blank one. */
function requireText(input: string): string {
  const body = text(input);
  if (!body) throw new TcoError('invalid_argument', 'The comment is empty.');
  return body;
}
