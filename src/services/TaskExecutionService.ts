import type { ExecutionReview, RunningTaskRecord, TaskData, TaskInstance, TaskLogEntry } from '../types/index.js';
import type { ConfigService } from './ConfigService.js';
import type { DayStateService } from './DayStateService.js';
import type { ExecutionLogService } from './ExecutionLogService.js';
import type { FrontmatterChange, FrontmatterService, KeepFile } from './FrontmatterService.js';
import type { RunningTaskService } from './RunningTaskService.js';
import type { SectionConfigService } from './SectionConfigService.js';
import type { TaskLoaderService } from './TaskLoaderService.js';
import type { TaskMutationService } from './TaskMutationService.js';
import {
  resolveTaskDisplayTitle,
  type ProjectNoteSyncService,
  type ProjectNoteSyncWarning,
} from './ProjectNoteSyncService.js';
import { generateInstanceId } from '../utils/id.js';
import { displayTitle, taskNoteName } from '../utils/taskTitle.js';
import { hasReview } from '../utils/review.js';
import { calculateCrossDayDuration, formatDate, formatTimeHMS } from '../utils/date.js';
import { AiTaskStartRefused, isAiTask } from '../utils/aiTask.js';
import { FileNotKeptError } from '../utils/keptFile.js';
import { isValidTaskId } from '../utils/security.js';
import { TcoError } from '../utils/tcoError.js';

/** `title` is the name TaskChute shows: the note's frontmatter title, else its file name. */
export interface StartResult {
  taskId: string;
  title: string;
  instanceId: string;
  date: string;
  startTime: string; // HH:mm:ss (local), like stop, list and the execution log
  slotKey: string;
  alreadyRunning: boolean;
  /** The note of the row started (or of the timer already running) is an AI task. */
  isAiTask: boolean;
}

export interface StopResult {
  taskId: string;
  title: string;
  instanceId: string;
  date: string;
  startTime: string; // HH:mm:ss
  stopTime: string; // HH:mm:ss
  durationSec: number;
  actualMinutes: number;
  executionComment?: string;
  focusLevel?: number;
  energyLevel?: number;
  /** The timer's note is an AI task: stopping the timer leaves the AI run going. */
  isAiTask: boolean;
  warnings: ProjectNoteSyncWarning[];
}

/**
 * Start and stop a task the way the plugin's TaskExecutionService does, by
 * writing the files the plugin reads back:
 *
 * - start adds a record to `<log>/running-task.json`;
 * - stop appends one upsert line to tco's inbox `<log>/inbox/<deviceId>/YYYY-MM.jsonl`
 *   and removes the record. The snapshot `YYYY-MM-tasks.json` is the plugin's to write.
 *
 * Both then touch the month's `-state.json` so an open Obsidian reloads its board.
 */
export class TaskExecutionService {
  constructor(
    private readonly configService: ConfigService,
    private readonly taskLoaderService: TaskLoaderService,
    private readonly taskMutationService: TaskMutationService,
    private readonly frontmatterService: FrontmatterService,
    private readonly runningTaskService: RunningTaskService,
    private readonly executionLogService: ExecutionLogService,
    private readonly dayStateService: DayStateService,
    private readonly sectionConfig: SectionConfigService,
    private readonly projectNoteSyncService: ProjectNoteSyncService,
  ) {}

  /**
   * Start `taskId` as listed on `boardDate`. The timer always runs on today's
   * board: starting a task from a past day moves it to today (target_date),
   * as the plugin's cross-day start does.
   *
   * An AI task is refused unless `timerOnly`, before anything is written: the
   * plugin puts a timer with no AI run back to idle
   * (AiTaskManager.coordinateOrphanedTaskStateReconciliation), and a row that is
   * not idle keeps its ambient run from firing that day. The note judged is the
   * one whose row starts, or whose timer already runs.
   */
  async start(taskId: string, boardDate: string, now: Date, instanceId: string | undefined, timerOnly: boolean): Promise<StartResult> {
    const result = await this.startTimer(taskId, boardDate, now, instanceId, timerOnly);
    if (result.alreadyRunning && result.isAiTask && !timerOnly) throw new AiTaskStartRefused(result.title);
    return result;
  }

  private async startTimer(taskId: string, boardDate: string, now: Date, instanceId: string | undefined, timerOnly: boolean): Promise<StartResult> {
    const todayKey = formatDate(now);
    if (boardDate > todayKey) {
      throw new TcoError('invalid_argument', `Cannot start a task on a future date (${boardDate}). Start it on ${todayKey} or earlier.`);
    }
    if (instanceId !== undefined && instanceId !== generateInstanceId(taskId, boardDate)) {
      return this.startDuplicate(taskId, boardDate, now, instanceId, timerOnly);
    }

    // Any date: a timer started before midnight is still running, and a second one would double-count.
    // A duplicate's timer is its own row's and does not count.
    const records = await this.withoutDuplicates(await this.runningTaskService.listAll());
    const byTaskId = records.find(record => record.taskId === taskId);
    if (byTaskId) return await this.alreadyRunning(taskId, byTaskId);

    const target = await this.findStartableInstance(taskId, boardDate, now);
    // An Obsidian timer whose record carries no taskId is found by its note.
    const byPath = records.find(record => !record.taskId && record.taskPath === target.task.filePath);
    if (byPath) return await this.alreadyRunning(taskId, byPath, target.task);

    const newInstanceId = generateInstanceId(taskId, todayKey);
    const crossDay = boardDate !== todayKey;
    if (crossDay) await this.assertFreeToday(taskId, newInstanceId, todayKey, now);
    return this.startRow(target, taskId, newInstanceId, crossDay, now, timerOnly);
  }

  /**
   * Start a duplicate's own row (`tco duplicate`). It runs on its own day only:
   * the plugin moves the note of a task started from a past day, never a duplicate's.
   */
  private async startDuplicate(
    taskId: string, boardDate: string, now: Date, instanceId: string, timerOnly: boolean,
  ): Promise<StartResult> {
    const rows = (await this.taskLoaderService.loadTasksForDate(boardDate, now)).filter(inst => inst.task.taskId === taskId);
    const target = rows.find(inst => inst.instanceId === instanceId);
    if (!target) {
      throw new TcoError('not_found', `Task ${taskId} has no row ${instanceId} on ${boardDate}. See the instanceId of each row in "tco list ${boardDate} --json".`);
    }
    if (target.state === 'done') {
      throw new TcoError('conflict', `${instanceId} of ${taskId} is already done on ${boardDate}. ${runOnceMore(taskId, boardDate, formatDate(now))}`);
    }
    if (target.state !== 'idle') {
      const running = (await this.runningTaskService.listForDate(boardDate)).find(record => record.instanceId === instanceId);
      if (running) return await this.alreadyRunning(taskId, running, target.task);
      throw new TcoError('conflict', `${instanceId} of ${taskId} is already running on ${boardDate}.`);
    }
    if (boardDate !== formatDate(now)) {
      throw new TcoError('invalid_argument', `${instanceId} is a row of ${boardDate}; a duplicate starts on its own day only. Duplicate the task on today's list instead.`);
    }
    return this.startRow(target, taskId, instanceId, false, now, timerOnly);
  }

  private async startRow(
    target: TaskInstance,
    taskId: string,
    instanceId: string,
    crossDay: boolean,
    now: Date,
    timerOnly: boolean,
  ): Promise<StartResult> {
    const aiTask = isAiTask(target.task.frontmatter);
    if (aiTask && !timerOnly) throw new AiTaskStartRefused(displayTitle(target.task));
    const todayKey = formatDate(now);

    const slotKey = this.sectionConfig.getCurrentTimeSlot(now);
    const record: RunningTaskRecord = {
      date: todayKey,
      taskTitle: target.task.name,
      taskPath: target.task.filePath,
      startTime: now.toISOString(),
      slotKey,
      ...(target.slotKey !== slotKey ? { originalSlotKey: target.slotKey } : {}),
      instanceId,
      isRoutine: target.task.isRoutine === true,
      taskId,
    };
    if (crossDay) {
      // As the plugin does: the task moves to today, then its timer starts there.
      const move = await this.moveToToday(target, taskId, now);
      try {
        await this.runningTaskService.add(record);
      } catch (err) {
        const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));
        try {
          await move.undo();
        } catch (undoError) {
          throw new TcoError('io_error', `${message(err)} (tco could not put ${target.task.filePath} back by itself: ${message(undoError)}. ` +
            'Check the note as it is now.)');
        }
        throw err;
      }
      await move.settle();
    } else {
      await this.runningTaskService.add(record);
    }
    await this.dayStateService.touchMonth(todayKey.slice(0, 7), now);

    return {
      taskId,
      title: displayTitle(target.task),
      instanceId,
      date: todayKey,
      startTime: formatTimeHMS(now),
      slotKey,
      alreadyRunning: false,
      isAiTask: aiTask,
    };
  }

  /**
   * Stop the timer `taskId` has on `boardDate` and log the execution. A review
   * (comment, focus, energy) goes into the same inbox line, as one upsert.
   */
  async stop(
    taskId: string,
    boardDate: string,
    now: Date,
    review: ExecutionReview = {},
    instanceId?: string,
  ): Promise<StopResult> {
    const record = await this.findRunningRecord(taskId, boardDate, instanceId);
    const start = new Date(record.startTime);
    if (Number.isNaN(start.getTime())) {
      throw new TcoError('io_error', `The running record of ${taskId} has an invalid startTime: "${record.startTime}"`);
    }

    const durationSec = Math.floor(calculateCrossDayDuration(start, now) / 1000);
    const deviceId = await this.configService.getOrCreateDeviceId();
    const loggedId = record.instanceId ?? generateInstanceId(taskId, record.date);
    const note = await this.noteOf(record, taskId);
    const { title, isAiTask: aiTask } = note;
    const startDateKey = formatDate(start);
    const payload: TaskLogEntry = {
      // The plugin logs the name it shows (ExecutionLogService.resolveTaskTitle); the running record keeps the file name.
      taskTitle: title,
      taskPath: record.taskPath,
      taskId: record.taskId ?? taskId,
      instanceId: loggedId,
      slotKey: record.slotKey,
      startTime: formatTimeHMS(start),
      stopTime: formatTimeHMS(now),
      durationSec,
      deviceId,
      ...(hasReview(review) ? { ...review, isCompleted: true } : {}),
    };

    // Log and copy any execution comment to the project note first, then drop
    // the timer: if writing either fails (e.g. EACCES on the project note), the
    // timer stays in running-task.json so a retry of `tco stop` rewrites the
    // same instanceId (an upsert) and completes the sync instead of failing as
    // not running.
    await this.executionLogService.appendUpsert(deviceId, startDateKey, payload, now);

    let warnings: ProjectNoteSyncWarning[] = [];
    if (review.executionComment && review.executionComment.trim().length > 0 && note.taskPath && note.frontmatter) {
      const synced = await this.projectNoteSyncService.syncExecutionComment({
        taskPath: note.taskPath,
        frontmatter: note.frontmatter,
        dateKey: startDateKey,
        taskTitle: resolveTaskDisplayTitle(
          { frontmatter: note.frontmatter, name: note.name ?? '' },
          record.taskTitle,
        ),
        previousText: undefined,
        nextText: review.executionComment,
      });
      warnings = synced.warnings;
    }

    await this.runningTaskService.removeRecords([record]);
    await this.dayStateService.touchMonth(record.date.slice(0, 7), now);

    return {
      taskId,
      title,
      instanceId: loggedId,
      date: record.date,
      startTime: payload.startTime!,
      stopTime: payload.stopTime!,
      durationSec,
      actualMinutes: Math.floor(durationSec / 60),
      executionComment: payload.executionComment,
      focusLevel: payload.focusLevel,
      energyLevel: payload.energyLevel,
      isAiTask: aiTask,
      warnings,
    };
  }

  /**
   * The note a timer runs: its shown name (the note's title, else the
   * record's file name), whether it is an AI task, and its frontmatter for
   * project-note sync. A note renamed or removed since the timer started keeps
   * the record's name; it is looked up by taskId for the AI warning and
   * project-note sync.
   */
  private async noteOf(record: RunningTaskRecord, taskId: string): Promise<{
    title: string;
    isAiTask: boolean;
    taskPath: string | null;
    name: string | null;
    frontmatter: Record<string, unknown> | null;
  }> {
    const frontmatter = await this.frontmatterService.parseFrontmatter(record.taskPath)
      .then(note => note.data)
      .catch(() => null);
    if (frontmatter) {
      return {
        title: displayTitle({ frontmatter, name: record.taskTitle }),
        isAiTask: isAiTask(frontmatter),
        taskPath: record.taskPath,
        name: taskNoteName(record.taskPath),
        frontmatter,
      };
    }
    const id = record.taskId || taskId;
    // Only for the warning and project-note sync: a folder tco cannot read must not keep a timer from stopping.
    const moved = isValidTaskId(id) ? await this.taskMutationService.findTaskByTaskId(id).catch(() => null) : null;
    return {
      title: record.taskTitle,
      isAiTask: isAiTask(moved?.frontmatter),
      taskPath: moved?.filePath ?? null,
      name: moved ? taskNoteName(moved.filePath) : null,
      frontmatter: moved?.frontmatter ?? null,
    };
  }

  /** `task` is the row's note when the caller has it; else the record's note is read. */
  private async alreadyRunning(taskId: string, record: RunningTaskRecord, task?: TaskData): Promise<StartResult> {
    const note = task ? { title: displayTitle(task), isAiTask: isAiTask(task.frontmatter) } : await this.noteOf(record, taskId);
    return {
      taskId,
      title: note.title,
      instanceId: record.instanceId ?? generateInstanceId(taskId, record.date),
      date: record.date,
      startTime: formatTimeHMS(new Date(record.startTime)),
      slotKey: record.slotKey ?? '',
      alreadyRunning: true,
      isAiTask: note.isAiTask,
    };
  }

  /** The timers of the tasks' own rows: a record whose instanceId is a duplicate of its day is left out. */
  private async withoutDuplicates(records: RunningTaskRecord[]): Promise<RunningTaskRecord[]> {
    const dates = [...new Set(records.filter(record => record.instanceId).map(record => record.date))];
    const perDate = await Promise.all(dates.map(date => this.dayStateService.loadDay(date)
      .then(day => day.duplicatedInstances.map(entry => entry.instanceId))
      // A month whose state file cannot be read names no duplicates; its timers count as the tasks' own, as before.
      .catch(() => [] as string[])));
    const duplicates = new Set(perDate.flat());
    return records.filter(record => !record.instanceId || !duplicates.has(record.instanceId));
  }

  /**
   * Write today's target_date into the note of a task started from a past day. The plugin lists a task without one
   * (not a routine) on the day its file was made, even where tco reads a createdMillis first; a rewrite (a new file
   * renamed over the note) would make that day today even if the timer then failed. So its file is kept to put back.
   * Where the file system cannot keep it, nothing is written if tco reads that day too (fileCreated); a task tco lists
   * by createdMillis keeps its day in tco, and starts as it did before notes were kept, its text alone put back.
   * All of it goes by the text that is rewritten: another writer may have changed the note since the task was found.
   */
  private async moveToToday(target: TaskInstance, taskId: string, now: Date): Promise<FrontmatterChange> {
    const path = target.task.filePath;
    const todayKey = formatDate(now);
    const keepFile = async (raw: string): Promise<KeepFile> => {
      const task = await this.taskLoaderService.readTaskText(path, raw).catch(() => undefined);
      if (task?.taskId !== taskId || task.isRoutine !== target.task.isRoutine || !this.taskLoaderService.isDueOn(task, target.date, now)) {
        throw new TcoError('conflict', `${path} changed after tco found ${taskId} on ${target.date}, and is not that day's task as it was; ` +
          `nothing was written. Look at "tco list ${target.date}" and start the task again.`);
      }
      if (task.isRoutine || task.frontmatter.target_date) return 'no';
      return task.fileCreated ? 'must' : 'if-possible';
    };
    try {
      return await this.frontmatterService.updateFrontmatter(path, { target_date: todayKey }, keepFile);
    } catch (err) {
      if (!(err instanceof FileNotKeptError)) throw err;
      throw new TcoError('io_error', `${path} has no target_date, so the plugin lists it on the day its file was made; tco could not ` +
        `keep that file (${err.message}) to put it back should the start fail, so nothing was written. Where the file system ` +
        `has no hard links, move the task to today first (tco move ${taskId} --from ${target.date} --date ${todayKey}), then start it.`);
    }
  }

  /** A task moved from a past day must not already have run or be running on today's board. */
  private async assertFreeToday(taskId: string, instanceId: string, todayKey: string, now: Date): Promise<void> {
    const rows = (await this.taskLoaderService.loadTasksForDate(todayKey, now)).filter(inst => inst.task.taskId === taskId && inst.isDuplicate !== true);
    if (rows.some(inst => inst.state === 'running')) {
      throw new TcoError('conflict', `Task ${taskId} is already running on ${todayKey}.`);
    }
    const executions = await this.executionLogService.loadExecutionsForDate(todayKey);
    if (rows.some(inst => inst.state === 'done') || executions.some(entry => entry.instanceId === instanceId)) {
      throw new TcoError('conflict', `Task ${taskId} is already done on ${todayKey}. ${runOnceMore(taskId, todayKey, todayKey)}`);
    }
  }

  /** The task's own idle row on that day (not a duplicate), or an error saying why there is none. */
  private async findStartableInstance(taskId: string, boardDate: string, now: Date): Promise<TaskInstance> {
    const instances = await this.taskLoaderService.loadTasksForDate(boardDate, now);
    const rows = instances.filter(inst => inst.task.taskId === taskId);
    const baseId = generateInstanceId(taskId, boardDate);
    const idle = rows.find(inst => inst.state === 'idle' && inst.instanceId === baseId);
    if (idle) return idle;
    const idleDuplicates = rows.filter(inst => inst.isDuplicate === true && inst.state === 'idle').map(inst => inst.instanceId);
    if (rows.some(inst => inst.state === 'done')) {
      const next = idleDuplicates.length > 0 && boardDate === formatDate(now)
        ? `Start the duplicate waiting there: tco start ${taskId} --instance ${idleDuplicates[0]}`
        : runOnceMore(taskId, boardDate, formatDate(now));
      throw new TcoError('conflict', `Task ${taskId} is already done on ${boardDate}. ${next}`);
    }
    if (rows.some(inst => inst.state === 'running' && inst.isDuplicate !== true)) {
      throw new TcoError('conflict', `Task ${taskId} is already running on ${boardDate} (started in Obsidian without a taskId in its record).`);
    }
    const duplicates = rows.filter(inst => inst.isDuplicate === true).map(inst => inst.instanceId);
    if (duplicates.length > 0) {
      throw new TcoError('ambiguous', `Task ${taskId} has only duplicates on ${boardDate}; pass --instance with one of: ${duplicates.join(', ')}.`);
    }
    const exists = await this.taskMutationService.findTaskByTaskId(taskId);
    if (exists) {
      throw new TcoError('conflict', `Task ${taskId} is not on the list for ${boardDate}. Pass --date with the day it is listed on.`);
    }
    throw new TcoError('not_found', `Task not found: ${taskId}`);
  }

  /**
   * The timer `instanceId` names, or else the task's own timer (not a
   * duplicate's), found in the plugin's order: instanceId, then taskId, then
   * taskPath; a fallback must match exactly one record.
   */
  async findRunningRecord(taskId: string, boardDate: string, instanceId?: string): Promise<RunningTaskRecord> {
    const all = await this.runningTaskService.listForDate(boardDate);
    if (instanceId !== undefined) {
      const named = all.find(record => record.instanceId === instanceId);
      // A record without a taskId (an older plugin's) is the task's when it runs the task's note.
      const ownerPath = named && !named.taskId ? (await this.taskMutationService.findTaskByTaskId(taskId))?.filePath : undefined;
      if (named && (named.taskId === taskId || (!named.taskId && named.taskPath === ownerPath))) return named;
      if (named) throw new TcoError('conflict', `${instanceId} is not a timer of ${taskId}.`);
      const other = (await this.runningTaskService.listAll()).find(record => record.instanceId === instanceId);
      throw new TcoError('conflict', other
        ? `${instanceId} of ${taskId} is not running on ${boardDate}; it is running on ${other.date}. Pass --date ${other.date}.`
        : `${instanceId} of ${taskId} is not running on ${boardDate}.`);
    }
    const baseId = generateInstanceId(taskId, boardDate);
    const exact = all.find(record => record.instanceId === baseId);
    if (exact) return exact;

    const records = await this.withoutDuplicates(all);
    const byTaskId = records.filter(record => record.taskId === taskId);
    if (byTaskId.length === 1) return byTaskId[0];
    if (byTaskId.length > 1) {
      throw new TcoError('ambiguous', `Task ${taskId} has ${byTaskId.length} running timers on ${boardDate}; stop them in Obsidian.`);
    }

    const task = await this.taskMutationService.findTaskByTaskId(taskId);
    const byPath = task ? records.filter(record => record.taskPath === task.filePath) : [];
    if (byPath.length === 1) return byPath[0];
    if (byPath.length > 1) {
      throw new TcoError('ambiguous', `Task ${taskId} has ${byPath.length} running timers on ${boardDate}; stop them in Obsidian.`);
    }
    const duplicates = all.filter(record => !records.includes(record) &&
      (record.taskId === taskId || (!record.taskId && !!task && record.taskPath === task.filePath)));
    if (duplicates.length > 0) {
      throw new TcoError('ambiguous', `Only a duplicate of ${taskId} is running on ${boardDate}; pass --instance ${duplicates.map(record => record.instanceId).join(' or ')}.`);
    }
    const elsewhere = [...new Set((await this.withoutDuplicates(await this.runningTaskService.listAll()))
      .filter(record => record.taskId === taskId || (!!task && record.taskPath === task.filePath))
      .map(record => record.date))];
    throw new TcoError('conflict', elsewhere.length > 0
      ? `Task ${taskId} is not running on ${boardDate}; it is running on ${elsewhere.join(', ')}. Pass --date ${elsewhere[0]}.`
      : `Task ${taskId} is not running on ${boardDate}.`);
  }
}

/**
 * How to run a task again the day it already ran: the plugin's "Duplicate
 * selected task", then start the duplicate. A duplicate starts on its own day
 * only, so a past day gets no such advice.
 */
function runOnceMore(taskId: string, boardDate: string, todayKey: string): string {
  if (boardDate !== todayKey) return 'A duplicate starts on its own day only, so it cannot run there again.';
  return 'To run it once more, duplicate it and start the duplicate:\n' +
    `  tco duplicate ${taskId}\n` +
    `  tco start ${taskId} --instance <instanceId printed by duplicate>`;
}
