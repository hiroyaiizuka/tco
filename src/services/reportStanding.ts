import type { LedgerStarts, RunStanding } from './aiRunHistory.js';
import { standingInLedger, type RunLedgerReading } from './RunLedgerService.js';

/** Where a run stands for its first report (LEV-565): what the run logs say, with the plugin's run ledger over it. */
export type ReportStanding =
  { kind: 'newest' } |
  { kind: 'other-task'; because: string } |
  /** `currentRunId`: the run sure to be the task's newest, else null. */
  { kind: 'stale'; because: string; currentRunId: string | null } |
  { kind: 'untold'; because: string };

/** The ledger's word for a run that is over. `stopping` is not: the run may still end its work and report it. */
const OVER = new Set(['stopped', 'interrupted']);

/** The starts the ledger adds to the logs (standingOf): none from a ledger tco cannot read. */
export function ledgerStarts(reading: RunLedgerReading, taskId: string, runId: string): LedgerStarts | undefined {
  if (reading.kind !== 'read') return undefined;
  const at = (time: string | null): number | null => (time === null ? null : Date.parse(time));
  const own = reading.runs.find(run => run.runId === runId && run.taskId === taskId);
  const runs = reading.runs.flatMap(run => (run.runId !== runId && run.taskId === taskId && run.startedAt !== null ? [{ runId: run.runId, at: Date.parse(run.startedAt) }] : []));
  return { path: reading.path, start: at(own?.startedAt ?? null), runs };
}

/**
 * `logs` is standingOf with the ledger's starts (ledgerStarts), so it already compares the runs of the ledger by time
 * with those of the logs, and names a current run only when it is sure. Over it the ledger says, for a run it lists,
 * whether it is another task's, over, or followed by a run of its task: the order the ledger keeps is this
 * computer's, whatever its clock did. A ledger tco cannot read leaves the logs' answer as it was.
 */
export function reportStanding(logs: RunStanding, reading: RunLedgerReading, taskId: string, runId: string): ReportStanding {
  if (logs.kind === 'other-task') return { kind: 'other-task', because: `its log ${logs.logPath} is not of that task` };
  if (reading.kind !== 'read') return byLogs(logs, runId);
  const ledger = standingInLedger(reading.runs, taskId, runId);
  if (ledger.kind === 'unlisted') return byLogs(logs, runId);
  const { path } = reading;
  if (ledger.kind === 'other-task') return { kind: 'other-task', because: `the run ledger ${path} lists it as a run of ${ledger.run.taskId}` };

  const { run, newest } = ledger;
  const currentRunId = logs.kind === 'stale' ? logs.currentRunId : null;
  if (OVER.has(run.status)) return { kind: 'stale', because: `the run ledger ${path} says ${run.status}`, currentRunId };
  if (newest !== null) return { kind: 'stale', because: `a newer run of the task, ${newest.runId}, is in the run ledger ${path}`, currentRunId };
  if (logs.kind === 'stale') return logs;
  // The ledger lists the run as the task's newest on this computer: no log of it is to be expected yet.
  if (logs.kind === 'newest' || logs.doubts.length === 0) return { kind: 'newest' };
  return { kind: 'untold', because: logs.doubts.join('; ') };
}

/** The logs' answer, with no word from the ledger on the run itself. */
function byLogs(logs: Exclude<RunStanding, { kind: 'other-task' }>, runId: string): ReportStanding {
  if (logs.kind !== 'untold') return logs;
  const doubts = logs.unlogged ? [`no AI run log has run_id ${runId}`, ...logs.doubts] : logs.doubts;
  return { kind: 'untold', because: doubts.join('; ') };
}
