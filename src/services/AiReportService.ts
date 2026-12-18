import { basename } from 'node:path';
import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import type { FrontmatterService } from './FrontmatterService.js';
import type { TaskMutationService } from './TaskMutationService.js';
import { standingOf, type RunTask } from './aiRunHistory.js';
import type { RunLedgerService } from './RunLedgerService.js';
import { ledgerStarts, reportStanding } from './reportStanding.js';
import {
  aiReportPath, aiReportText, isReportRunId, isSameContent, readAiReport,
  type AiReportContent, type AiReportOutcome, type AiRunReport,
} from './aiRunReport.js';
import { isAiTask } from '../utils/aiTask.js';
import { printable } from '../utils/table.js';
import { displayTitle, taskNoteName } from '../utils/taskTitle.js';
import { FolderChangedError, ForeignLockError, LockBusyError, type LockTiming } from '../utils/fileLock.js';
import { TcoError } from '../utils/tcoError.js';

/**
 * In the AI log folder, for every report written there: one name, so a tco killed while it held the lock leaves one
 * file, which the next report removes once it can tell that its holder no longer runs. Its dot hides it from Obsidian,
 * the plugin and `tco ai logs`.
 */
export const REPORT_LOCK_NAME = '.tco-ai-report.lock';

export interface AiReportRequest extends AiReportContent {
  taskId: string;
  /** One isReportRunId takes. */
  runId: string;
}

export interface AiReportResult {
  /** The task's, as TaskChute shows it. */
  title: string;
  report: AiRunReport;
  /** False when this very report was there already: nothing was written. */
  changed: boolean;
  reportPath: string;
  warning?: string;
}

/** A run a report may be joined to: its log's `run_id`, and the task the log is of, when tco can tell. */
export interface LoggedRunRef {
  runId: string | null;
  taskId: string | null;
}

/** What `tco show`, `tco today` and `tco ai logs` add to a run. */
export interface AiRunReportFields {
  runId: string | null;
  outcome: AiReportOutcome | null;
  summary: string | null;
  artifacts: string[];
}

/** Where a report stands before it is written: answered by what is there already, or the run's first. */
type Judged = { kind: 'settled'; result: AiReportResult } | { kind: 'first'; title: string; warning?: string };

/**
 * The one report each AI run leaves of how its work ended (`tco ai report`), beside the plugin's run logs. The first
 * report of a run stands: the same one again changes nothing, and another is refused.
 */
export class AiReportService {
  constructor(
    private readonly vault: VaultService,
    private readonly pathService: PathService,
    private readonly frontmatterService: FrontmatterService,
    private readonly tasks: Pick<TaskMutationService, 'findTaskByTaskId'>,
    private readonly ledger: Pick<RunLedgerService, 'read'>,
  ) {}

  async report(request: AiReportRequest, now: Date = new Date(), timing?: LockTiming): Promise<AiReportResult> {
    const judged = await this.judge(request, now);
    if (judged.kind === 'settled') return judged.result;
    let inPlace = false;
    try {
      return await this.vault.withLockIn(this.pathService.getAiLogsPath(), REPORT_LOCK_NAME, async () => {
        const again = await this.judge(request, now);
        const result = again.kind === 'settled' ? again.result : await this.write(request, now, again);
        inPlace = true;
        return result;
      }, timing);
    } catch (err) {
      if (err instanceof LockBusyError) {
        // The tco ahead may have written this run's report by now.
        const last = await this.judge(request, now);
        if (last.kind === 'settled') return last.result;
      }
      throw this.lockFailure(err, request.runId, inPlace);
    }
  }

  /** The report of each run, joined only when it says the same run and the same task as the run's log. */
  async fieldsOf(runs: readonly LoggedRunRef[]): Promise<{ fields: AiRunReportFields[]; warning?: string }> {
    const leftOut = new Set<string>();
    const fields = await Promise.all(runs.map(async ({ runId, taskId }): Promise<AiRunReportFields> => {
      const none: AiRunReportFields = { runId, outcome: null, summary: null, artifacts: [] };
      // tco writes no report for an id of another form, and one from a log is not to name a file elsewhere.
      if (runId === null || !isReportRunId(runId)) return none;
      const path = aiReportPath(this.pathService.getAiLogsPath(), runId);
      let report: AiRunReport | null;
      try {
        report = await readAiReport(this.vault, path);
      } catch (err) {
        leftOut.add((err as Error).message);
        return none;
      }
      if (!report) return none;
      if (report.runId !== runId || report.taskId !== taskId) {
        leftOut.add(printable(`${path} is of ${report.taskId} (${report.runId}), and the run's log is of ${taskId ?? 'a task tco cannot tell'} (${runId})`));
        return none;
      }
      return { runId, outcome: report.outcome, summary: report.summary, artifacts: report.artifacts };
    }));
    if (leftOut.size === 0) return { fields };
    return { fields, warning: `Warning: left out of their runs ${leftOut.size} AI run report(s): ${[...leftOut].sort().join('; ').replace(/\s*\n\s*/g, ' ')}` };
  }

  /** The task by its id, looked up each time: its note may be moved, replaced or removed while tco waits for the lock. */
  private async taskNow(taskId: string): Promise<RunTask & { title: string }> {
    const found = await this.tasks.findTaskByTaskId(taskId);
    if (!found) throw new TcoError('not_found', `Task not found: ${taskId}`);
    const { filePath, frontmatter } = found;
    const name = taskNoteName(filePath);
    const title = displayTitle({ frontmatter, name });
    if (!isAiTask(frontmatter)) throw new TcoError('ai_task', `${title} is not an AI task.`);
    return { taskId, filePath, name, title };
  }

  /** The order of these questions is the contract: what is there already answers before the run's age does. */
  private async judge({ taskId: id, runId, ...content }: AiReportRequest, now: Date): Promise<Judged> {
    const task = await this.taskNow(id);
    const { title } = task;
    const logsPath = this.pathService.getAiLogsPath();
    const reportPath = aiReportPath(logsPath, runId);
    const before = await readAiReport(this.vault, reportPath);
    if (before && (before.taskId !== task.taskId || before.runId !== runId)) {
      throw otherTask(runId, task, `${reportPath} is the report of ${printable(`${before.taskId} (${before.runId})`)}`);
    }
    const { vault, pathService, frontmatterService } = this;
    // Read again on every look, the one under the lock too: a run may have begun meanwhile.
    const ledger = await this.ledger.read();
    const logs = await standingOf({ vault, pathService, frontmatterService }, task, runId, ledgerStarts(ledger, task.taskId, runId));
    const standing = reportStanding(logs, ledger, task.taskId, runId, now);
    if (standing.kind === 'other-task') throw otherTask(runId, task, standing.because);
    if (before) {
      if (isSameContent(before, content)) return { kind: 'settled', result: { title, report: before, changed: false, reportPath } };
      const { taskId, outcome, summary, artifacts, reportedAt } = before;
      throw new TcoError('conflict', `${runId} already reported ${outcome} at ${reportedAt} with other content (${reportPath}). ` +
        'The first report stands; nothing was written.', {
        details: { reason: 'report_conflict', existing: { taskId, runId, outcome, summary, artifacts, reportedAt } },
      });
    }
    if (standing.kind === 'stale') {
      throw new TcoError('conflict', `${runId} is not the current run of ${task.name}: ${standing.because}. Nothing was written.`, {
        details: { reason: 'stale_run', currentRunId: standing.currentRunId },
      });
    }
    return standing.kind === 'newest'
      ? { kind: 'first', title }
      : { kind: 'first', title, warning: `tco took this report without being able to tell whether ${runId} is the newest run of ${task.name}: ${standing.because}.` };
  }

  /** Under the lock: the report takes its name whole, by a rename, and only while nothing has that name. */
  private async write(request: AiReportRequest, now: Date, { title, warning }: { title: string; warning?: string }): Promise<AiReportResult> {
    const { taskId, runId, ...content } = request;
    const reportPath = aiReportPath(this.pathService.getAiLogsPath(), runId);
    const report: AiRunReport = { taskId, runId, ...content, reportedAt: now.toISOString() };
    try {
      await this.vault.writeFileIfUnchanged(reportPath, aiReportText(report), null);
    } catch (err) {
      if (!(err instanceof TcoError && err.code === 'conflict')) throw err;
      // Not another tco's, which the lock keeps away: a sync, say, put a report there meanwhile.
      const again = await this.judge(request, now);
      if (again.kind === 'settled') return again.result;
      throw err;
    }
    return { title, report, changed: true, reportPath, ...(warning === undefined ? {} : { warning }) };
  }

  /** What became of the report when its lock could not be had, or let go of; any other error as it is. */
  private lockFailure(err: unknown, runId: string, inPlace: boolean): unknown {
    const logsPath = this.pathService.getAiLogsPath();
    const nothing = `no report was written for ${runId}`;
    if (err instanceof ForeignLockError) {
      return new TcoError('conflict', `${logsPath}/${basename(err.path)} is ${err.what}, which tco does not make there; tco left it as it is, ` +
        `and ${nothing}. Check what it is and, if it is not needed, move it out of the folder; then run the command again.`);
    }
    if (err instanceof FolderChangedError) {
      return new TcoError('conflict', `${logsPath} was moved, removed or replaced by a link, or could not be looked at, while tco was reporting; ` +
        `${inPlace ? `the report of ${runId} was there when tco last looked` : nothing}. Check the folder, then run the command again ` +
        '(the same report again changes nothing).');
    }
    if (err instanceof LockBusyError) {
      const { holder } = err;
      const by = holder.kind === 'process' ? ` (it names process ${holder.pid}${holder.runs ? ', which runs' : ', which no longer runs'})` : '';
      return new TcoError('conflict', `Waited ${Math.round(err.waitedMs / 1000)} seconds for ${logsPath}/${REPORT_LOCK_NAME}${by}; ${nothing}. ` +
        'Run the command again. If no tco is running, remove the file by hand.');
    }
    return err;
  }
}

function otherTask(runId: string, task: RunTask, because: string): TcoError {
  return new TcoError('conflict', `${runId} is not a run of ${task.name} (${task.taskId}): ${because}. Nothing was written.`, {
    details: { reason: 'run_task_mismatch' },
  });
}
