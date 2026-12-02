import type { DayComment, ExecutionReview, TaskLogEntry } from '../types/index.js';
import type { ConfigService } from './ConfigService.js';
import type { DayStateService } from './DayStateService.js';
import type { ExecutionLogService } from './ExecutionLogService.js';
import type { TaskExecutionService } from './TaskExecutionService.js';
import type { TaskLoaderService } from './TaskLoaderService.js';
import type { TaskMutationService } from './TaskMutationService.js';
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
  async commentOnRunning(taskId: string, boardDate: string, input: string, now: Date): Promise<CommentResult> {
    const body = requireText(input);
    const record = await this.taskExecutionService.findRunningRecord(taskId, boardDate);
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
    const target = await this.findExecution(taskId, dateKey, instanceId);

    // The whole entry goes back so the plugin's merge keeps every field; only the
    // line's own id and time are new, so it wins over the entry it replaces.
    const payload: TaskLogEntry = { ...target };
    delete payload.entryId;
    delete payload.recordedAt;
    for (const [key, value] of Object.entries(review)) {
      if (value !== undefined) payload[key] = value;
    }
    payload.isCompleted = true;

    const deviceId = await this.configService.getOrCreateDeviceId();
    await this.executionLogService.appendUpsert(deviceId, dateKey, payload, now);
    await this.dayStateService.touchMonth(dateKey.slice(0, 7), now);

    return {
      taskId,
      instanceId: payload.instanceId!,
      date: dateKey,
      executionComment: payload.executionComment ?? null,
      focusLevel: payload.focusLevel ?? null,
      energyLevel: payload.energyLevel ?? null,
    };
  }

  private async appendComment(dateKey: string, comment: DayComment): Promise<void> {
    // Re-read the month: the board load above cached it, and the plugin may have saved since.
    this.dayStateService.clearCache();
    await this.dayStateService.updateDay(dateKey, day => {
      const existing: unknown = day.comments;
      if (existing !== undefined && !Array.isArray(existing)) {
        throw new Error(`days.${dateKey}.comments in the state file is not an array; fix it in Obsidian first.`);
      }
      day.comments = [...(existing ?? []), comment];
    });
  }

  private async findExecution(taskId: string, dateKey: string, instanceId?: string): Promise<TaskLogEntry> {
    const all = await this.executionLogService.loadExecutionsForDate(dateKey);
    const untagged = all.filter(entry => !text(entry.taskId));
    const executions = all.filter(entry => text(entry.taskId) === taskId);
    // The note is read only for entries logged without a taskId (matched by path) or for the error.
    const task = untagged.length > 0 || executions.length === 0
      ? await this.taskMutationService.findTaskByTaskId(taskId)
      : null;
    if (task) executions.push(...untagged.filter(entry => text(entry.taskPath) === task.filePath));
    const target = instanceId
      ? executions.find(entry => entry.instanceId === instanceId)
      : executions.reduce<TaskLogEntry | undefined>(
          (latest, entry) => (!latest || stopMoment(entry) >= stopMoment(latest) ? entry : latest),
          undefined,
        );
    if (!target) {
      if (instanceId) throw new Error(`No finished execution ${instanceId} of ${taskId} on ${dateKey}.`);
      throw new Error(task
        ? `Task ${taskId} has no finished execution on ${dateKey}. Pass --date with the day it ran (a run past midnight is logged on the day it started).`
        : `Task not found: ${taskId}`);
    }
    if (!text(target.instanceId)) {
      throw new Error(`The execution of ${taskId} on ${dateKey} has no instanceId; leave its comment in Obsidian.`);
    }
    return target;
  }
}

/**
 * When an execution of the day stopped, in seconds from that day's midnight: a
 * run that went past midnight stops the next day (stopTime earlier than startTime).
 */
function stopMoment(entry: TaskLogEntry): number {
  const start = timeToSeconds(text(entry.startTime));
  const stop = timeToSeconds(text(entry.stopTime));
  if (stop === undefined) return -1;
  return start !== undefined && stop < start ? stop + 24 * 60 * 60 : stop;
}

/** The plugin trims a comment and drops a blank one. */
function requireText(input: string): string {
  const body = input.trim();
  if (!body) throw new Error('The comment is empty.');
  return body;
}
