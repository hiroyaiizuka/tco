import type { VaultService } from './VaultService.js';
import { monthFolders, type AiRunLogService } from './AiRunLogService.js';
import { isAlive, type RunLedgerReading } from './RunLedgerService.js';
import { readAiReport, type AiRunReport } from './aiRunReport.js';
import { formatDate, getMonthKeyFromDate } from '../utils/date.js';

const REPORT_SUFFIX = '.report.json';
const DAY_MS = 24 * 60 * 60 * 1000;
/** The plugin's DEFAULT_LOG_RETENTION_DAYS (ai-task/index.ts), for a data.json that sets none. */
const DEFAULT_RETENTION_DAYS = 30;

/** Which reports `tco ai logs` asks about: those made in its month, or on its day, and of its task. */
export interface ReportScope {
  month: string;
  date?: string;
  taskId?: string;
}

interface UnloggedServices {
  vault: Pick<VaultService, 'listFiles' | 'listFolders' | 'readFileBytes' | 'stat'>;
  aiRunLogService: Pick<AiRunLogService, 'logsPath' | 'monthRuns'>;
}

/**
 * The reports in scope whose run has no log, newest first: `tco ai logs` lists runs by their logs, so it shows none of
 * them. A run the ledger lists as not ended, or still saving its log, is left out: its log is to come (the plugin's
 * `isUnsettled`). So is a conversation whose CLI ended but whose shell goes on (LEV-607): its run ends when the shell does.
 * A ledger the plugin stopped writing (isAlive) tells of no run at work.
 *
 * `ledger` is to be read, at `readAt`, before any log, the cached ones `tco ai logs` lists too: a run that ends
 * meanwhile is then at work in it, or its log is found. A report made after it was read is left out: its run may have
 * begun after, and not be in it.
 *
 * The plugin moves a log to the trash once it was last written longer ago than `retentionDays`. A log is written when
 * its run ends, after the run's report, so only a report made within that time is sure to have lost no log. A run is
 * logged in the month its last turn started, before or after its report, so the months are read newest first until
 * every run is found. A log tco cannot read may be any run's, and then no report is named.
 */
export async function unloggedReports(
  { vault, aiRunLogService }: UnloggedServices,
  ledger: { reading: RunLedgerReading; readAt: number },
  scope: ReportScope,
  now: Date,
  retentionDays: number = DEFAULT_RETENTION_DAYS,
): Promise<string[]> {
  const { logsPath } = aiRunLogService;
  const since = now.getTime() - retentionDays * DAY_MS;
  const inScope = (report: AiRunReport): boolean => {
    const madeAt = new Date(report.reportedAt);
    return madeAt.getTime() >= since && madeAt.getTime() <= ledger.readAt && getMonthKeyFromDate(madeAt) === scope.month &&
      (scope.date === undefined || formatDate(madeAt) === scope.date) && (scope.taskId === undefined || report.taskId === scope.taskId);
  };
  // A report is written once, at or after its reportedAt: one last written before the time asked about is not read.
  const [year, month] = scope.month.split('-').map(Number);
  const from = Math.max(since, new Date(year, month - 1, 1).getTime());
  const reports: Array<{ path: string; report: AiRunReport }> = [];
  for (const path of await vault.listFiles(logsPath, { recursive: false })) {
    const name = path.slice(logsPath.length + 1);
    if (!name.endsWith(REPORT_SUFFIX)) continue;
    const written = (await vault.stat(path).catch(() => null))?.mtime;
    if (written !== undefined && written < from) continue;
    // One that cannot be read is told of where the runs it would join are listed (AiReportService.fieldsOf).
    const report = await readAiReport(vault, path).catch(() => null);
    if (report !== null && report.runId === name.slice(0, -REPORT_SUFFIX.length) && inScope(report)) reports.push({ path, report });
  }
  if (reports.length === 0) return [];

  const { reading } = ledger;
  const going = new Set(reading.kind === 'read' && isAlive(reading.updatedAt, now) ? reading.runs.filter(run => run.endedAt === null || run.log === 'saving').map(run => run.runId) : []);
  const unfound = new Set(reports.map(({ report }) => report.runId).filter(runId => !going.has(runId)));
  for (const month of await monthFolders(vault, logsPath)) {
    if (unfound.size === 0) break;
    const { runs, skipped } = await aiRunLogService.monthRuns(month);
    if (skipped.length > 0) return [];
    for (const { runId } of runs) if (runId !== null) unfound.delete(runId);
  }
  return reports
    .filter(({ report }) => unfound.has(report.runId))
    .sort((a, b) => b.report.reportedAt.localeCompare(a.report.reportedAt))
    .map(({ path }) => path);
}
