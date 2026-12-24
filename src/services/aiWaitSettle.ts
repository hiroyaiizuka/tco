import { newestFirst, type AiRunLogEntry } from './AiRunLogService.js';
import type { LogOwner } from './aiRunHistory.js';
import type { AiReportOutcome, AiRunReport } from './aiRunReport.js';
import { durationOf } from './aiRunTotals.js';
import { endedAtOf, standingInLedger, type LedgerRun } from './RunLedgerService.js';

/**
 * Where one run `tco ai wait` waits for stands, from one read of the run ledger, the run's logs and its report (LEV-483,
 * LEV-538 3). No I/O here: AiWaitService reads, this decides.
 */

export const WAIT_WARNING_CODES = [
  'ended-before-wait',
  'may-still-run',
  'terminal-still-open',
  'log-unavailable',
  'report-unreadable',
  'not-in-ledger',
] as const;
export type WaitWarningCode = (typeof WAIT_WARNING_CODES)[number];

export interface WaitWarning {
  code: WaitWarningCode;
  message: string;
}

/** One run as `tco ai wait --json` lists it. The fields `tco ai logs` has too mean the same there. */
export interface WaitRun {
  taskId: string;
  runId: string;
  title: string;
  done: boolean;
  queued: boolean;
  status: string | null;
  outcome: AiReportOutcome | null;
  summary: string | null;
  artifacts: string[];
  startedAt: string | null;
  endedAt: string | null;
  durationSec: number | null;
  costUsd: number | null;
  exitCode: number | null;
  /** The run of the same task that started after this one last, by this computer's ledger. */
  newRunId: string | null;
  /** Only when there is one. */
  warnings?: WaitWarning[];
}

/** The run waited for, fixed when the wait begins and never changed after. */
export interface WaitTarget {
  taskId: string;
  title: string;
  runId: string;
  /** Null when --run gave the run. Else when the wait began (UTC), and whether the run picked had ended by then. */
  picked: { at: string; endedBefore: boolean } | null;
}

export type LedgerLook =
  | { kind: 'read'; path: string; updatedAt: string; runs: readonly LedgerRun[] } |
  /** Missing, broken, of a later version or unreadable: `why` says which. */
  { kind: 'unusable'; why: string };

export type ReportLook =
  | { kind: 'none' } |
  { kind: 'read'; path: string; report: AiRunReport } |
  { kind: 'unreadable'; why: string };

/** A log note, or a folder of them, tco could not read on a look; `month` is its YYYY-MM folder, null for the Logs folder. */
export interface UnreadLog {
  path: string;
  month: string | null;
}

/** A log with the run_id waited for, and whose run it is as tco ai report tells it (ownersAmong). */
export interface OwnedLog {
  log: AiRunLogEntry;
  owner: LogOwner;
}

/** One read of what tells of the run: `logs` are those with its run_id, of any task. */
export interface RunLook {
  ledger: LedgerLook;
  logs: readonly OwnedLog[];
  /** What of the logs tco could not read on this look: one may be the log of this run. */
  unread: readonly UnreadLog[];
  report: ReportLook;
  /** The ledger's updatedAt when the plugin had not written it for long (isAlive), else null. */
  quietLedgerSince: string | null;
}

export type Settled =
  | { kind: 'waiting' | 'done' | 'replaced'; run: WaitRun } |
  /** The run is another task's: waiting for it as this task's would return that task's result. */
  { kind: 'other-task'; because: string };

/** The log values the plugin writes once a run's log is saved, or that it has none to save. */
const SETTLED_LOGS = new Set<string | null>(['saved', 'failed', 'none']);

/** The modes in which a run stays open once its AI's work is done, until a person closes it: what stays, and what they close. */
const OPEN_AFTER_WORK = new Map([
  ['terminal', { stays: 'its terminal', closed: 'its tab' }],
  ['chat', { stays: 'its chat', closed: 'its chat' }],
]);

/** What stays open once this run's work is done; undefined for a run that ends with its process. */
const openAfterWork = (run: LedgerRun) => (run.endsWithProcess === true ? undefined : OPEN_AFTER_WORK.get(run.mode));

const timeOf = (iso: string | null): number => (iso === null ? NaN : Date.parse(iso));

/** Whole seconds from `startedAt` to `endedAt`; null without both, or with an end before the start. */
function secondsBetween(startedAt: string | null, endedAt: string | null): number | null {
  const span = timeOf(endedAt) - timeOf(startedAt);
  return span >= 0 ? Math.round(span / 1000) : null;
}

/**
 * The run of the task in the ledger that started after `start`, last: one the plugin started after this one, on this
 * computer. A log alone never tells of one: another computer's clock may be off.
 */
function newerRun(ledger: LedgerLook, target: WaitTarget, start: string | null): string | null {
  const from = timeOf(start);
  if (ledger.kind !== 'read' || Number.isNaN(from)) return null;
  let newest: LedgerRun | null = null;
  for (const run of ledger.runs) {
    if (run.taskId !== target.taskId || run.runId === target.runId) continue;
    const at = timeOf(run.startedAt);
    if (at > from && (newest === null || at > timeOf(newest.startedAt))) newest = run;
  }
  return newest?.runId ?? null;
}

/** What the report says, when it is this run's; else why it is left out. */
function reportOf(look: ReportLook, target: WaitTarget): { report: AiRunReport | null; fault: string | null } {
  switch (look.kind) {
    case 'none': return { report: null, fault: null };
    case 'unreadable': return { report: null, fault: look.why };
    case 'read': {
      const { report, path } = look;
      if (report.taskId === target.taskId && report.runId === target.runId) return { report, fault: null };
      return { report: null, fault: `${path} is the report of ${report.taskId} (${report.runId}), not of ${target.taskId} (${target.runId}).` };
    }
  }
}

interface Reading {
  listed: LedgerRun | null;
  log: AiRunLogEntry | null;
  report: AiRunReport | null;
}

/**
 * The run as `--json` lists it, its fields in the order of the docs' example, from its ledger entry and, when they are
 * to be used, its log and report. The one place a WaitRun is made.
 */
function runOf(target: WaitTarget, { listed, log, report }: Reading, end: { done: boolean; newRunId: string | null },
  warnings: readonly WaitWarning[] = []): WaitRun {
  const endedAt = log?.run.endedAt ?? (listed === null ? null : endedAtOf(listed));
  const logged = log === null ? null : durationOf(log);
  return {
    taskId: target.taskId,
    runId: target.runId,
    title: target.title,
    done: end.done,
    queued: listed !== null && listed.startedAt === null && endedAtOf(listed) === null,
    status: log?.run.status ?? listed?.status ?? null,
    outcome: report?.outcome ?? null,
    summary: report?.summary ?? null,
    artifacts: report?.artifacts ?? [],
    startedAt: log?.run.startedAt ?? listed?.startedAt ?? null,
    endedAt,
    durationSec: logged ?? (listed === null ? null : secondsBetween(listed.startedAt, endedAtOf(listed))),
    costUsd: log?.run.costUsd ?? null,
    exitCode: log?.run.exitCode ?? null,
    newRunId: end.newRunId,
    ...(warnings.length === 0 ? {} : { warnings: [...warnings] }),
  };
}

/** A run nothing was read of yet. */
export function blankRun(target: WaitTarget): WaitRun {
  return runOf(target, { listed: null, log: null, report: null }, { done: false, newRunId: null });
}

/** Whose run a log of another task's run is, as messages say it. */
function strayOwner({ claim }: AiRunLogEntry): string {
  switch (claim.by) {
    case 'taskId': return claim.taskId;
    case 'nobody': return 'no task (a shell session)';
    case 'path': return `another task (its task_path is ${claim.taskPath})`;
    case 'name': return 'another task';
  }
}

/**
 * The log of this run, the one the plugin wrote last when there are several (newestFirst), with one that names no
 * task among them; one of another task's run; and whether a log says the run is of this task.
 */
function ownLogOf(logs: readonly OwnedLog[]): { log: AiRunLogEntry | null; stray: AiRunLogEntry | null; owned: boolean } {
  const own = logs.filter(({ owner }) => owner !== 'other').map(({ log }) => log);
  const stray = logs.find(({ owner }) => owner === 'other')?.log ?? null;
  return { log: own.sort(newestFirst)[0] ?? null, stray, owned: logs.some(({ owner }) => owner === 'this') };
}

const hasWarning = (run: WaitRun, code: WaitWarningCode): boolean => run.warnings?.some(warning => warning.code === code) === true;

/** Whether the run was settled by its report, its terminal or chat not known to be closed. */
export const isReturnedOpen = (run: WaitRun): boolean => hasWarning(run, 'terminal-still-open');

/**
 * A run settled by the look `before`, as the later `look` has it: closed or logged since. It stays as `before` has it
 * when `look` tells no more, as while its log is being saved, or without the ledger, which alone tells that it is over;
 * and when it had ended and still has no log, as the ledger may give it a later end then (its tab closed).
 * A report read by `before` is kept; else that of `look` is taken, whatever else `look` tells, as is a newer run it lists.
 */
export function settleAgain(target: WaitTarget, before: RunLook, look: RunLook): WaitRun | null {
  const report = before.report.kind === 'read' ? before.report : look.report;
  const [was, is] = [settle(target, { ...before, report }), settle(target, { ...look, report })];
  if (was.kind !== 'done') return null;
  const kept = { ...was.run, newRunId: newerRun(look.ledger, target, was.run.startedAt) ?? was.run.newRunId };
  if (is.kind !== 'done' || hasWarning(is.run, 'not-in-ledger')) return kept;
  const logged = ownLogOf(look.logs).log !== null && !hasWarning(is.run, 'log-unavailable');
  return logged || isReturnedOpen(was.run) ? is.run : kept;
}

/** Where the run waited for stands in `look`. */
export function settle(target: WaitTarget, look: RunLook): Settled {
  const listing = look.ledger.kind === 'read' ? standingInLedger(look.ledger.runs, target.taskId, target.runId) : null;
  const { log, stray, owned } = ownLogOf(look.logs);
  // Whose run it is, a log that says it is this task's tells before the ledger does, as for tco ai report (reportStanding).
  const listedElsewhere = listing?.kind === 'other-task' ? listing.run.taskId : null;
  if (listedElsewhere !== null && look.ledger.kind === 'read' && !owned) {
    return { kind: 'other-task', because: `${target.runId} is a run of ${listedElsewhere} in the run ledger ${look.ledger.path}` };
  }
  const listed = listing?.kind === 'listed' ? listing.run : null;
  if (listed === null && log === null && stray !== null) {
    return { kind: 'other-task', because: `its log ${stray.run.logPath} is of ${strayOwner(stray)}` };
  }
  const { report, fault } = reportOf(look.report, target);
  const warnings: WaitWarning[] = [];
  if (fault !== null) {
    warnings.push({ code: 'report-unreadable', message: `The report of this run was left out: ${fault}` });
  }
  return listed === null
    ? settleUnlisted(target, look.ledger, listedElsewhere, log, report, warnings)
    : settleListed(target, look, listed, { log, stray }, report, warnings);
}

/**
 * Whether the log of a run that started at `startedAt` may be in what could not be read. The plugin puts a log in the
 * folder of the month the run started, by its own time zone: that month by UTC, or the one before or after.
 */
function mayHoldLog({ month }: UnreadLog, startedAt: string | null): boolean {
  const start = timeOf(startedAt);
  if (month === null || Number.isNaN(start)) return true;
  const [year, monthOfYear] = month.split('-').map(Number);
  const startDate = new Date(start);
  return Math.abs(year * 12 + monthOfYear - (startDate.getUTCFullYear() * 12 + startDate.getUTCMonth() + 1)) <= 1;
}

function settleListed(target: WaitTarget, look: RunLook, listed: LedgerRun, { log, stray }: Pick<ReturnType<typeof ownLogOf>, 'log' | 'stray'>,
  report: AiRunReport | null, warnings: WaitWarning[]): Settled {
  const { ledger } = look;
  const unread = look.unread.filter(one => mayHoldLog(one, listed.startedAt)).map(({ path }) => path);
  const processEnded = listed.endedAt !== null;
  const waiting = (): Settled => ({ kind: 'waiting', run: runOf(target, { listed, log: null, report }, { done: false, newRunId: null }, warnings) });
  // A log being saved, or in a state this tco does not know, is no end yet.
  if (processEnded && !SETTLED_LOGS.has(listed.log)) return waiting();
  const logDue = processEnded ? listed.log === 'saved' : listed.cliEndedAt !== undefined;
  if (logDue && log === null && unread.length > 0) {
    const what = `${unread[0]}${unread.length > 1 ? ` and ${unread.length - 1} more` : ''}`;
    warnings.push({
      code: 'log-unavailable',
      message: `${processEnded ? 'The run ledger says the log of this run was saved' : 'The CLI of this run ended'}, yet tco could not read ${what} ` +
        '(another program may hold it): it reads again on the next look.',
    });
    return waiting();
  }

  if (processEnded || listed.cliEndedAt !== undefined) {
    const lost = processEnded && (listed.log === 'failed' || (listed.log === 'saved' && log === null));
    if (lost) {
      warnings.push({
        code: 'log-unavailable',
        message: listed.log === 'failed'
          ? 'The plugin could not save the log of this run: its cost and exit code are not known.'
          : `The run ledger says the log of this run was saved, yet ${stray === null
            ? `no log in the vault has run_id ${target.runId}`
            : `its log ${stray.run.logPath} is of ${strayOwner(stray)}`}: its cost and exit code are not known.`,
      });
    } else if (!processEnded && log === null) {
      // The plugin writes the log as the CLI ends, after the ledger says so; the ledger keeps no word of that log.
      warnings.push({
        code: 'log-unavailable',
        message: `The CLI of this run ended, yet no log in the vault has run_id ${target.runId} so far: its cost and exit code are not known. See tco ai logs in a moment.`,
      });
    }
    return done(target, ledger, listed, lost ? null : log, report, warnings);
  }

  const open = openAfterWork(listed);
  if (open !== undefined && report !== null) {
    // The ledger Obsidian leaves as it quits says running of a run at work no more. Either message holds once it is
    // closed too: this answer stays when a later look tells no more (settleAgain).
    warnings.push({
      code: 'terminal-still-open',
      message: look.quietLedgerSince === null
        ? `The run reported its work done while ${open.stays} was open, so this answer has no end, time or cost: see tco ai logs once ${open.closed} is closed.`
        : `The run reported its work done, but whether ${open.stays} is still open is not known from the run ledger tco read, last written at ${look.quietLedgerSince}, ` +
          'over 3 minutes before: Obsidian may have quit. This answer has no end, time or cost: see tco ai logs later.',
    });
    return done(target, ledger, listed, null, report, warnings);
  }

  const newRunId = newerRun(ledger, target, listed.startedAt);
  return { kind: newRunId === null ? 'waiting' : 'replaced', run: runOf(target, { listed, log: null, report }, { done: false, newRunId }, warnings) };
}

/** A run picked without --run that reported before the wait began: its report is of work done before then. */
function reportedBeforeWait(target: WaitTarget, report: AiRunReport): boolean {
  return target.picked !== null && timeOf(report.reportedAt) < timeOf(target.picked.at);
}

function settleUnlisted(target: WaitTarget, ledger: LedgerLook, listedElsewhere: string | null, log: AiRunLogEntry | null,
  report: AiRunReport | null, warnings: WaitWarning[]): Settled {
  warnings.push({ code: 'not-in-ledger', message: unlistedWhy(target, ledger, listedElsewhere) });
  if (log === null) return { kind: 'waiting', run: runOf(target, { listed: null, log: null, report }, { done: false, newRunId: null }, warnings) };
  return done(target, ledger, null, log, report, warnings);
}

function unlistedWhy(target: WaitTarget, ledger: LedgerLook, listedElsewhere: string | null): string {
  const unknown = 'cannot tell whether a newer run replaced it.';
  if (ledger.kind !== 'read') return `${ledger.why}, so tco waits for the log of this run alone and ${unknown}`;
  if (listedElsewhere !== null) {
    return `The run ledger ${ledger.path} lists this run as one of ${listedElsewhere}, yet its log is of this task: tco follows the log, as tco ai report does, and ${unknown}`;
  }
  // A run the wait took from the log had ended; the plugin keeps an ended run in the ledger for a week.
  if (target.picked?.endedBefore === true) return `The run ledger ${ledger.path} no longer lists this run (it keeps an ended run for a week), so tco reads its log alone and ${unknown}`;
  return `The run ledger ${ledger.path} does not list this run (another window, or another computer, may run it), so tco waits for its log alone and ${unknown}`;
}

function done(target: WaitTarget, ledger: LedgerLook, listed: LedgerRun | null, log: AiRunLogEntry | null, report: AiRunReport | null,
  warnings: WaitWarning[]): Settled {
  const reading = { listed, log, report };
  // By the ledger's start only: a log may be of another computer's clock.
  const end = { done: true, newRunId: listed === null ? null : newerRun(ledger, target, listed.startedAt) };
  const { status, endedAt } = runOf(target, reading, end);
  if (status === 'interrupted') {
    warnings.push({
      code: 'may-still-run',
      message: 'The run is interrupted, which is no proof its AI stopped (Obsidian quit or reloaded while it ran): do not start it again before you know it ended.',
    });
  }
  const open = listed === null ? undefined : openAfterWork(listed);
  if (target.picked?.endedBefore === true) {
    warnings.push({
      code: 'ended-before-wait',
      message: `This run had ended${endedAt === null ? '' : ` (at ${endedAt})`} before the wait began. To wait for a run you started, give --run <runId>.`,
    });
  } else if (open !== undefined && report !== null && reportedBeforeWait(target, report)) {
    // Also of one closed since: its report is no newer for that.
    warnings.push({
      code: 'ended-before-wait',
      message: `This run had reported its work done (at ${report.reportedAt}) before the wait began: its report tells nothing of an instruction given to it after that. ` +
        'tco ai wait cannot wait for such a follow-up, as the runId stays the same and --run returns this same report: ' +
        `ask the person, or look at ${open.stays} if it is still open. To wait for another run you started, give --run with the runId of that run.`,
    });
  }
  return { kind: 'done', run: runOf(target, reading, end, warnings) };
}

/**
 * The run of the task to wait for when no --run is given: the newest one at work (a queued one before those that
 * started), else the newest that ended, which `endedBeforeWait` marks. A run whose CLI ended is not at work.
 */
export function pickRun(runs: readonly LedgerRun[], taskId: string): { runId: string; endedBeforeWait: boolean } | null {
  const own = runs.filter(run => run.taskId === taskId);
  const atWork = own.filter(run => endedAtOf(run) === null);
  const newest = (among: LedgerRun[], order: (run: LedgerRun) => number): LedgerRun | null =>
    among.reduce<LedgerRun | null>((last, run) => (last === null || order(run) >= order(last) ? run : last), null);
  const open = newest(atWork, run => (run.startedAt === null ? Infinity : timeOf(run.startedAt)));
  if (open !== null) return { runId: open.runId, endedBeforeWait: false };
  const ended = newest(own, run => timeOf(endedAtOf(run)));
  return ended === null ? null : { runId: ended.runId, endedBeforeWait: true };
}
