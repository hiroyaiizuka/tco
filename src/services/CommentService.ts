import type { DayComment, ExecutionReview, TaskInstance, TaskLogEntry } from '../types/index.js';
import type { ConfigService } from './ConfigService.js';
import type { DayStateService } from './DayStateService.js';
import type { ExecutionLogService } from './ExecutionLogService.js';
import type { TaskExecutionService } from './TaskExecutionService.js';
import type { TaskLoaderService } from './TaskLoaderService.js';
import type { TaskMutationService } from './TaskMutationService.js';
import { reviewOf } from './TaskStateService.js';
import { createDayComment } from '../utils/dayComments.js';
import { timeToSeconds } from '../utils/date.js';
import { text } from '../utils/logKeys.js';
import { hasReview } from '../utils/review.js';

export interface CommentResult {
  taskId?: string;
  instanceId?: string;
  date: string;
  comment: DayComment;
}

export interface ReviewResult {
  taskId: string;
  instanceId: string;
  date: string;
  executionComment: string | null;
  focusLevel: number | null;
  energyLevel: number | null;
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
  ) {}

  /** Comment on the timer `taskId` runs on `boardDate` (the plugin's leave-running-comment). */
  async commentOnRunning(taskId: string, boardDate: string, input: string, now: Date, instanceId?: string): Promise<CommentResult> {
    const body = requireText(input);
    const record = await this.taskExecutionService.findRunningRecord(taskId, boardDate, instanceId);
    if (!record.instanceId) {
      throw new Error(`The running record of ${taskId} has no instanceId (started in an older plugin); comment on it in Obsidian.`);
    }
    // canCommentWhileRunning: only a row the board shows as running, and not an AI
    // task's (its run keeps its own log). A hidden or deleted timer has no row.
    const rows = await this.taskLoaderService.loadTasksForDate(record.date, now);
    const row = rows.find(inst => inst.state === 'running' && inst.instanceId === record.instanceId);
    if (!row) {
      throw new Error(`Task ${taskId} is not shown as running on ${record.date} (its timer is hidden or deleted there).`);
    }
    if (row.task.frontmatter.ai_task === true) {
      throw new Error(`Task ${taskId} is an AI task; the plugin takes comments only on human tasks.`);
    }
    const comment = createDayComment(body, now, record.instanceId);
    await this.appendComment(record.date, comment);
    return { taskId, instanceId: record.instanceId, date: record.date, comment };
  }

  /** The day's comment ("today's comments"), kept on `dateKey`. */
  async commentOnDay(dateKey: string, input: string, now: Date): Promise<CommentResult> {
    const comment = createDayComment(requireText(input), now);
    await this.appendComment(dateKey, comment);
    return { date: dateKey, comment };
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
    if (!hasReview(review)) throw new Error('Pass at least one of --comment, --focus or --energy.');
    const target = await this.findExecution(taskId, dateKey, now, instanceId);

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
    await this.dayStateService.touchMonth(dateKey.slice(0, 7), now);

    const shown = reviewOf(payload);
    return {
      taskId,
      instanceId: text(payload.instanceId)!,
      date: dateKey,
      executionComment: shown.executionComment ?? null,
      focusLevel: shown.focusLevel ?? null,
      energyLevel: shown.energyLevel ?? null,
    };
  }

  private async appendComment(dateKey: string, comment: DayComment): Promise<void> {
    await this.dayStateService.updateDay(dateKey, day => {
      // null reads as no comments, as in the plugin; anything else that is not a list is left for a person.
      const existing: unknown = day.comments ?? [];
      if (!Array.isArray(existing)) {
        throw new Error(`days.${dateKey}.comments in the state file is not a list; fix the file before adding a comment.`);
      }
      day.comments = [...(existing as DayComment[]), comment];
    });
  }

  /**
   * The log entry of a done row `tco list` shows for the task that day (so not
   * one hidden or deleted on the board), found by the row's instanceId.
   */
  private async findExecution(taskId: string, dateKey: string, now: Date, instanceId?: string): Promise<TaskLogEntry> {
    const rows = (await this.taskLoaderService.loadTasksForDate(dateKey, now))
      .filter(inst => inst.state === 'done' && inst.task.taskId === taskId);
    const entries = await this.executionLogService.loadExecutionsForDate(dateKey);
    const row = instanceId !== undefined
      ? rows.find(candidate => candidate.instanceId === instanceId.trim())
      : rows.reduce<TaskInstance | undefined>(
          (latest, candidate) => (!latest || stopMoment(candidate) >= stopMoment(latest) ? candidate : latest),
          undefined,
        );
    if (row) {
      // Same id and same times: a legacy entry without an instanceId gets the id a tco run has.
      const entry = entries.find(candidate => text(candidate.instanceId) === row.instanceId &&
        text(candidate.startTime) === row.startTime && text(candidate.stopTime) === row.stopTime);
      // A legacy entry without an instanceId: the plugin's merge would skip the upsert.
      if (!entry) throw new Error(`The execution of ${taskId} on ${dateKey} has no instanceId; leave its comment in Obsidian.`);
      // The plugin merges an upsert into the first entry with its instanceId; with two, that may be the other run.
      if (entries.filter(candidate => text(candidate.instanceId) === row.instanceId).length > 1) {
        throw new Error(`Two executions of ${taskId} on ${dateKey} share the instanceId ${row.instanceId}; leave its comment in Obsidian.`);
      }
      return entry;
    }
    if (instanceId !== undefined) throw new Error(`No finished execution ${instanceId} of ${taskId} on ${dateKey}.`);
    const task = await this.taskMutationService.findTaskByTaskId(taskId);
    throw new Error(task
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

/**
 * The line's recordedAt. The plugin and tco keep the entry whose recordedAt
 * sorts last as a string, so stay past the stored one even when this clock is
 * behind it (the next whole second also sorts past a stored value without milliseconds).
 */
function recordedAfter(stored: string | undefined, now: Date): Date {
  if (!stored || now.toISOString() > stored) return now;
  const parsed = Date.parse(stored);
  const next = new Date(Math.floor(parsed / 1000) * 1000 + 1000);
  if (!Number.isFinite(parsed) || next.toISOString() <= stored) {
    throw new Error(`The execution's recordedAt "${stored}" sorts after now; the review would not take effect. Leave it in Obsidian.`);
  }
  return next;
}

/** The plugin trims a comment and drops a blank one. */
function requireText(input: string): string {
  const body = text(input);
  if (!body) throw new Error('The comment is empty.');
  return body;
}
