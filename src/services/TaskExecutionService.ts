import { posix } from 'node:path';
import type { ExecutionReview, RunningTaskRecord, TaskData, TaskInstance, TaskLogEntry } from '../types/index.js';
import type { ConfigService } from './ConfigService.js';
import type { DayStateService } from './DayStateService.js';
import type { ExecutionLogService } from './ExecutionLogService.js';
import type { FrontmatterService } from './FrontmatterService.js';
import type { PastDayStart } from './pastDayStart.js';
import { missingRecordedId, movedCommentNote } from './movedCommentNote.js';
import { canBeOf, isAnothersPlace } from './notesOfRecords.js';
import type { FindRunning, RunningTaskService } from './RunningTaskService.js';
import { refuseUndecidedRun } from './runsOfTasks.js';
import type { SectionConfigService } from './SectionConfigService.js';
import type { TaskLoaderService } from './TaskLoaderService.js';
import type { TaskMutationService } from './TaskMutationService.js';
import {
  resolveTaskDisplayTitle,
  type ProjectNoteSyncService,
  type ProjectNoteSyncWarning,
} from './ProjectNoteSyncService.js';
import { StopReceiptConflict } from './stopCommentReceipt.js';
import { isNoteChanged } from './VaultService.js';
import { generateInstanceId } from '../utils/id.js';
import { computeExecutionInstanceKey, text } from '../utils/logKeys.js';
import { displayTitle, taskNoteName } from '../utils/taskTitle.js';
import { hasReview } from '../utils/review.js';
import { calculateCrossDayDuration, formatDate, formatTimeHMS } from '../utils/date.js';
import { AI_TASK_STOP_WARNING, AiTaskStartRefused, isAiTask } from '../utils/aiTask.js';
import { isValidDayKey, isValidTaskId } from '../utils/security.js';
import { classifyError, TcoError } from '../utils/tcoError.js';
import { isUnparsed, UNPARSED } from '../utils/unreadable.js';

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
  aiWarning?: string;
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
    private readonly pastDayStart: PastDayStart,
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
   *
   * A log that cannot be read is an error (`strictLog`): a run it has done would start again under the same
   * instanceId, and its stop would write over that run.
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
    const allRecords = await this.runningTaskService.listAll();
    const byTaskId = await this.ownTimerFrom(allRecords.filter(record => record.taskId === taskId), taskId);
    if (byTaskId) return await this.alreadyRunning(taskId, byTaskId);

    const target = await this.findStartableInstance(taskId, boardDate, now);
    // An Obsidian timer whose record carries no taskId is found by its note.
    const byPath = await this.ownTimerFrom(
      allRecords.filter(record => !record.taskId && record.taskPath === target.task.filePath),
      taskId,
    );
    if (byPath) return await this.alreadyRunning(taskId, byPath, target.task);

    const newInstanceId = generateInstanceId(taskId, todayKey);
    const crossDay = boardDate !== todayKey;
    if (crossDay) await this.assertFreeToday(taskId, newInstanceId, boardDate, todayKey, now);
    return this.startRow(target, taskId, newInstanceId, crossDay, now, timerOnly);
  }

  /**
   * Start a duplicate's own row (`tco duplicate`). It runs on its own day only:
   * the plugin moves the note of a task started from a past day, never a duplicate's.
   */
  private async startDuplicate(
    taskId: string, boardDate: string, now: Date, instanceId: string, timerOnly: boolean,
  ): Promise<StartResult> {
    const findRow = async (strictLog: boolean): Promise<TaskInstance & { hasNoPlace: boolean; waiting?: string } | undefined> => {
      const { instances, tasks } = await this.taskLoaderService.loadDay(boardDate, now, { strictLog });
      const own = instances.filter(inst => inst.task.taskId === taskId);
      const row = own.find(inst => inst.instanceId === instanceId);
      return row && { ...row, hasNoPlace: isAnothersPlace(row.task.filePath, taskId, tasks), waiting: waitingDuplicate(own) };
    };
    // Whether to start a row goes by the log; one that runs already is answered without it.
    const target = await findRow(true).catch(async (err: unknown) => {
      const shown = await findRow(false);
      if (shown?.state === 'running') return shown;
      throw err;
    });
    if (!target) {
      throw new TcoError('not_found', `Task ${taskId} has no row ${instanceId} on ${boardDate}. See the instanceId of each row in "tco list ${boardDate} --json".`);
    }
    if (target.state === 'done') {
      throw new TcoError('conflict', `${instanceId} of ${taskId} is already done on ${boardDate}. ${runOnceMore(taskId, boardDate, formatDate(now), target)}`);
    }
    if (target.state !== 'idle') {
      const running = (await this.runningTaskService.listForDate(boardDate)).find(record => record.instanceId === instanceId);
      if (running) return await this.alreadyRunning(taskId, running, target.task);
      throw new TcoError('conflict', `${instanceId} of ${taskId} is already running on ${boardDate}.`);
    }
    if (boardDate !== formatDate(now)) {
      throw new TcoError('invalid_argument', `${instanceId} is a row of ${boardDate}; a duplicate starts on its own day only. Duplicate the task on today's list instead.`);
    }
    if (target.hasNoPlace) {
      throw new TcoError('not_found', `Task not found: ${taskId}. Another task's note is now at the path of ${instanceId} (${target.task.filePath}).`);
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
    // A start from a past day rewrites the note, so it goes by the note as it is now, not as the list read it.
    const checked = crossDay ? await this.pastDayStart.check(target, taskId, now) : undefined;
    const { task, slotKey: plannedSlotKey } = checked ?? target;
    const aiTask = isAiTask(task.frontmatter);
    if (aiTask && !timerOnly) throw new AiTaskStartRefused(displayTitle(task));
    const todayKey = formatDate(now);
    const move = checked && await this.pastDayStart.planMove(checked, todayKey);

    const slotKey = this.sectionConfig.getCurrentTimeSlot(now);
    const record: RunningTaskRecord = {
      date: todayKey,
      taskTitle: task.name,
      taskPath: task.filePath,
      startTime: now.toISOString(),
      slotKey,
      ...(plannedSlotKey !== slotKey ? { originalSlotKey: plannedSlotKey } : {}),
      instanceId,
      isRoutine: task.isRoutine === true,
      taskId,
    };
    const findRunning = this.timerOfRow(taskId, instanceId, todayKey, task);
    const running = await this.runningTaskService.add(record, findRunning);
    if (running) return await this.alreadyRunning(taskId, running, running.taskId ? undefined : task);
    if (move) await this.pastDayStart.move(move, this.executionLogService, record, target.date, now, findRunning);
    await this.dayStateService.touchMonth(todayKey.slice(0, 7), now);

    return {
      taskId,
      title: displayTitle(task),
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
    const ownId = generateInstanceId(taskId, record.date);
    const loggedId = record.instanceId ?? ownId;
    const startDateKey = formatDate(start);
    const moved = loggedId !== ownId && await this.isMovedOwnTimer(record, taskId, start);
    const entries = loggedId === ownId
      ? await this.executionLogService.loadExecutionsForDate(startDateKey)
      : await this.executionLogService.loadExecutionsForStop(startDateKey, moved || await this.isOwnDuplicate(record, taskId));
    if (entries.some(entry => {
      if (computeExecutionInstanceKey(entry) !== text(loggedId)) return false;
      if (moved) return entry.taskId !== taskId || entry.startTime !== formatTimeHMS(start);
      return !canBeOf(entry, { taskId });
    })) {
      throw new TcoError('conflict', `Another ${moved ? 'run' : 'task'} on ${startDateKey} has instanceId ${loggedId}. The timer and the log are unchanged. Check "tco log ${startDateKey}" and "tco today" before correcting them in Obsidian.`);
    }
    const deviceId = await this.configService.getOrCreateDeviceId();
    const note = await this.noteOf(record, taskId, 'stop');
    const { title, isAiTask: aiTask } = note;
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
    // not running. A project note that kept changing is told only once the timer
    // is out: the comment is saved, and a retry would log the run a second time.
    await this.executionLogService.appendUpsert(deviceId, startDateKey, payload, now);

    const timer = {
      logFolder: posix.dirname(this.runningTaskService.dataPath),
      taskId,
      instanceId: loggedId,
      startTime: record.startTime,
    };
    const logged = 'The run is in the execution log already, with any comment.';
    const saved = 'The run is saved in the execution log with any comment and levels';
    const timerLeft = `${saved}, but tco did not stop its timer.`;
    // An id the plugin made holds the note's path: outside the command, spaces in it do no harm.
    const stopAgain = `${timerLeft} Once that is put right, run "tco stop ${taskId} --date ${record.date}${record.instanceId ? ' --instance <instanceId>' : ''}"` +
      ' with the same --comment, --focus and --energy, or the run may lose them. The run then ends at the time of that command.' +
      (record.instanceId ? ` instanceId: ${record.instanceId}` : '');
    const aiWarning = note.missingId
      ? 'If this was an AI task, its run may still be active. Check the terminal in Obsidian and stop it with ■ or the tab’s ×.'
      : aiTask ? AI_TASK_STOP_WARNING : undefined;
    const aiGoesOn = aiWarning ? ` ${aiWarning}` : '';
    const notThere = 'The project note does not have the comment, for it kept changing while tco was copying it there.';
    let warnings: ProjectNoteSyncWarning[] = [];
    let notCopied: unknown;
    if (review.executionComment?.trim() && note.uncertain) {
      warnings = [this.projectNoteSyncService.uncertainProject(record.taskPath, 'stop')];
    } else if (review.executionComment?.trim() && note.taskPath && note.frontmatter) {
      const synced = await this.projectNoteSyncService.syncExecutionComment({
        timer,
        taskPath: note.taskPath,
        frontmatter: note.frontmatter,
        dateKey: startDateKey,
        taskTitle: resolveTaskDisplayTitle(
          { frontmatter: note.frontmatter, name: note.name ?? '' },
          record.taskTitle,
        ),
        previousText: undefined,
        nextText: review.executionComment,
        saved: 'The run is saved in the execution log with its comment and any levels, and its timer is stopped: do not run the command again. ' +
          `Only the project note does not have the comment: add it there by hand.${aiGoesOn}`,
        savedOtherwise: err => err instanceof StopReceiptConflict
          ? `${timerLeft} Do not run the same command again, for it would most likely stop here too. ` +
          '"tco skills get tco" says how to end the run from there.'
          : stopAgain,
      }).catch((err: unknown) => {
        if (!isNoteChanged(err)) throw err;
        notCopied = err;
        return { warnings };
      });
      warnings = synced.warnings;
    }

    try {
      await this.runningTaskService.removeRecords([record], ` ${logged}`).catch((err: unknown) => {
        if (classifyError(err).message.includes(logged)) throw err;
        this.projectNoteSyncService.failAfterSaving(err, `${notCopied ? `${notThere} ` : ''}${stopAgain}`);
      });
      const notification = await this.dayStateService.touchMonth(record.date.slice(0, 7), now)
        .catch((err: unknown) => this.projectNoteSyncService.failAfterSaving(err, `${saved}, and its timer is stopped: do not run the command again.${aiGoesOn}`))
        .then(() => null, (error: unknown) => ({ error }));
      try {
        await this.projectNoteSyncService.clearStopReceipt(timer);
      } catch (cleanup) {
        if (!notification) this.projectNoteSyncService.failAfterSaving(cleanup, `${saved}.${aiGoesOn}`);
        const { code, message, details } = classifyError(notification.error);
        throw new TcoError(code, `${message} ${classifyError(cleanup).message}`, { details });
      }
      if (notification) throw notification.error;
    } catch (err) {
      const { code, message, details } = classifyError(err);
      if (!notCopied || message.includes(notThere)) throw err;
      throw new TcoError(code, `${message} ${notThere}`, { details });
    }
    if (notCopied) throw notCopied;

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
      aiWarning,
      warnings,
    };
  }

  /** TaskChute moves a running row to another board but keeps the id issued on its start day. */
  private async isMovedOwnTimer(record: RunningTaskRecord, taskId: string, start: Date): Promise<boolean> {
    const day = formatDate(start);
    if (record.taskId !== taskId || !isValidTaskId(taskId) || record.startTime !== start.toISOString() ||
      !isValidDayKey(day) || record.instanceId !== generateInstanceId(taskId, day)) return false;

    // A timer on another board could still claim the same log row on the start day.
    const matches = (await this.runningTaskService.listAll()).filter(timer => timer.instanceId === record.instanceId);
    const [current] = matches;
    if (matches.length !== 1 || current.taskId !== taskId || current.date !== record.date ||
      current.startTime !== record.startTime || current.taskPath !== record.taskPath) {
      throw new TcoError('conflict', `Cannot identify a single timer for ${record.instanceId} on ${record.date}. Check the timers in Obsidian.`);
    }
    return true;
  }

  /** Match the full id issued by tco against the duplicate registered on the timer's day. */
  private async isOwnDuplicate({ taskId: owner, date, instanceId }: RunningTaskRecord, taskId: string): Promise<boolean> {
    if (owner !== taskId || typeof instanceId !== 'string' || !instanceId.startsWith(`${taskId}_`)) return false;
    // Moving a duplicate changes its registration day but preserves the issued id.
    const issued = instanceId.slice(taskId.length + 1, taskId.length + 11);
    if (!isValidDayKey(issued)) return false;
    const day = await this.dayStateService.loadDay(date).catch(() => null);
    const matches = day?.duplicatedInstances.filter(entry => entry.instanceId === instanceId);
    if (matches?.length !== 1) return false;
    const { originalTaskId, createdMillis } = matches[0];
    if (originalTaskId !== taskId || typeof createdMillis !== 'number' || !Number.isSafeInteger(createdMillis)) return false;
    return instanceId.slice(0, -8) === `${taskId}_${issued}_dup-${createdMillis.toString(36)}-` && /^[0-9a-f]{8}$/u.test(instanceId.slice(-8));
  }

  /**
   * The note a timer runs: its shown name (the note's title, else the
   * record's file name), whether it is an AI task, and its frontmatter for
   * project-note sync. A note renamed or removed since the timer started keeps
   * the record's name; it is looked up by taskId for the AI warning and
   * project-note sync. One that does not parse is still the timer's note: only
   * the AI warning goes by another with the taskId, and no comment is copied.
   */
  private async noteOf(record: RunningTaskRecord, taskId: string, use: 'display' | 'stop' = 'display'): Promise<{
    title: string;
    isAiTask: boolean;
    taskPath: string | null;
    name: string | null;
    frontmatter: Record<string, unknown> | null;
    uncertain?: boolean;
    missingId?: boolean;
  }> {
    const frontmatter = await this.frontmatterService.parseFrontmatter(record.taskPath)
      .then(note => note.data)
      .catch((err: unknown) => (isUnparsed(err) ? UNPARSED : null));
    const withoutId = frontmatter && missingRecordedId(record, frontmatter) ? frontmatter : undefined;
    if (frontmatter && frontmatter !== UNPARSED && (use === 'display' || (!withoutId && canBeOf(record, { taskId: text(frontmatter.taskId) })))) {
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
    const found = use === 'stop' && frontmatter !== UNPARSED ? await movedCommentNote(this.taskLoaderService, id, withoutId) : null;
    const moved = found === 'uncertain' ? null : found;
    const forWarning = !withoutId && !moved && isValidTaskId(id)
      ? await this.taskMutationService.findTaskByTaskId(id).catch(() => null)
      : moved;
    return {
      title: withoutId ? resolveTaskDisplayTitle(null, record.taskTitle) : record.taskTitle,
      isAiTask: isAiTask(forWarning?.frontmatter),
      missingId: !!withoutId,
      uncertain: found === 'uncertain',
      taskPath: moved?.filePath ?? null,
      name: moved ? taskNoteName(moved.filePath) : null,
      frontmatter: moved?.frontmatter ?? null,
      ...(frontmatter === UNPARSED && { taskPath: record.taskPath, frontmatter }),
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

  /**
   * Finds the timer that a row of `dateKey` runs already among the timers as they are by then, as startTimer does for
   * the task's own row (`task` is its note) and startDuplicate for a duplicate's.
   */
  private timerOfRow(taskId: string, instanceId: string, dateKey: string, task: TaskData): FindRunning {
    if (instanceId !== generateInstanceId(taskId, dateKey)) return async records => records.find(record => record.instanceId === instanceId);
    return async records => {
      const candidates = records.filter(record => ownTimer([record], taskId, task));
      if (candidates.length === 0) return undefined;
      const knownOwn = candidates.find(record => isOwnNonDuplicateRecord(record, taskId));
      if (knownOwn) return knownOwn;
      // From the disk, not as cached: a timer saved since may be of a duplicate made since.
      this.dayStateService.clearCache();
      return ownTimer(await this.withoutDuplicates(candidates, { strict: true }), taskId, task);
    };
  }

  /**
   * The task's own timer among records already known to match it (by taskId or note path). A record without an
   * instanceId or with `<taskId>::<date>` is unmistakably the task's own; any other needs its day's state file to rule
   * out a duplicate, and throws io_error when that file cannot be read.
   */
  private async ownTimerFrom(candidates: RunningTaskRecord[], taskId: string): Promise<RunningTaskRecord | undefined> {
    if (candidates.length === 0) return undefined;
    const knownOwn = candidates.find(record => isOwnNonDuplicateRecord(record, taskId));
    if (knownOwn) return knownOwn;
    const own = await this.withoutDuplicates(candidates, { strict: true });
    return own[0];
  }

  /**
   * The timers of the tasks' own rows: a record whose instanceId is a duplicate's is left out. The duplicates are those
   * of the day each record is on and, for a record neither they nor its own instanceId tell apart, those of every month.
   * A month whose state file cannot be read names no duplicates, and its timers count as the tasks' own, unless
   * `strict`: then it throws when one of `records` is on that day.
   */
  private async withoutDuplicates(records: RunningTaskRecord[], { strict = false } = {}): Promise<RunningTaskRecord[]> {
    const dates = new Set(records.filter(record => record.instanceId).map(record => record.date));
    const perDate = await Promise.all([...dates].map(date => this.dayStateService.loadDay(date)
      .then(day => day.duplicatedInstances.map(entry => entry.instanceId))
      .catch((err: unknown): string[] => {
        if (strict) throw err;
        return [];
      })));
    const onTheirDays = new Set(perDate.flat());
    const left = records.filter(record => !record.instanceId || !onTheirDays.has(record.instanceId));
    if (left.every(record => isOwnNonDuplicateRecord(record, record.taskId ?? ''))) return left;
    const anywhere = await this.dayStateService.duplicateIdsOfAllMonths();
    return left.filter(record => !record.instanceId || !anywhere.has(record.instanceId));
  }

  /** A task moved from a past day, `boardDate`, must not already have run or be running on today's board. */
  private async assertFreeToday(taskId: string, instanceId: string, boardDate: string, todayKey: string, now: Date): Promise<void> {
    const { instances, executions, undecided } = await this.taskLoaderService.loadDay(todayKey, now, { strictLog: true });
    const own = instances.filter(inst => inst.task.taskId === taskId);
    const undecidedIds = new Set(undecided.map(run => run.instanceId));
    const decidedOwn = own.filter(inst => !undecidedIds.has(inst.instanceId));
    const advice = { movedFrom: decidedOwn.length > 0 ? undefined : boardDate, waiting: waitingDuplicate(own) };
    const rows = own.filter(inst => inst.isDuplicate !== true);
    if (rows.some(inst => inst.state === 'running')) {
      throw new TcoError('conflict', `Task ${taskId} is already running on ${todayKey}.`);
    }
    refuseUndecidedRun(undecided, taskId, todayKey, maybeDoneAlready(taskId, todayKey, todayKey, advice));
    if (rows.some(inst => inst.state === 'done') || executions.some(entry => entry.instanceId === instanceId)) {
      throw new TcoError('conflict', `Task ${taskId} is already done on ${todayKey}. ${runOnceMore(taskId, todayKey, todayKey, advice)}`);
    }
  }

  /** The task's own idle row on that day (not a duplicate), or an error saying why there is none. */
  private async findStartableInstance(taskId: string, boardDate: string, now: Date): Promise<TaskInstance> {
    const { instances, executions, undecided } = await this.taskLoaderService.loadDay(boardDate, now, { strictLog: true });
    const rows = instances.filter(inst => inst.task.taskId === taskId);
    const isRunning = rows.some(inst => inst.state === 'running' && inst.isDuplicate !== true);
    const waiting = waitingDuplicate(rows);
    // Without a row, or with a running one, there is nothing to start, whichever task the run is of: the errors below say so.
    if (rows.length > 0 && !isRunning) refuseUndecidedRun(undecided, taskId, boardDate, maybeDoneAlready(taskId, boardDate, formatDate(now), { waiting }));
    const baseId = generateInstanceId(taskId, boardDate);
    const idle = rows.find(inst => inst.state === 'idle' && inst.instanceId === baseId);
    // A note renamed since its run has an idle row beside the done one; a timer under the run's instanceId would replace the run in the log.
    const timerId = generateInstanceId(taskId, formatDate(now));
    if (idle && !executions.some(entry => entry.instanceId === timerId)) return idle;
    if (idle || rows.some(inst => inst.state === 'done')) {
      throw new TcoError('conflict', `Task ${taskId} is already done on ${boardDate}. ${runOnceMore(taskId, boardDate, formatDate(now), { waiting })}`);
    }
    if (isRunning) {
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

    const allByTaskId = all.filter(record => record.taskId === taskId);
    const byTaskId = await this.filterNonDuplicatesForStop(taskId, boardDate, allByTaskId, all);
    if (byTaskId.length === 1) return byTaskId[0];
    if (byTaskId.length > 1) {
      throw new TcoError('ambiguous', `Task ${taskId} has ${byTaskId.length} running timers on ${boardDate}; stop them in Obsidian.`);
    }

    const task = await this.taskMutationService.findTaskByTaskId(taskId);
    const allByPath = task ? all.filter(record => !record.taskId && record.taskPath === task.filePath) : [];
    const byPath = await this.filterNonDuplicatesForStop(taskId, boardDate, allByPath, all, allByTaskId);
    if (byPath.length === 1) return byPath[0];
    if (byPath.length > 1) {
      throw new TcoError('ambiguous', `Task ${taskId} has ${byPath.length} running timers on ${boardDate}; stop them in Obsidian.`);
    }

    const duplicates = [
      ...allByTaskId.filter(record => !byTaskId.includes(record)),
      ...allByPath.filter(record => !byPath.includes(record)),
    ];
    if (duplicates.length > 0) {
      throw new TcoError('ambiguous', `Only a duplicate of ${taskId} is running on ${boardDate}; pass --instance ${duplicates.map(record => record.instanceId).join(' or ')}.`);
    }
    const otherDateCandidates = (await this.runningTaskService.listAll())
      .filter(record => record.date !== boardDate && (record.taskId === taskId || (!record.taskId && !!task && record.taskPath === task.filePath)));
    const elsewhere = [...new Set((await this.withoutDuplicates(otherDateCandidates)).map(record => record.date))];
    throw new TcoError('conflict', elsewhere.length > 0
      ? `Task ${taskId} is not running on ${boardDate}; it is running on ${elsewhere.join(', ')}. Pass --date ${elsewhere[0]}.`
      : `Task ${taskId} is not running on ${boardDate}.`);
  }

  /**
   * Filter duplicates from candidate timers on `boardDate` for `findRunningRecord`. When any candidate needs the day
   * state file to tell whether it is a duplicate and that file cannot be read, refuses with io_error naming every
   * candidate's display title, instanceId, and startTime.
   */
  private async filterNonDuplicatesForStop(
    taskId: string,
    boardDate: string,
    candidates: RunningTaskRecord[],
    allOnDate: RunningTaskRecord[],
    extraCandidates: RunningTaskRecord[] = [],
  ): Promise<RunningTaskRecord[]> {
    if (!candidates.some(record => !isOwnNonDuplicateRecord(record, taskId))) return candidates;
    try {
      return await this.withoutDuplicates(candidates, { strict: true });
    } catch (err) {
      const combined = [...extraCandidates, ...candidates];
      if (extraCandidates.length === 0) {
        const task = await this.taskMutationService.findTaskByTaskId(taskId).catch(() => null);
        if (task) {
          for (const record of allOnDate) {
            if (!record.taskId && record.taskPath === task.filePath && !combined.includes(record)) {
              combined.push(record);
            }
          }
        }
      }
      throw await this.cannotTellDuplicateError(taskId, boardDate, combined, err);
    }
  }

  private async cannotTellDuplicateError(
    taskId: string,
    boardDate: string,
    candidates: RunningTaskRecord[],
    err: unknown,
  ): Promise<TcoError> {
    const described = await Promise.all(candidates.map(async record => {
      const { title } = await this.noteOf(record, taskId);
      const started = new Date(record.startTime);
      const startLabel = Number.isNaN(started.getTime())
        ? record.startTime
        : (formatDate(started) === record.date ? formatTimeHMS(started) : `${formatDate(started)} ${formatTimeHMS(started)}`);
      const idPart = record.instanceId ? `instance ${record.instanceId}` : 'no instanceId';
      return `"${title}" (${idPart}, started ${startLabel})`;
    }));
    const reason = (err instanceof Error ? err.message : String(err)).replace(/\.$/u, '');
    return new TcoError(
      'io_error',
      `Cannot tell whether a running timer of ${taskId} on ${boardDate} is a duplicate because the day state file could not be read: ${reason}. ` +
      `Running: ${described.join(', ')}. Pass --instance <instanceId> to pick a specific timer, or fix the day state file.`,
    );
  }
}

/** Whether a record is unmistakably the task's own non-duplicate timer from its instanceId alone. */
function isOwnNonDuplicateRecord(record: RunningTaskRecord, taskId: string): boolean {
  return !record.instanceId || record.instanceId === generateInstanceId(taskId, record.date);
}

/**
 * The timer of the task, on any date, among those that are no duplicate's; given its note, also one whose record
 * carries no taskId (Obsidian's) and names that note.
 */
function ownTimer(records: RunningTaskRecord[], taskId: string, task?: TaskData): RunningTaskRecord | undefined {
  return records.find(record => record.taskId === taskId) ??
    (task && records.find(record => !record.taskId && record.taskPath === task.filePath));
}

/** What is there already for running a task once more: the idle duplicate on the list, or the other day the task is still on. */
interface OnceMore { waiting?: string; movedFrom?: string }

const waitingDuplicate = (rows: readonly TaskInstance[]): string | undefined =>
  rows.find(inst => inst.isDuplicate === true && inst.state === 'idle')?.instanceId;

const maybeDoneAlready = (taskId: string, boardDate: string, todayKey: string, there: OnceMore): string =>
  `If it is of ${taskId}, that one is already done. ` + (boardDate === todayKey
    ? runOnceMore(taskId, boardDate, todayKey, there)
    : `To run it today, move it to today and start it there:\n  tco move ${taskId} --from ${boardDate} --date ${todayKey}\n  tco start ${taskId}`);

/**
 * How to run a task again the day it already ran: the plugin's "Duplicate
 * selected task", then start the duplicate. A duplicate starts on its own day
 * only, so a past day gets no such advice. Only a task on the day's list can be
 * duplicated, so one that is still on another day, `movedFrom`, is moved there first.
 */
function runOnceMore(taskId: string, boardDate: string, todayKey: string, { waiting, movedFrom }: OnceMore = {}): string {
  if (boardDate !== todayKey) return 'A duplicate starts on its own day only, so it cannot run there again.';
  if (waiting) return `Start the duplicate waiting there: tco start ${taskId} --instance ${waiting}`;
  return `To run it once more, ${movedFrom ? 'move it to today, ' : ''}duplicate it and start the duplicate:\n` +
    (movedFrom ? `  tco move ${taskId} --from ${movedFrom} --date ${todayKey}\n` : '') +
    `  tco duplicate ${taskId}\n` +
    `  tco start ${taskId} --instance <instanceId printed by duplicate>`;
}
