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

/**
 * The starts the ledger adds to the logs (standingOf): none from a ledger tco cannot read. When it lists the run, a
 * run listed before it that started after it, or after it that started before, is set aside: the order and the times
 * disagree, so which is newer cannot be told.
 */
export function ledgerStarts(reading: RunLedgerReading, taskId: string, runId: string): LedgerStarts | undefined {
  if (reading.kind !== 'read') return undefined;
  const ofTask = reading.runs.filter(run => run.taskId === taskId);
  const index = ofTask.findIndex(run => run.runId === runId);
  const startOf = (time: string | null): number | null => (time === null ? null : Date.parse(time));
  const start = index < 0 ? null : startOf(ofTask[index].startedAt);
  const runs: Array<{ runId: string; at: number }> = [];
  const aside: string[] = [];
  ofTask.forEach((run, i) => {
    const at = startOf(run.startedAt);
    if (i === index || at === null) return;
    const disordered = start !== null && (i < index ? at > start : at < start);
    if (disordered) aside.push(run.runId);
    else runs.push({ runId: run.runId, at });
  });
  return { path: reading.path, start, runs, aside };
}

/**
 * `logs` is standingOf with the ledger's starts (ledgerStarts): it compares the runs of the ledger and of the logs by
 * the time each started, and names a current run only when it is sure. Over it the ledger says, for a run it lists,
 * whether it is another task's or over, and that no log of it is to be expected yet. A ledger tco cannot read leaves
 * the logs' answer as it was.
 */
export function reportStanding(
  logs: RunStanding,
  reading: RunLedgerReading,
  starts: LedgerStarts | undefined,
  taskId: string,
  runId: string,
): ReportStanding {
  if (logs.kind === 'other-task') return { kind: 'other-task', because: `its log ${logs.logPath} is not of that task` };
  if (reading.kind !== 'read') return byLogs(logs, runId);
  const ledger = standingInLedger(reading.runs, taskId, runId);
  if (ledger.kind === 'unlisted') return byLogs(logs, runId);
  const { path } = reading;
  if (ledger.kind === 'other-task') return { kind: 'other-task', because: `the run ledger ${path} lists it as a run of ${ledger.run.taskId}` };

  const { status } = ledger.run;
  const currentRunId = logs.kind === 'stale' ? logs.currentRunId : null;
  if (OVER.has(status)) return { kind: 'stale', because: `the run ledger ${path} says ${status}`, currentRunId };
  if (logs.kind === 'stale') return logs;
  // The ledger lists the run on this computer: no log of it is to be expected yet.
  const aside = starts?.aside ?? [];
  const doubts = [
    ...(logs.kind === 'untold' ? logs.doubts : []),
    ...(aside.length > 0 ? [`the run ledger ${path} lists ${aside.join(', ')} in another order than when they started`] : []),
  ];
  return doubts.length === 0 ? { kind: 'newest' } : { kind: 'untold', because: doubts.join('; ') };
}

/** The logs' answer, with no word from the ledger on the run itself. */
function byLogs(logs: Exclude<RunStanding, { kind: 'other-task' }>, runId: string): ReportStanding {
  if (logs.kind !== 'untold') return logs;
  const doubts = logs.unlogged ? [`no AI run log has run_id ${runId}`, ...logs.doubts] : logs.doubts;
  return { kind: 'untold', because: doubts.join('; ') };
}
