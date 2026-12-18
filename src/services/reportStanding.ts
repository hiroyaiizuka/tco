import type { LedgerStarts, RunStanding } from './aiRunHistory.js';
import { isAlive, standingInLedger, type RunLedgerReading } from './RunLedgerService.js';

/** Where a run stands for its first report (LEV-565): what the run logs say, with the plugin's run ledger over it. */
export type ReportStanding =
  { kind: 'newest' } |
  { kind: 'other-task'; because: string } |
  /** `currentRunId`: the run sure to be the task's newest, else null. */
  { kind: 'stale'; because: string; currentRunId: string | null } |
  { kind: 'untold'; because: string };

/** The ledger's word for a run that is over. `stopping` is not: the run may still end its work and report it. */
const OVER = new Set(['stopped', 'interrupted']);

/**
 * The starts the ledger adds to the logs (standingOf): none from a ledger tco cannot read. Its order is not compared:
 * the plugin puts the runs a window kept while it could not open the file after those already in it.
 */
export function ledgerStarts(reading: RunLedgerReading, taskId: string, runId: string): LedgerStarts | undefined {
  if (reading.kind !== 'read') return undefined;
  const ofTask = reading.runs.filter(run => run.taskId === taskId);
  const own = ofTask.find(run => run.runId === runId);
  const runs = ofTask.flatMap(run => (run.runId !== runId && run.startedAt !== null ? [{ runId: run.runId, at: Date.parse(run.startedAt) }] : []));
  return { path: reading.path, listed: own !== undefined, start: own?.startedAt == null ? null : Date.parse(own.startedAt), runs };
}

/**
 * `logs` is standingOf with the ledger's starts (ledgerStarts): it compares the runs of the ledger and of the logs by
 * the time each started, and names a current run only when it is sure. Over it the ledger says, for a run it lists,
 * whether it is another task's or over, and that no log of it is to be expected yet. A ledger tco cannot read leaves
 * the logs' answer as it was.
 */
export function reportStanding(logs: RunStanding, reading: RunLedgerReading, taskId: string, runId: string, now: Date): ReportStanding {
  if (logs.kind === 'other-task') return { kind: 'other-task', because: `its log ${logs.logPath} is not of that task` };
  if (reading.kind !== 'read') return byLogs(logs, runId);
  const ledger = standingInLedger(reading.runs, taskId, runId);
  if (ledger.kind === 'unlisted') return byLogs(logs, runId);
  const { path } = reading;
  // Whose run it is a log tells first; the ledger, when no log of the run can (none yet, or one without a task).
  const unlogged = logs.kind === 'untold' && logs.unlogged;
  if (ledger.kind === 'other-task') {
    const owned = logs.kind === 'newest' || logs.owned;
    return owned ? byLogs(logs, runId) : { kind: 'other-task', because: `the run ledger ${path} lists it as a run of ${ledger.run.taskId}` };
  }

  const { status, startedAt, endedAt, log } = ledger.run;
  if (logs.kind === 'stale') return stale(logs);
  // A run continued with its run_id stays over in the ledger (withRunState keeps an ended run), but its log is
  // written again: the ledger tells only of a run with no log yet.
  if (OVER.has(status) && unlogged) return { kind: 'stale', because: `the run ledger ${path} says ${status}`, currentRunId: null };
  // Its log is still to come only while the run is not settled (the plugin's isUnsettled), in a ledger the plugin still
  // writes; and without a start in the ledger, no run was compared with this one by its time.
  const unsettled = endedAt === null || log === 'saving';
  if (startedAt === null || !unsettled || !isAlive(reading.updatedAt, now)) return byLogs(logs, runId);
  if (logs.kind === 'newest' || logs.doubts.length === 0) return { kind: 'newest' };
  return { kind: 'untold', because: logs.doubts.join('; ') };
}

const stale = ({ because, currentRunId }: Extract<RunStanding, { kind: 'stale' }>): ReportStanding => ({ kind: 'stale', because, currentRunId });

/** The logs' answer, with no word from the ledger on the run itself. */
function byLogs(logs: Exclude<RunStanding, { kind: 'other-task' }>, runId: string): ReportStanding {
  if (logs.kind === 'stale') return stale(logs);
  if (logs.kind !== 'untold') return logs;
  const doubts = logs.unlogged ? [`no AI run log has run_id ${runId}`, ...logs.doubts] : logs.doubts;
  return { kind: 'untold', because: doubts.join('; ') };
}
