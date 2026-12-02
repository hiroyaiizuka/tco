import type { ServiceContainer } from '../cli.js';
import type { TaskLogEntry } from '../types/index.js';
import { dayLog, isExecutionLogEntryCompleted, monthDays, type DailySummary, type DayLog } from '../services/DailyLogService.js';
import { executionTitle, resolveDurationSec, reviewOf } from '../services/TaskStateService.js';
import { formatDate, resolveDate, timeToSeconds } from '../utils/date.js';
import { text } from '../utils/logKeys.js';
import { formatOutput } from '../utils/output.js';
import { isValidMonthKey } from '../utils/security.js';

/**
 * The execution log of a day (its executions and summary), or with `--month`
 * the summary of each day of a month. Reads only; writes nothing to the vault or ~/.tcorc.
 */
export async function logCommand(
  services: ServiceContainer,
  dateArg: string | undefined,
  options: { json: boolean; month?: string } = { json: false },
  now: Date = new Date(),
): Promise<void> {
  try {
    if (options.month !== undefined) {
      if (dateArg !== undefined) throw new Error('Give either a date or --month, not both.');
      if (!isValidMonthKey(options.month)) throw new Error(`Invalid month format: "${options.month}". Use YYYY-MM.`);
      const days = monthDays(await services.executionLogService.loadMonth(options.month, { strict: true }), options.month);
      printMonth(options.month, days, options.json);
      return;
    }
    const dateKey = dateArg ? resolveDate(dateArg) : formatDate(now);
    const day = dayLog(await services.executionLogService.loadMonth(dateKey.slice(0, 7), { strict: true }), dateKey);
    printDay(day, options.json);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (options.json) {
      console.log(formatOutput({ success: false, error: msg }, true));
    } else {
      console.error(`Error: ${msg}`);
    }
    process.exit(1);
  }
}

const DAY_WIDTHS = [11, 5, 30];
const MONTH_WIDTHS = [10, 5, 4];

function executionRow(entry: TaskLogEntry) {
  const durationSec = resolveDurationSec(entry);
  const review = reviewOf(entry);
  return {
    instanceId: text(entry.instanceId) ?? null,
    taskId: text(entry.taskId) ?? null,
    taskTitle: executionTitle(entry) ?? null,
    taskPath: text(entry.taskPath) ?? null,
    slotKey: text(entry.slotKey) ?? null,
    startTime: clockTime(entry.startTime),
    stopTime: clockTime(entry.stopTime),
    durationSec: durationSec ?? null,
    actualMinutes: durationSec === undefined ? null : Math.floor(durationSec / 60),
    isCompleted: isExecutionLogEntryCompleted(entry),
    executionComment: review.executionComment ?? null,
    focusLevel: review.focusLevel ?? null,
    energyLevel: review.energyLevel ?? null,
  };
}

function printDay(day: DayLog, json: boolean): void {
  const rows = day.executions.map(executionRow);
  if (json) {
    console.log(formatOutput({
      success: true, date: day.date, executions: rows, summary: day.summary, summarySource: day.summarySource,
    }, true));
    return;
  }
  const lines = rows.length === 0
    ? [`No executions on ${day.date}.`]
    : [
        `Log for ${day.date} (${plural(rows.length, 'execution')}):`,
        '',
        padRow(['Time', 'Min', 'Task', 'Comment'], DAY_WIDTHS),
        padRow(['-----------', '---', '----', '-------'], DAY_WIDTHS),
        ...rows.map(row => padRow([
          `${row.startTime?.slice(0, 5) ?? '--:--'}-${row.stopTime?.slice(0, 5) ?? '--:--'}`,
          row.actualMinutes === null ? '-' : String(row.actualMinutes),
          truncate(row.taskTitle ?? '(untitled)', 30),
          row.executionComment?.replace(/\s+/g, ' ') ?? '',
        ], DAY_WIDTHS)),
      ];
  lines.push('', `Summary: ${describeSummary(day.summary)} (${day.summarySource})`);
  console.log(lines.join('\n'));
}

function printMonth(monthKey: string, days: DayLog[], json: boolean): void {
  const total = {
    totalMinutes: days.reduce((sum, day) => sum + day.summary.totalMinutes, 0),
    executionCount: days.reduce((sum, day) => sum + day.executions.length, 0),
    completedTasks: days.reduce((sum, day) => sum + day.summary.completedTasks, 0),
  };
  if (json) {
    console.log(formatOutput({
      success: true,
      month: monthKey,
      days: days.map(day => ({ date: day.date, summary: day.summary, executionCount: day.executions.length })),
      total,
    }, true));
    return;
  }
  const lines = days.length === 0
    ? [`No executions in ${monthKey}.`]
    : [
        `Log for ${monthKey} (${plural(days.length, 'day')}):`,
        '',
        padRow(['Date', 'Min', 'Runs', 'Summary'], MONTH_WIDTHS),
        padRow(['----------', '---', '----', '-------'], MONTH_WIDTHS),
        ...days.map(day => padRow([
          day.date, String(day.summary.totalMinutes), String(day.executions.length), describeCompletion(day.summary),
        ], MONTH_WIDTHS)),
      ];
  lines.push('', `Total: ${total.totalMinutes}m, ${plural(total.executionCount, 'execution')}, ${total.completedTasks} completed`);
  console.log(lines.join('\n'));
}

/** "3/5 completed (60%), 2 procrastinated", or "3 completed" when the day's task count is unknown. */
function describeCompletion(summary: DailySummary): string {
  if (summary.totalTasks === null) return `${summary.completedTasks} completed`;
  const rate = Math.round(summary.completionRate * 100);
  return `${summary.completedTasks}/${summary.totalTasks} completed (${rate}%), ${summary.procrastinatedTasks} procrastinated`;
}

function describeSummary(summary: DailySummary): string {
  return `${summary.totalMinutes}m, ${describeCompletion(summary)}`;
}

/** HH:mm:ss from any time the log may hold (H:mm, HH:mm:ss, the time of an ISO datetime), or null. */
function clockTime(value: unknown): string | null {
  const seconds = timeToSeconds(text(value));
  if (seconds === undefined) return null;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 3)}...` : value;
}

/** Pads every column but the last to its width. */
function padRow(cols: string[], widths: number[]): string {
  return cols.map((col, i) => (i < widths.length ? col.padEnd(widths[i]) : col)).join('  ').trimEnd();
}
