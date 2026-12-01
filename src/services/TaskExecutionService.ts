import type { ExecutionReview, RunningTaskRecord, TaskInstance, TaskLogEntry } from '../types/index.js';
import type { ConfigService } from './ConfigService.js';
import type { DayStateService } from './DayStateService.js';
import type { ExecutionLogService } from './ExecutionLogService.js';
import type { FrontmatterService } from './FrontmatterService.js';
import type { RunningTaskService } from './RunningTaskService.js';
import type { SectionConfigService } from './SectionConfigService.js';
import type { TaskLoaderService } from './TaskLoaderService.js';
import type { TaskMutationService } from './TaskMutationService.js';
import { generateInstanceId } from '../utils/id.js';
import { calculateCrossDayDuration, formatDate, formatTimeHMS } from '../utils/date.js';

export interface StartResult {
  taskId: string;
  taskTitle: string;
  instanceId: string;
  date: string;
  startTime: string; // HH:mm:ss (local), like stop, list and the execution log
  slotKey: string;
  alreadyRunning: boolean;
}

export interface StopResult {
  taskId: string;
  taskTitle: string;
  instanceId: string;
  date: string;
  startTime: string; // HH:mm:ss
  stopTime: string; // HH:mm:ss
  durationSec: number;
  actualMinutes: number;
  executionComment?: string;
  focusLevel?: number;
  energyLevel?: number;
}

export function hasReview(review: ExecutionReview): boolean {
  return review.executionComment !== undefined || review.focusLevel !== undefined || review.energyLevel !== undefined;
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
  ) {}

  /**
   * Start `taskId` as listed on `boardDate`. The timer always runs on today's
   * board: starting a task from a past day moves it to today (target_date),
   * as the plugin's cross-day start does.
   */
  async start(taskId: string, boardDate: string, now: Date): Promise<StartResult> {
    const todayKey = formatDate(now);
    if (boardDate > todayKey) {
      throw new Error(`Cannot start a task on a future date (${boardDate}). Start it on ${todayKey} or earlier.`);
    }

    // Any date: a timer started before midnight is still running, and a second one would double-count.
    const records = await this.runningTaskService.listAll();
    const byTaskId = records.find(record => record.taskId === taskId);
    if (byTaskId) return this.alreadyRunning(taskId, byTaskId);

    const target = await this.findStartableInstance(taskId, boardDate, now);
    // An Obsidian timer whose record carries no taskId is found by its note.
    const byPath = records.find(record => !record.taskId && record.taskPath === target.task.filePath);
    if (byPath) return this.alreadyRunning(taskId, byPath);

    const instanceId = generateInstanceId(taskId, todayKey);
    const crossDay = boardDate !== todayKey;
    if (crossDay) await this.assertFreeToday(taskId, instanceId, todayKey, now);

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
      // An unquoted YAML date parses as a Date; put it back as the date string it was.
      const previous = target.task.frontmatter.target_date;
      const previousTargetDate = previous instanceof Date ? previous.toISOString().slice(0, 10) : previous;
      await this.frontmatterService.updateFrontmatter(target.task.filePath, { target_date: todayKey });
      try {
        await this.runningTaskService.add(record);
      } catch (err) {
        await this.frontmatterService.updateFrontmatter(target.task.filePath, { target_date: previousTargetDate });
        throw err;
      }
    } else {
      await this.runningTaskService.add(record);
    }
    await this.dayStateService.touchMonth(todayKey.slice(0, 7), now);

    return {
      taskId,
      taskTitle: record.taskTitle,
      instanceId,
      date: todayKey,
      startTime: formatTimeHMS(now),
      slotKey,
      alreadyRunning: false,
    };
  }

  /**
   * Stop the timer `taskId` has on `boardDate` and log the execution. A review
   * (comment, focus, energy) goes into the same inbox line, as one upsert.
   */
  async stop(taskId: string, boardDate: string, now: Date, review: ExecutionReview = {}): Promise<StopResult> {
    const record = await this.findRunningRecord(taskId, boardDate);
    const start = new Date(record.startTime);
    if (Number.isNaN(start.getTime())) {
      throw new Error(`The running record of ${taskId} has an invalid startTime: "${record.startTime}"`);
    }

    const durationSec = Math.floor(calculateCrossDayDuration(start, now) / 1000);
    const deviceId = await this.configService.getOrCreateDeviceId();
    const instanceId = record.instanceId ?? generateInstanceId(taskId, record.date);
    const payload: TaskLogEntry = {
      taskTitle: record.taskTitle,
      taskPath: record.taskPath,
      taskId: record.taskId ?? taskId,
      instanceId,
      slotKey: record.slotKey,
      startTime: formatTimeHMS(start),
      stopTime: formatTimeHMS(now),
      durationSec,
      deviceId,
      ...(hasReview(review) ? { ...review, isCompleted: true } : {}),
    };

    // Log first, then drop the timer: if tco dies in between, the timer is
    // still there and a second stop rewrites the same instanceId (an upsert)
    // instead of losing the execution.
    await this.executionLogService.appendUpsert(deviceId, formatDate(start), payload, now);
    await this.runningTaskService.remove(candidate =>
      candidate.date === record.date &&
      candidate.startTime === record.startTime &&
      candidate.taskPath === record.taskPath &&
      candidate.instanceId === record.instanceId,
    );
    await this.dayStateService.touchMonth(record.date.slice(0, 7), now);

    return {
      taskId,
      taskTitle: record.taskTitle,
      instanceId,
      date: record.date,
      startTime: payload.startTime!,
      stopTime: payload.stopTime!,
      durationSec,
      actualMinutes: Math.floor(durationSec / 60),
      executionComment: payload.executionComment,
      focusLevel: payload.focusLevel,
      energyLevel: payload.energyLevel,
    };
  }

  private alreadyRunning(taskId: string, record: RunningTaskRecord): StartResult {
    return {
      taskId,
      taskTitle: record.taskTitle,
      instanceId: record.instanceId ?? generateInstanceId(taskId, record.date),
      date: record.date,
      startTime: formatTimeHMS(new Date(record.startTime)),
      slotKey: record.slotKey ?? '',
      alreadyRunning: true,
    };
  }

  /** A task moved from a past day must not already have run or be running on today's board. */
  private async assertFreeToday(taskId: string, instanceId: string, todayKey: string, now: Date): Promise<void> {
    const rows = (await this.taskLoaderService.loadTasksForDate(todayKey, now)).filter(inst => inst.task.taskId === taskId);
    if (rows.some(inst => inst.state === 'running')) {
      throw new Error(`Task ${taskId} is already running on ${todayKey}.`);
    }
    const executions = await this.executionLogService.loadExecutionsForDate(todayKey);
    if (rows.some(inst => inst.state === 'done') || executions.some(entry => entry.instanceId === instanceId)) {
      throw new Error(`Task ${taskId} is already done on ${todayKey}. Starting it again the same day is not supported yet. To run it once more, use "tco duplicate" (coming in a later release).`);
    }
  }

  /** The task's own idle row on that day (not a duplicate), or an error saying why there is none. */
  private async findStartableInstance(taskId: string, boardDate: string, now: Date): Promise<TaskInstance> {
    const instances = await this.taskLoaderService.loadTasksForDate(boardDate, now);
    const rows = instances.filter(inst => inst.task.taskId === taskId);
    const baseId = generateInstanceId(taskId, boardDate);
    const idle = rows.find(inst => inst.state === 'idle' && inst.instanceId === baseId);
    if (idle) return idle;
    if (rows.some(inst => inst.state === 'done')) {
      throw new Error(`Task ${taskId} is already done on ${boardDate}. Starting it again the same day is not supported yet. To run it once more, use "tco duplicate" (coming in a later release).`);
    }
    if (rows.some(inst => inst.state === 'running')) {
      throw new Error(`Task ${taskId} is already running on ${boardDate} (started in Obsidian without a taskId in its record).`);
    }
    const exists = await this.taskMutationService.findTaskByTaskId(taskId);
    throw new Error(exists
      ? `Task ${taskId} is not on the list for ${boardDate}. Pass --date with the day it is listed on.`
      : `Task not found: ${taskId}`);
  }

  /** Plugin order: instanceId, then taskId, then taskPath; a fallback must match exactly one record. */
  async findRunningRecord(taskId: string, boardDate: string): Promise<RunningTaskRecord> {
    const records = await this.runningTaskService.listForDate(boardDate);
    const baseId = generateInstanceId(taskId, boardDate);
    const exact = records.find(record => record.instanceId === baseId);
    if (exact) return exact;

    const byTaskId = records.filter(record => record.taskId === taskId);
    if (byTaskId.length === 1) return byTaskId[0];
    if (byTaskId.length > 1) {
      throw new Error(`Task ${taskId} has ${byTaskId.length} running timers on ${boardDate}; stop them in Obsidian.`);
    }

    const task = await this.taskMutationService.findTaskByTaskId(taskId);
    const byPath = task ? records.filter(record => record.taskPath === task.filePath) : [];
    if (byPath.length === 1) return byPath[0];
    if (byPath.length > 1) {
      throw new Error(`Task ${taskId} has ${byPath.length} running timers on ${boardDate}; stop them in Obsidian.`);
    }
    const elsewhere = [...new Set((await this.runningTaskService.listAll())
      .filter(record => record.taskId === taskId || (!!task && record.taskPath === task.filePath))
      .map(record => record.date))];
    throw new Error(elsewhere.length > 0
      ? `Task ${taskId} is not running on ${boardDate}; it is running on ${elsewhere.join(', ')}. Pass --date ${elsewhere[0]}.`
      : `Task ${taskId} is not running on ${boardDate}.`);
  }
}
