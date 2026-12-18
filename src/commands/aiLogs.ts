import type { ServiceContainer } from '../cli.js';
import { newestFirst, type AiRunLogEntry } from '../services/AiRunLogService.js';
import type { AiRunReportFields } from '../services/AiReportService.js';
import { durationOf, roundOff, totalOf, type AiRunTotal } from '../services/aiRunTotals.js';
import { listed as listedPaths } from '../services/aiRunHistory.js';
import type { RunLedgerReading } from '../services/RunLedgerService.js';
import { unloggedReports } from '../services/unloggedReports.js';
import { taskNoteName } from '../utils/taskTitle.js';
import { formatDate, formatLocalDateTime, getMonthKey, getMonthKeyFromDate, resolveDate } from '../utils/date.js';
import { parseStrictInteger } from '../utils/number.js';
import { formatOutput } from '../utils/output.js';
import { padRow, plural, printable, truncate } from '../utils/table.js';
import { isValidMonthKey } from '../utils/security.js';
import { parseTaskSelector, resolveTaskSelector } from '../services/taskSelector.js';
import { failCommand, TcoError } from '../utils/tcoError.js';

export interface AiLogsOptions {
  json: boolean;
  task?: string;
  date?: string;
  month?: string;
  limit?: string;
}

const DEFAULT_LIMIT = 50;

export interface AiRunRow extends AiRunReportFields {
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
    if (options.date !== undefined && options.month !== undefined) throw new TcoError('invalid_argument', 'Give either --date or --month, not both.');
    if (options.date === '') throw new TcoError('invalid_argument', 'Invalid date format: "". Use YYYY-MM-DD, "today", "tomorrow", or "yesterday".');
    if (options.month !== undefined && !isValidMonthKey(options.month)) {
      throw new TcoError('invalid_argument', `Invalid month format: "${options.month}". Use YYYY-MM.`);
    }
    if (options.task !== undefined) {
      parseTaskSelector(options.task);
    }
    const limit = parseLimit(options.limit);
    const date = options.date === undefined ? undefined : resolveDate(options.date, now);
    const month = options.month ?? (date === undefined ? getMonthKeyFromDate(now) : getMonthKey(date));

    const resolvedTask = options.task === undefined
      ? undefined
      : await resolveTaskSelector(services, options.task, {
          dateKey: date ?? formatDate(now),
          explicitDate: date !== undefined,
          scope: 'task',
          now,
        });
    const taskId = resolvedTask?.taskId;
    const found = taskId === undefined ? null : await services.taskMutationService.findTaskByTaskId(taskId);
    if (taskId !== undefined && !found) throw new TcoError('not_found', `Task not found: ${taskId}`);
    const note = found ? { taskId, filePath: found.filePath, name: taskNoteName(found.filePath) } : undefined;

    // Before the logs, for the note of the reports with none (unloggedReports), which fails no listing.
    const ledgerReadAt = Date.now();
    const ledger = await services.runLedgerService.read()
      .catch((err: unknown): RunLedgerReading => ({ kind: 'unreadable', path: null, reason: (err as Error).message }));
    const { runs, skipped } = await services.aiRunLogService.monthRuns(month, note);
    if (skipped.length > 0) {
      console.error(`Warning: skipped ${plural(skipped.length, 'AI run log')} whose frontmatter cannot be read or has no started_at date: ${skipped.join(', ')}`);
    }
    const matched = runs
      .filter(entry => date === undefined || formatDate(new Date(entry.at)) === date)
      .sort(newestFirst);
    const total = totalOf(matched);
    const listed = matched.slice(0, limit);
    // With --task every run listed is that note's, so its taskId is the one given.
    // Which report is whose is told by the log alone: a name two notes have is no one's, also under --task. There, not
    // to know costs the reports, not the list, of the logs without a task_id; and so does another task, whose note took
    // the path since it was found.
    const told = services.aiRunLogService.taskIdsOf(listed);
    const owners = await (taskId === undefined
      ? told
      : told.then(
          ids => ids.map(id => (id === taskId ? id : null)),
          () => listed.map(({ claim }) => (claim.by === 'taskId' ? claim.taskId : null)),
        ));
    const taskIds = taskId === undefined ? owners : listed.map(() => taskId);
    const { fields, warning } = await services.aiReportService.fieldsOf(listed.map(({ runId }, i) => ({ runId, taskId: owners[i] })));
    if (warning !== undefined) console.error(warning);
    const shown = listed.map((entry, i) => runRow(entry, taskIds[i], fields[i]));
    // Only a note: a folder that cannot be read here fails no listing.
    const retention = services.settingsService.getSettings().aiTaskLogRetentionDays;
    const unlogged = await unloggedReports(services, { reading: ledger, readAt: ledgerReadAt }, { month, date, taskId }, now, retention).catch(() => []);
    if (unlogged.length > 0) console.error(unloggedNote(unlogged));

    if (options.json) {
      console.log(formatOutput({
        success: true, month, ...(date === undefined ? {} : { date }), runs: shown, count: shown.length, total,
      }, true));
    } else {
      const where = `${note ? `of ${note.name} ` : ''}${date === undefined ? `in ${month}` : `on ${date}`}`;
      console.log(formatTable(where, shown, total));
    }
  } catch (err) {
    failCommand(err, { json: options.json });
  }
}

/** One line for the reports no row shows, as no log has their run_id: it was not saved, say, or its run is still going. */
function unloggedNote(paths: string[]): string {
  const named = listedPaths(paths);
  return paths.length === 1
    ? `Note: no AI run log has the run_id of the report ${named} yet, so no run listed shows it.`
    : `Note: no AI run log has the run_id of ${paths.length} reports yet, so no run listed shows them: ${named}.`;
}

function parseLimit(value: string | undefined): number {
  if (value === undefined) return DEFAULT_LIMIT;
  const limit = parseStrictInteger(value);
  if (!(limit >= 1)) throw new TcoError('invalid_argument', `Invalid --limit: "${value}". Use a whole number of 1 or more.`);
  return limit;
}

/** A run as `--json` lists it; `taskId` is that of the task it is of (AiRunLogService.taskIdsOf), when tco can tell. */
function runRow(entry: AiRunLogEntry, taskId: string | null, report: AiRunReportFields): AiRunRow {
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
    ...report,
  };
}

const REPORT_LINE_LENGTH = 100;

/** What the run reported, on one line under its row; a run without a report has none. */
function reportLines({ outcome, summary }: AiRunRow): string[] {
  return outcome === null ? [] : [`  reported ${outcome}: ${truncate(printable((summary ?? '').replace(/\s+/g, ' ')), REPORT_LINE_LENGTH)}`];
}

/**
 * Each column as wide as its widest cell. The task name goes last, unpadded:
 * a wide (Japanese) name would push the columns after it out of line.
 */
function formatTable(where: string, rows: AiRunRow[], total: AiRunTotal): string {
  if (total.runs === 0) return `No AI runs ${where}.`;
  const shown = rows.length < total.runs ? `${rows.length} of ${total.runs}` : String(total.runs);
  const cells = rows.map(row => [
    formatLocalDateTime(row.startedAt),
    row.status ?? '-',
    row.host ?? '-',
    row.durationSec === null ? '-' : String(Math.round(row.durationSec / 60)),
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
    ...cells.flatMap((cell, i) => [padRow(cell, widths), ...reportLines(rows[i])]),
    '',
    `Total: ${plural(total.runs, 'run')} (${describeStatuses(total)}), ` +
    `${total.durationSec === null ? '-' : `${Math.round(total.durationSec / 60)}m`}, ${dollars(total.costUsd)}`,
  ].join('\n');
}

/** The counts by status; runs still starting, running or stopping (or without a status) are "other", so the parts add up. */
function describeStatuses(total: AiRunTotal): string {
  const other = total.runs - total.succeeded - total.failed - total.stopped - total.interrupted;
  const counted = `${total.succeeded} succeeded, ${total.failed} failed, ${total.stopped} stopped, ${total.interrupted} interrupted`;
  return other > 0 ? `${counted}, ${other} other` : counted;
}

/** A cost as the JSON total rounds it. */
function dollars(value: number | null): string {
  return value === null ? '-' : `$${roundOff(value)}`;
}
