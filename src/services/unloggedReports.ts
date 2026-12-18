import type { VaultService } from './VaultService.js';
import { monthFolders, type AiRunLogService } from './AiRunLogService.js';
import type { RunLedgerService } from './RunLedgerService.js';
import { readAiReport, type AiRunReport } from './aiRunReport.js';
import { formatDate, getMonthKeyFromDate } from '../utils/date.js';

const REPORT_SUFFIX = '.report.json';

/** Which reports `tco ai logs` asks about: those made in its month, or on its day, and of its task. */
export interface ReportScope {
  month: string;
  date?: string;
  taskId?: string;
}

interface UnloggedServices {
  vault: Pick<VaultService, 'listFiles' | 'listFolders' | 'readFileBytes'>;
  aiRunLogService: Pick<AiRunLogService, 'logsPath' | 'monthRuns'>;
  runLedgerService: Pick<RunLedgerService, 'read'>;
}

/**
 * The reports in scope whose run has no log, newest first: `tco ai logs` lists runs by their logs, so it shows none of
 * them. A run the ledger lists as still at work, or still saving its log, is left out: its log is to come. A run is
 * logged in the month it started, which may be any month up to the one its report was made in; the plugin moves logs
 * older than its retention (30 days by default) to the trash, so there are few to read.
 */
export async function unloggedReports({ vault, aiRunLogService, runLedgerService }: UnloggedServices, scope: ReportScope): Promise<string[]> {
  const { logsPath } = aiRunLogService;
  const inScope = (report: AiRunReport): boolean => {
    const madeAt = new Date(report.reportedAt);
    return getMonthKeyFromDate(madeAt) === scope.month && (scope.date === undefined || formatDate(madeAt) === scope.date) &&
      (scope.taskId === undefined || report.taskId === scope.taskId);
  };
  const reports: Array<{ path: string; report: AiRunReport }> = [];
  for (const path of await vault.listFiles(logsPath, { recursive: false })) {
    const name = path.slice(logsPath.length + 1);
    if (!name.endsWith(REPORT_SUFFIX)) continue;
    // One that cannot be read is told of where the runs it would join are listed (AiReportService.fieldsOf).
    const report = await readAiReport(vault, path).catch(() => null);
    if (report !== null && report.runId === name.slice(0, -REPORT_SUFFIX.length) && inScope(report)) reports.push({ path, report });
  }
  if (reports.length === 0) return [];

  const logged = new Set<string | null>();
  for (const month of await monthFolders(vault, logsPath)) {
    if (month > scope.month) continue;
    for (const { runId } of (await aiRunLogService.monthRuns(month)).runs) logged.add(runId);
  }
  const ledger = await runLedgerService.read();
  const going = new Set(ledger.kind === 'read' ? ledger.runs.filter(run => run.endedAt === null || run.log === 'saving').map(run => run.runId) : []);
  return reports
    .filter(({ report }) => !logged.has(report.runId) && !going.has(report.runId))
    .sort((a, b) => b.report.reportedAt.localeCompare(a.report.reportedAt))
    .map(({ path }) => path);
}
