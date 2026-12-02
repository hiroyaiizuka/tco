import type { TaskLogEntry } from '../types/index.js';
import { executionsOf, type MonthLog } from './ExecutionLogService.js';
import { isObject } from '../utils/object.js';
import { computeExecutionInstanceKey } from '../utils/logKeys.js';
import { isFiniteNumber } from '../utils/number.js';
import { isValidDayKey } from '../utils/security.js';
import { timeToSeconds } from '../utils/date.js';

/**
 * `tco log`: one day's executions and summary, or a month of daily summaries.
 * The summary is the plugin's `dailySummary[date]`, or, when tco has to make
 * it, the plugin's own formula (LogReconciler.recomputeSummaryForDate).
 */

export interface DailySummary {
  totalMinutes: number;
  /**
   * Tasks on that day's list as the snapshot's dailySummary holds it; null when it holds none. The plugin's
   * screen writes it, but a recompute before that fills in max(completed, executions), which is then kept.
   */
  totalTasks: number | null;
  completedTasks: number;
  procrastinatedTasks: number;
  completionRate: number;
}

export type SummarySource = 'snapshot' | 'computed';

export interface DayLog {
  date: string;
  /** Sorted by start time; executions without one come last. */
  executions: TaskLogEntry[];
  summary: DailySummary;
  summarySource: SummarySource;
}

/** Plugin isExecutionLogEntryCompleted (src/utils/executionLogUtils.ts): every entry counts unless it says isCompleted: false. */
export function isExecutionLogEntryCompleted(entry: TaskLogEntry): boolean {
  return typeof entry.isCompleted === 'boolean' ? entry.isCompleted : true;
}

/**
 * Plugin minutesFromLogEntries (src/utils/executionLogUtils.ts): whole minutes
 * of durationSec (or legacy duration), summed. Unlike a row's actualMinutes it
 * does not fall back to stop − start. A value that is not a number counts as
 * 0 where the plugin's sum would turn NaN.
 */
export function minutesFromLogEntries(entries: TaskLogEntry[]): number {
  return entries.reduce((sum, entry) => {
    const minutes = Math.floor(Number(entry.durationSec ?? entry.duration ?? 0) / 60);
    return sum + (Number.isFinite(minutes) ? minutes : 0);
  }, 0);
}

/**
 * Plugin LogReconciler.recomputeSummaryForDate: completed executions are
 * counted once per computeExecutionInstanceKey, and without a recorded
 * totalTasks the day is taken to have had max(completed, executions) tasks.
 * That stand-in is not reported as totalTasks (null), since it is not the
 * number of tasks the day had.
 */
export function computeDailySummary(entries: TaskLogEntry[], recordedTotalTasks?: number): DailySummary {
  const completedTasks = new Set(entries.filter(isExecutionLogEntryCompleted).map(computeExecutionInstanceKey)).size;
  const totalTasks = recordedTotalTasks ?? Math.max(completedTasks, entries.length);
  return {
    totalMinutes: minutesFromLogEntries(entries),
    totalTasks: recordedTotalTasks ?? null,
    completedTasks,
    procrastinatedTasks: Math.max(0, totalTasks - completedTasks),
    completionRate: totalTasks > 0 ? completedTasks / totalTasks : 0,
  };
}

function snapshotSummaryOf(month: MonthLog, dateKey: string): Record<string, unknown> | undefined {
  const summaries = month.snapshot?.dailySummary;
  const summary = isObject(summaries) ? summaries[dateKey] : undefined;
  return isObject(summary) ? summary : undefined;
}

/** The snapshot's summary as it is, when it has every figure. */
function readSnapshotSummary(raw: Record<string, unknown>): DailySummary | undefined {
  const { totalMinutes, totalTasks, completedTasks, procrastinatedTasks, completionRate } = raw;
  if (!isFiniteNumber(totalMinutes) || !isFiniteNumber(completedTasks) ||
    !isFiniteNumber(procrastinatedTasks) || !isFiniteNumber(completionRate)) {
    return undefined;
  }
  return {
    totalMinutes,
    totalTasks: isFiniteNumber(totalTasks) ? totalTasks : null,
    completedTasks,
    procrastinatedTasks,
    completionRate,
  };
}

function byStartTime(entries: TaskLogEntry[]): TaskLogEntry[] {
  const start = (entry: TaskLogEntry): number =>
    timeToSeconds(typeof entry.startTime === 'string' ? entry.startTime : undefined) ?? Number.POSITIVE_INFINITY;
  return entries.map((entry, index) => ({ entry, index }))
    .sort((a, b) => start(a.entry) - start(b.entry) || a.index - b.index)
    .map(({ entry }) => entry);
}

/**
 * One day. The snapshot's summary is used as it is unless tco's unfolded
 * inbox lines change that day's executions: the plugin recomputes the summary
 * when it folds them, so tco does the same now (keeping the recorded totalTasks).
 */
export function dayLog(month: MonthLog, dateKey: string): DayLog {
  const { entries, changed } = executionsOf(month, dateKey);
  const executions = byStartTime(entries);
  const raw = snapshotSummaryOf(month, dateKey);
  const recorded = raw && !changed ? readSnapshotSummary(raw) : undefined;
  if (recorded) return { date: dateKey, executions, summary: recorded, summarySource: 'snapshot' };
  const totalTasks = raw && isFiniteNumber(raw.totalTasks) ? raw.totalTasks : undefined;
  return { date: dateKey, executions, summary: computeDailySummary(executions, totalTasks), summarySource: 'computed' };
}

/** Every day of the month that has executions or a summary in the snapshot, in date order. */
export function monthDays(month: MonthLog, monthKey: string): DayLog[] {
  const executions = month.snapshot?.taskExecutions;
  const summaries = month.snapshot?.dailySummary;
  const dates = new Set([
    ...(isObject(executions) ? Object.keys(executions) : []),
    ...(isObject(summaries) ? Object.keys(summaries) : []),
    ...month.unfolded.map(record => record.dateKey),
  ]);
  return [...dates]
    .filter(date => typeof date === 'string' && date.startsWith(`${monthKey}-`) && isValidDayKey(date))
    .sort()
    .map(date => dayLog(month, date))
    .filter(day => day.executions.length > 0 || snapshotSummaryOf(month, day.date) !== undefined);
}
