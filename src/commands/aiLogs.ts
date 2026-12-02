import type { ServiceContainer } from '../cli.js';
import { isRunOfNote, noteName, type AiRunLogEntry } from '../services/AiRunLogService.js';
import { formatDate, formatLocalDateTime, getMonthKey, resolveDate } from '../utils/date.js';
import { parseStrictInteger } from '../utils/number.js';
import { formatOutput } from '../utils/output.js';
import { padRow, plural } from '../utils/table.js';
import { isValidMonthKey, isValidTaskId } from '../utils/security.js';

export interface AiLogsOptions {
  json: boolean;
  task?: string;
  date?: string;
  month?: string;
  limit?: string;
}

const DEFAULT_LIMIT = 50;

export interface AiRunRow {
  logPath: string;
  taskPath: string | null;
  taskName: string | null;
  taskId: string | null;
  host: string | null;
  status: string | null;
  mode: string;
  startedAt: string;
  endedAt: string | null;
  durationSec: number | null;
  exitCode: number | null;
  costUsd: number | null;
  numTurns: number | null;
  error: string | null;
  recipePath: string | null;
}

export interface AiRunTotal {
  runs: number;
  succeeded: number;
  failed: number;
  stopped: number;
  interrupted: number;
  /** The sum of the runs that have a cost; null when none has. */
  costUsd: number | null;
  /** The sum of the runs that have both times; null when none has. */
  durationSec: number | null;
}

/**
 * The AI run log notes the plugin wrote for a month (default: this month) or
 * a day, newest first. Reads only; writes nothing to the vault or ~/.tcorc.
 */
export async function aiLogsCommand(
  services: ServiceContainer,
  options: AiLogsOptions = { json: false },
  now: Date = new Date(),
): Promise<void> {
  try {
    if (options.date !== undefined && options.month !== undefined) throw new Error('Give either --date or --month, not both.');
    if (options.month !== undefined && !isValidMonthKey(options.month)) {
      throw new Error(`Invalid month format: "${options.month}". Use YYYY-MM.`);
    }
    if (options.task !== undefined && !isValidTaskId(options.task)) {
      throw new Error(`Invalid taskId format: "${options.task}". Expected "tc-task-<id>".`);
    }
    const limit = parseLimit(options.limit);
    const date = options.date === undefined ? undefined : resolveDate(options.date, now);
    const month = options.month ?? getMonthKey(date ?? formatDate(now));

    const taskId = options.task;
    const found = taskId === undefined ? null : await services.taskMutationService.findTaskByTaskId(taskId);
    if (taskId !== undefined && !found) throw new Error(`Task not found: ${taskId}`);
    const note = found && { filePath: found.filePath, name: noteName(found.filePath) };

    const { runs, skipped } = await services.aiRunLogService.monthRuns(month, note?.name);
    if (skipped.length > 0) {
      console.error(`Warning: skipped ${plural(skipped.length, 'AI run log')} whose frontmatter cannot be read or has no started_at date: ${skipped.join(', ')}`);
    }
    const matched = runs
      .filter(entry => date === undefined || formatDate(new Date(entry.at)) === date)
      .filter(entry => !note || isRunOfNote(entry.taskPath, entry.taskName, note))
      .sort((a, b) => b.at - a.at || byCodeUnitDesc(a.run.logPath, b.run.logPath));
    const total = totalOf(matched);
    const listed = matched.slice(0, limit);
    // With --task every run listed is that note's, so its taskId is the one given.
    const taskIds = taskId === undefined ? await services.aiRunLogService.taskIdsOf(listed) : listed.map(() => taskId);
    const shown = listed.map((entry, i) => runRow(entry, taskIds[i]));

    if (options.json) {
      console.log(formatOutput({
        success: true, month, ...(date === undefined ? {} : { date }), runs: shown, count: shown.length, total,
      }, true));
    } else {
      console.log(formatTable(date ?? month, date !== undefined, shown, total));
    }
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

/** Z before A, by UTF-16 code unit: the same on every machine, whatever its locale. */
function byCodeUnitDesc(a: string, b: string): number {
  return a < b ? 1 : a > b ? -1 : 0;
}

function parseLimit(value: string | undefined): number {
  if (value === undefined) return DEFAULT_LIMIT;
  const limit = parseStrictInteger(value);
  if (!(limit >= 1)) throw new Error(`Invalid --limit: "${value}". Use a whole number of 1 or more.`);
  return limit;
}

/** ended_at − started_at in whole seconds, or null without an ended_at at or after the start. */
function durationOf(entry: AiRunLogEntry): number | null {
  const endedAt = entry.run.endedAt === null ? NaN : Date.parse(entry.run.endedAt);
  return endedAt >= entry.at ? Math.round((endedAt - entry.at) / 1000) : null;
}

/** A run as `--json` lists it; `taskId` is that of the note it is of (AiRunLogService.taskIdsOf), when there is one. */
function runRow(entry: AiRunLogEntry, taskId: string | null): AiRunRow {
  const { run } = entry;
  return {
    logPath: run.logPath,
    taskPath: entry.taskPath,
    taskName: entry.taskName,
    taskId,
    host: entry.host,
    status: run.status,
    mode: run.mode,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    durationSec: durationOf(entry),
    exitCode: run.exitCode,
    costUsd: run.costUsd,
    numTurns: run.numTurns,
    error: run.error,
    recipePath: entry.recipePath,
  };
}

function totalOf(entries: AiRunLogEntry[]): AiRunTotal {
  const count = (status: string): number => entries.filter(entry => entry.run.status === status).length;
  return {
    runs: entries.length,
    succeeded: count('succeeded'),
    failed: count('failed'),
    stopped: count('stopped'),
    interrupted: count('interrupted'),
    costUsd: sumOf(entries.map(entry => entry.run.costUsd)),
    durationSec: sumOf(entries.map(durationOf)),
  };
}

/** The sum of the known values, rounded off past 1e-6 so float noise (0.1 + 0.2) does not show; null when none is known. */
function sumOf(values: Array<number | null>): number | null {
  const known = values.filter((value): value is number => value !== null);
  if (known.length === 0) return null;
  return Number(known.reduce((sum, value) => sum + value, 0).toFixed(6));
}

/**
 * Each column as wide as its widest cell. The task name goes last, unpadded:
 * a wide (Japanese) name would push the columns after it out of line.
 */
function formatTable(period: string, isDay: boolean, rows: AiRunRow[], total: AiRunTotal): string {
  const where = isDay ? `on ${period}` : `in ${period}`;
  if (total.runs === 0) return `No AI runs ${where}.`;
  const shown = rows.length < total.runs ? `${rows.length} of ${total.runs}` : String(total.runs);
  const cells = rows.map(row => [
    formatLocalDateTime(row.startedAt),
    row.status ?? '-',
    row.host ?? '-',
    row.durationSec === null ? '-' : String(Math.floor(row.durationSec / 60)),
    dollars(row.costUsd),
    row.taskName ?? row.taskPath ?? '(unknown)',
  ]);
  const header = ['Started', 'Status', 'Host', 'Min', 'Cost', 'Task'];
  const widths = header.slice(0, -1).map((title, i) => Math.max(title.length, ...cells.map(cell => cell[i].length)));
  return [
    `AI runs ${where} (${shown}, newest first):`,
    '',
    padRow(header, widths),
    padRow(header.map(title => '-'.repeat(title.length)), widths),
    ...cells.map(cell => padRow(cell, widths)),
    '',
    `Total: ${plural(total.runs, 'run')} (${total.succeeded} succeeded, ${total.failed} failed, ${total.stopped} stopped, ` +
    `${total.interrupted} interrupted), ${total.durationSec === null ? '-' : `${Math.floor(total.durationSec / 60)}m`}, ${dollars(total.costUsd)}`,
  ].join('\n');
}

function dollars(value: number | null): string {
  return value === null ? '-' : `$${Number(value.toFixed(4))}`;
}
