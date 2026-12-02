import type { DayState, TaskInstance, TaskLogEntry } from '../types/index.js';
import type { ConfigService } from './ConfigService.js';
import type { ExecutionLogService } from './ExecutionLogService.js';
import type { RunningTaskService } from './RunningTaskService.js';
import type { TaskLoaderService } from './TaskLoaderService.js';
import { DayStateService } from './DayStateService.js';
import { recordedAfter } from './ExecutionLogService.js';
import { generateInstanceId } from '../utils/id.js';
import { text } from '../utils/logKeys.js';

export type ResetState = 'running' | 'done';

export interface ResetResult {
  taskId: string;
  /** The instance reset (the running one when both went back), or the idle row's when nothing did. */
  instanceId: string | null;
  date: string;
  was: ResetState | 'idle';
  resetInstances: Array<{ instanceId: string; was: ResetState }>;
}

/** What reset does to one row: drop its timer, and take its execution off the log. */
interface ResetPlan {
  row: TaskInstance;
  logged: TaskLogEntry[];
}

/**
 * Put a task back to idle on one day, the way the plugin's
 * TaskTimeController.resetTaskToIdle does, by writing the files it reads back:
 *
 * - a running row loses its record in `<log>/running-task.json`;
 * - a row with an execution in the log gets one delete line in tco's inbox
 *   (ExecutionLogService.removeTaskLogForInstanceOnDate). LogReconciler applies
 *   it by instanceId, newer recordedAt winning, whether or not the execution
 *   was already folded into the snapshot.
 *
 * Then it touches the month's `-state.json` so an open Obsidian reloads.
 */
export class TaskResetService {
  constructor(
    private readonly configService: ConfigService,
    private readonly taskLoaderService: TaskLoaderService,
    private readonly runningTaskService: RunningTaskService,
    private readonly executionLogService: ExecutionLogService,
    private readonly dayStateService: DayStateService,
  ) {}

  async reset(taskId: string, dateKey: string, now: Date, instanceId?: string): Promise<ResetResult> {
    const { instances, tasks } = await this.taskLoaderService.loadDay(dateKey, now);
    const rows = instances.filter(inst => inst.task.taskId === taskId);
    const taskPath = tasks.find(task => task.taskId === taskId)?.filePath;
    const targets = await this.pickTargets(taskId, dateKey, rows, taskPath, instanceId);

    if (targets.length === 0) {
      if (rows.length === 0 && !taskPath) throw new Error(`Task not found: ${taskId}`);
      const idle = instanceId !== undefined ? rows.find(row => row.instanceId === instanceId.trim()) : rows[0];
      return { taskId, instanceId: idle?.instanceId ?? null, date: dateKey, was: 'idle', resetInstances: [] };
    }

    // Check every row before writing anything.
    const entries = await this.executionLogService.loadExecutionsForDate(dateKey);
    const plans = targets.map(row => this.plan(taskId, dateKey, row, entries));

    const logged = plans.filter(plan => plan.logged.length > 0);
    if (logged.length > 0) {
      const deviceId = await this.configService.getOrCreateDeviceId();
      for (const { row, logged: stored } of logged) {
        const latest = stored.map(entry => text(entry.recordedAt)).sort().at(-1);
        await this.executionLogService.appendDelete(deviceId, dateKey, {
          instanceId: row.instanceId,
          taskId: row.task.taskId,
          taskPath: row.task.filePath,
        }, recordedAfter(latest, now));
      }
    }
    for (const { row } of plans.filter(plan => plan.row.state === 'running')) {
      await this.runningTaskService.remove(record => record.date === dateKey &&
        (record.instanceId ? record.instanceId === row.instanceId : record.taskPath === row.task.filePath));
    }
    await this.dayStateService.touchMonth(dateKey.slice(0, 7), now);

    const resetInstances = targets.map(row => ({ instanceId: row.instanceId, was: row.state as ResetState }));
    return { taskId, instanceId: resetInstances[0].instanceId, date: dateKey, was: resetInstances[0].was, resetInstances };
  }

  /**
   * The rows to reset: the one `--instance` names, or else the task's running
   * row and done row (one of each at most; more than that needs `--instance`).
   * Running first. A row deleted or hidden that day is not on the list, so it
   * is never reset; asking for one says to restore it first.
   */
  private async pickTargets(
    taskId: string,
    dateKey: string,
    rows: TaskInstance[],
    taskPath: string | undefined,
    instanceId: string | undefined,
  ): Promise<TaskInstance[]> {
    if (instanceId !== undefined) {
      const wanted = instanceId.trim();
      const row = rows.find(candidate => candidate.instanceId === wanted);
      if (row) return row.state === 'idle' ? [] : [row];
      await this.assertOnTheDay(taskId, dateKey, taskPath, wanted);
      throw new Error(`No instance ${wanted} of ${taskId} on ${dateKey}. ${describeCandidates(rows)}`);
    }

    const running = rows.filter(row => row.state === 'running');
    const done = rows.filter(row => row.state === 'done');
    if (running.length > 1 || done.length > 1) {
      throw new Error(`Task ${taskId} has ${running.length + done.length} runs on ${dateKey}; pass --instance with one of them. ${describeCandidates(rows)}`);
    }
    if (rows.length === 0) await this.assertOnTheDay(taskId, dateKey, taskPath, generateInstanceId(taskId, dateKey));
    return [...running, ...done];
  }

  private async assertOnTheDay(taskId: string, dateKey: string, taskPath: string | undefined, instanceId: string): Promise<void> {
    const day = await this.dayStateService.loadDay(dateKey);
    if (isTakenOff(day, taskId, taskPath, instanceId)) {
      throw new Error(`Task ${taskId} is deleted or hidden on ${dateKey}; nothing there to reset. Run "tco restore ${taskId} --date ${dateKey}" to bring it back first.`);
    }
  }

  /** The log entries the row's reset must delete; refuses what a delete line cannot reach. */
  private plan(taskId: string, dateKey: string, row: TaskInstance, entries: TaskLogEntry[]): ResetPlan {
    const logged = entries.filter(entry => text(entry.instanceId) === row.instanceId);
    if (row.state === 'done' && logged.length === 0) {
      // A legacy entry without an instanceId: the plugin's reconciler applies a delete by instanceId only.
      throw new Error(`The execution of ${taskId} on ${dateKey} has no instanceId; reset it in Obsidian.`);
    }
    if (logged.length > 1) {
      // One delete line removes the first entry with its instanceId; the other would stay.
      throw new Error(`Two executions of ${taskId} on ${dateKey} share the instanceId ${row.instanceId}; reset them in Obsidian.`);
    }
    return { row, logged };
  }
}

/** Whether the day's DayState takes the task's instance off the board (deleted, or hidden by instance or by path). */
function isTakenOff(day: DayState, taskId: string, taskPath: string | undefined, instanceId: string): boolean {
  if (DayStateService.isInstanceDeleted(day, taskPath ?? '', instanceId, taskId)) return true;
  return day.hiddenRoutines.some(entry => DayStateService.isHidden(entry) &&
    (entry.instanceId === instanceId || (!entry.instanceId && !!taskPath && entry.path === taskPath)));
}

function describeCandidates(rows: TaskInstance[]): string {
  const active = rows.filter(row => row.state !== 'idle');
  if (active.length === 0) return 'It has no running or done instance that day.';
  return `Instances: ${active.map(row => row.state === 'running'
    ? `${row.instanceId} (running since ${row.startTime ?? '?'})`
    : `${row.instanceId} (done ${row.startTime ?? '?'}-${row.stopTime ?? '?'})`).join(', ')}.`;
}
