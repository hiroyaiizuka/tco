import type { RunningTaskRecord, TaskInstance, TaskLogEntry } from '../types/index.js';
import type { ConfigService } from './ConfigService.js';
import { DayStateService } from './DayStateService.js';
import type { ExecutionLogService } from './ExecutionLogService.js';
import type { RunningTaskService } from './RunningTaskService.js';
import type { TaskLoaderService } from './TaskLoaderService.js';
import { entryOfRow, recordedAfter } from './ExecutionLogService.js';
import { refuseUndecidedRun } from './runsOfTasks.js';
import { isInstanceVisible } from './TaskStateService.js';
import { stopFirst } from './TaskMutationService.js';
import { generateInstanceId, isOwnRowId } from '../utils/id.js';
import { text } from '../utils/logKeys.js';
import { classifyError, TcoError } from '../utils/tcoError.js';

export type ResetState = 'running' | 'done';

export interface ResetResult {
  taskId: string;
  /** The instance reset (the running one when both went back), or the idle row's when nothing did. */
  instanceId: string | null;
  date: string;
  was: ResetState | 'idle';
  resetInstances: Array<{ instanceId: string; was: ResetState }>;
}

/** Everything one row's reset writes, worked out before anything is written. */
interface ResetPlan {
  row: TaskInstance;
  /** The records in running-task.json that show as this row. */
  timers: RunningTaskRecord[];
  /** The recordedAt of the delete line, when the row has an execution in the log. */
  deleteAt?: Date;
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

  /** `isRunning`: the task was named by `running`, which goes by the timer. */
  async reset(taskId: string, dateKey: string, now: Date, rawInstanceId?: string, isRunning = false): Promise<ResetResult> {
    const instanceId = rawInstanceId?.trim();
    const { instances, tasks, executions, undecided } = await this.taskLoaderService.loadDay(dateKey, now, { strictLog: true });
    refuseUndecidedRun(undecided, taskId, dateKey, 'Reset it in Obsidian. --instance names another run of the task.', instanceId);
    const rows = instances.filter(inst => inst.task.taskId === taskId);
    const taskPath = tasks.find(task => task.taskId === taskId)?.filePath;
    const targets = await this.pickTargets(taskId, dateKey, rows, taskPath, instanceId);

    if (targets.length === 0) {
      if (rows.length === 0 && !taskPath) throw new TcoError('not_found', `Task not found: ${taskId}`);
      // An instance named on this day is answered for this day.
      if (instanceId === undefined) await this.assertNotRunningElsewhere(taskId, dateKey, taskPath);
      const idle = instanceId !== undefined
        ? rows.find(row => row.instanceId === instanceId)
        : rows.find(row => row.isDuplicate !== true) ?? rows[0];
      return { taskId, instanceId: idle?.instanceId ?? null, date: dateKey, was: 'idle', resetInstances: [] };
    }

    const then = instanceId !== undefined ? 'nothing is left to reset under that instanceId' : isRunning ? 'nothing is left to reset as "running"' : 'reset it again';
    await this.refuseTimerOfOther(taskId, dateKey, targets, executions, then);
    const plans = targets.map(row => planReset(taskId, dateKey, row, executions, now));

    const deletes = plans.filter(plan => plan.deleteAt);
    if (deletes.length > 0) {
      const deviceId = await this.configService.getOrCreateDeviceId();
      for (const { row, deleteAt } of deletes) {
        await this.executionLogService.appendDelete(deviceId, dateKey, {
          instanceId: row.instanceId,
          taskId: row.task.taskId,
          taskPath: row.task.filePath,
        }, deleteAt!);
      }
    }
    const timers = plans.flatMap(plan => plan.timers);
    if (timers.length > 0) {
      await this.runningTaskService.removeRecords(timers,
        deletes.length > 0 ? ' The run that was in the execution log is out of it already, with any comment.' : '');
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
      const wanted = instanceId;
      const named = rows.filter(candidate => candidate.instanceId === wanted);
      if (named.length > 1) {
        // A legacy execution without an instanceId gets the same `taskId::date` as a tco run; tco cannot tell which one is meant.
        throw new TcoError('ambiguous', `Task ${taskId} has ${named.length} instances named ${wanted} on ${dateKey}; reset the one you mean in Obsidian.`);
      }
      const [row] = named;
      if (row) return row.state === 'idle' ? [] : [row];
      if (rows.length === 0 && !taskPath) throw new TcoError('not_found', `Task not found: ${taskId}`);
      await this.assertOnTheDay(taskId, dateKey, taskPath, wanted);
      throw new TcoError('not_found', `No instance ${wanted} of ${taskId} on ${dateKey}. ${describeCandidates(rows)}`);
    }

    // As start and stop: without --instance, the task's own rows, not its duplicates' (tco duplicate).
    const own = await this.withoutDuplicates(rows, taskId, dateKey);
    const running = own.filter(row => row.state === 'running');
    const done = own.filter(row => row.state === 'done');
    if (running.length + done.length === 0 && rows.some(row => !own.includes(row) && row.state !== 'idle')) {
      throw new TcoError('ambiguous', `Only duplicates of ${taskId} ran on ${dateKey}; pass --instance with one of them. ${describeCandidates(rows)}`);
    }
    if (running.length > 1 || done.length > 1) {
      throw new TcoError('ambiguous', `Task ${taskId} has ${running.length + done.length} runs on ${dateKey}; pass --instance with one of them. ${describeCandidates(rows)}`);
    }
    if (own.length === 0) await this.assertOnTheDay(taskId, dateKey, taskPath, generateInstanceId(taskId, dateKey));
    return [...running, ...done];
  }

  /**
   * The task's own rows, by the form of their ids (isOwnRowId). Another id may be a duplicate's, registered on any day by an older
   * tco move; an unreadable month may have it.
   */
  private async withoutDuplicates(rows: TaskInstance[], taskId: string, dateKey: string): Promise<TaskInstance[]> {
    const own = rows.filter(row => row.isDuplicate !== true);
    const unknown = own.filter(({ state, instanceId: id }) => state !== 'idle' && text(id) !== undefined && !isOwnRowId(id, taskId));
    if (unknown.length === 0) return own;
    const unreadable: unknown[] = [];
    const duplicates = await this.dayStateService.duplicateIdsOfAllMonths(error => unreadable.push(error));
    if (unreadable.length > 0 && unknown.some(row => !duplicates.has(row.instanceId))) {
      throw new TcoError('io_error', `tco cannot tell whether a run of ${taskId} on ${dateKey} is a duplicate's, so it reset nothing. ` +
        `${classifyError(unreadable[0]).message.replace(/\.$/u, '')}. Pass --instance with the one to reset. ${describeCandidates(rows)}`);
    }
    return own.filter(row => !duplicates.has(row.instanceId));
  }

  /** Refuse an instance the day's DayState takes off the board, saying whether tco restore brings it back. */
  private async assertOnTheDay(taskId: string, dateKey: string, taskPath: string | undefined, instanceId: string): Promise<void> {
    const day = await this.dayStateService.loadDay(dateKey);
    if (DayStateService.isInstanceDeleted(day, taskPath ?? '', instanceId, taskId, dateKey)) {
      if (instanceId !== generateInstanceId(taskId, dateKey)) {
        const isOfTaskDeletion = day.deletedInstances.filter(DayStateService.markOfSameDeletion(day, taskId, dateKey)).some(entry => entry.instanceId === instanceId);
        throw new TcoError('conflict', `${instanceId} of ${taskId} is deleted on ${dateKey}; nothing there to reset. ` +
          (isOfTaskDeletion ? `Run "tco restore ${taskId} --date ${dateKey}" to bring it back first.` : 'tco restore brings back only the task\'s own row.'));
      }
      throw new TcoError('conflict', `Task ${taskId} is deleted on ${dateKey}; nothing there to reset. Run "tco restore ${taskId} --date ${dateKey}" to bring it back first.`);
    }
    if (!isInstanceVisible(instanceId, taskPath ?? '', taskId, day)) {
      // tco restore leaves a hide alone: a routine moved to another day, or one instance hidden in Obsidian.
      throw new TcoError('conflict', `Task ${taskId} is hidden on ${dateKey} (moved to another day, or hidden in Obsidian); nothing there to reset.`);
    }
  }

  /**
   * Refuse rows that run by a timer of another taskId, which the board gives to the note at the timer's place. A timer without a
   * taskId (an older plugin's), or whose taskId is no string, counts as the task's. Once stopped, a row named with `--instance`,
   * or by `running`, is not there to reset any more: `then` as in stopFirst.
   */
  private async refuseTimerOfOther(taskId: string, dateKey: string, rows: TaskInstance[], executions: TaskLogEntry[], then: string): Promise<void> {
    const timer = rows.flatMap(row => row.timers ?? []).find(({ taskId: id }) => (text(id) ?? taskId) !== taskId);
    if (!timer?.taskId) return;
    const ofDay = [...executions, ...await this.runningTaskService.listForDate(dateKey)];
    throw new TcoError('conflict', `Task ${taskId} shows as running on ${dateKey} by the timer of another task, and resetting it would lose that time, so tco reset nothing. ` +
      `That timer has the taskId ${timer.taskId}. ${stopFirst(timer, timer.taskId, then, ofDay)}`);
  }

  /** A timer started before midnight runs on the day it started; idle here is not "nothing to undo". */
  private async assertNotRunningElsewhere(taskId: string, dateKey: string, taskPath: string | undefined): Promise<void> {
    const records = await this.runningTaskService.listAll();
    const dates = [...new Set(records
      .filter(record => record.date !== dateKey && (record.taskId === taskId || (!record.taskId && !!taskPath && record.taskPath === taskPath)))
      .map(record => record.date))];
    if (dates.length > 0) {
      throw new TcoError('conflict', `Task ${taskId} is idle on ${dateKey} but running on ${dates.join(', ')}. Pass --date ${dates[0]}.`);
    }
  }
}

/**
 * What resetting `row` writes, or why it cannot: its timers (the records the
 * board showed as this row, from TaskStateService.restoreRunningInstances)
 * and, when the log has its execution, the delete line's recordedAt.
 */
function planReset(taskId: string, dateKey: string, row: TaskInstance, executions: TaskLogEntry[], now: Date): ResetPlan {
  const timers = row.state === 'running' ? row.timers ?? [] : [];
  const { entry, sharingId } = entryOfRow(executions, row);
  if (row.state === 'done' && !entry) {
    // A legacy entry without an instanceId: the plugin's reconciler applies a delete by instanceId only.
    throw new TcoError('conflict', `The execution of ${taskId} on ${dateKey} has no instanceId; reset it in Obsidian.`);
  }
  if (sharingId > 1) {
    // One delete line removes the first entry with its instanceId, which may be the other one.
    throw new TcoError('ambiguous', `Two executions of ${taskId} on ${dateKey} share the instanceId ${row.instanceId}; reset them in Obsidian.`);
  }
  // A running row's own execution, if any, carries its instanceId (a stop that logged it but did not drop the timer). One of another
  // taskId is left: Obsidian makes the id of the place, and that task was there before.
  const logged = row.state === 'done' ? entry : executions.find(candidate => text(candidate.instanceId) === row.instanceId && (text(candidate.taskId) ?? taskId) === taskId);
  const deleteAt = logged ? recordedAfter(text(logged.recordedAt), now) : undefined;
  return { row, timers, deleteAt };
}

function describeCandidates(rows: TaskInstance[]): string {
  const active = rows.filter(row => row.state !== 'idle');
  if (active.length === 0) return 'It has no running or done instance that day.';
  return `Instances: ${active.map(row => row.state === 'running'
    ? `${row.instanceId} (running since ${row.startTime ?? '?'})`
    : `${row.instanceId} (done ${row.startTime ?? '?'}-${row.stopTime ?? '?'})`).join(', ')}.`;
}
