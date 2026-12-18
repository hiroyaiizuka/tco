import type { RunStanding } from './aiRunHistory.js';
import { standingInLedger, type RunLedgerReading } from './RunLedgerService.js';

/** Where a run stands for its first report (LEV-565): what the run logs say, with the plugin's run ledger over it. */
export type ReportStanding =
  | { kind: 'newest' } |
  { kind: 'other-task'; because: string } |
  /** `currentRunId`: the run sure to be the task's newest, else null. */
  { kind: 'stale'; because: string; currentRunId: string | null } |
  { kind: 'untold'; because: string };

/** The ledger's word for a run that is over. */
const OVER = new Set(['stopped', 'interrupted']);

/**
 * The logs tell of runs that ended, on any computer the vault syncs to; the ledger tells of the runs of this computer
 * as they go, the ones still at work too. A ledger that is not there or cannot be read leaves the logs' answer as it is.
 */
export function reportStanding(logs: RunStanding, reading: RunLedgerReading, taskId: string, runId: string): ReportStanding {
  if (logs.kind === 'other-task') return { kind: 'other-task', because: `its log ${logs.logPath} is not of that task` };
  if (reading.kind !== 'read') return byLogs(logs, runId);
  const ledger = standingInLedger(reading.runs, taskId, runId);
  if (ledger.kind === 'unlisted') return byLogs(logs, runId);
  const { path } = reading;
  if (ledger.kind === 'other-task') return { kind: 'other-task', because: `the run ledger ${path} lists it as a run of ${ledger.run.taskId}` };

  // The newest run the logs name is sure only where the ledger does not know better: one it lists is of this computer,
  // and it lists the runs of a task in the order they started.
  const logged = logs.kind === 'stale' ? logs.currentRunId : null;
  const elsewhere = logged !== null && !reading.runs.some(run => run.runId === logged) ? logged : null;
  const { run, newest } = ledger;
  const over = OVER.has(run.status) ? `the run ledger ${path} says ${run.status}` : null;
  if (newest !== null) {
    const because = over ?? `a newer run of the task, ${newest.runId}, is in the run ledger ${path}`;
    return { kind: 'stale', because, currentRunId: elsewhere === null ? newest.runId : null };
  }
  if (over !== null) return { kind: 'stale', because: over, currentRunId: elsewhere };
  if (logs.kind === 'stale') return { kind: 'stale', because: logs.because, currentRunId: elsewhere };
  // The ledger lists the run as the task's newest on this computer: no log of it is to be expected yet.
  if (logs.kind === 'newest' || logs.doubts.length === 0) return { kind: 'newest' };
  return { kind: 'untold', because: logs.doubts.join('; ') };
}

/** The logs' answer alone, as tco gave it before it read the ledger. */
function byLogs(logs: Exclude<RunStanding, { kind: 'other-task' }>, runId: string): ReportStanding {
  if (logs.kind !== 'untold') return logs;
  const doubts = logs.unlogged ? [`no AI run log has run_id ${runId}`, ...logs.doubts] : logs.doubts;
  return { kind: 'untold', because: doubts.join('; ') };
}
