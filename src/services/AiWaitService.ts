import { isDeepStrictEqual } from 'node:util';
import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import type { FrontmatterService } from './FrontmatterService.js';
import { ownersAmong, type RunTask } from './aiRunHistory.js';
import { monthFolders, monthLogFiles, type AiRunLogEntry, type AiRunLogService } from './AiRunLogService.js';
import { aiReportFromBytes, aiReportPath, isReportRunId } from './aiRunReport.js';
import { isAlive, type RunLedgerReading, type RunLedgerService } from './RunLedgerService.js';
import {
  blankRun, isReturnedOpen, pickRun, settle, settleAgain, type LedgerLook, type OwnedLog, type ReportLook, type RunLook, type UnreadLog,
  type WaitRun, type WaitTarget,
} from './aiWaitSettle.js';
import type { RunNote } from './aiRunOwner.js';
import { TcoError } from '../utils/tcoError.js';

/** A clock that only goes forward (performance.now), and a way to pass time: tests give their own. */
export interface WaitClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const systemClock: WaitClock = {
  now: () => performance.now(),
  sleep: ms => new Promise(done => setTimeout(done, ms)),
};

const LOOK_EVERY_MS = 1000;
const NOTE_EVERY_MS = 15_000;
/** Reads of the ledger, its logs and reports in one look that may each find the ledger changed under them. */
const LOOK_TRIES = 3;
/** How often an unusable ledger is read before tco says so, and the pause between: it may be read as the plugin swaps it. */
const LEDGER_TRIES = 3;
const LEDGER_PAUSE_MS = 200;
/** How often a report another program holds is read in one look, with the same pause, before it is left out. */
const REPORT_TRIES = 3;

/**
 * Errors of a file or folder another program holds a moment (a lock, too many open files): it is read again. EPERM is
 * one only on Windows, where a file open in another program gives it; elsewhere it is a lasting refusal.
 */
const HELD_CODES = new Set(['EBUSY', 'EAGAIN', 'EMFILE', 'ENFILE', ...(process.platform === 'win32' ? ['EPERM'] : [])]);
const isHeld = (err: unknown): boolean => HELD_CODES.has((err as NodeJS.ErrnoException).code ?? '');

export interface WaitTask {
  taskId: string;
  title: string;
  note: RunNote;
}

export interface WaitRequest {
  tasks: WaitTask[];
  /** The run to wait for, with one task only. */
  runId?: string;
  any: boolean;
  timeoutMs: number;
  /** The timeout as the notes on stderr say it. */
  timeoutText: string;
  /** When the wait began by the wall clock: what was reported or written before it, and how long the ledger was quiet. */
  begunAt: Date;
}

export type WaitResult =
  | { kind: 'done' | 'replaced'; runs: WaitRun[] } |
  /** `quietLedgerSince`: the ledger's updatedAt when the plugin had not written it for long (isAlive), else null. */
  { kind: 'timed-out'; runs: WaitRun[]; quietLedgerSince: string | null };

interface WaitDeps {
  vault: VaultService;
  pathService: PathService;
  frontmatterService: FrontmatterService;
  aiRunLogService: AiRunLogService;
  runLedgerService: Pick<RunLedgerService, 'read'>;
  clock?: WaitClock;
  /** Where the notes that tco still waits go: a line each. */
  note: (line: string) => void;
}

/** Why a ledger read is of no use, or null when it is read. */
function unusable(reading: RunLedgerReading): string | null {
  switch (reading.kind) {
    case 'read': return null;
    case 'missing': return `There is no run ledger at ${reading.path} (it needs a TaskChute version that writes the run ledger)`;
    case 'broken': return `The run ledger ${reading.path} is not one tco can read`;
    case 'unknown-version': return `The run ledger ${reading.path} is of version ${reading.version}, which this tco does not know`;
    case 'unreadable': return `The run ledger${reading.path === null ? '' : ` ${reading.path}`} cannot be read: ${reading.reason}`;
  }
}

function lookOf(reading: RunLedgerReading): LedgerLook {
  const why = unusable(reading);
  return why === null && reading.kind === 'read'
    ? { kind: 'read', path: reading.path, updatedAt: reading.updatedAt, runs: reading.runs }
    : { kind: 'unusable', why: why ?? '' };
}

/** What of a ledger read the runs of these tasks depend on; `updatedAt` is not, as the plugin writes it every 30 s. */
function partOf(look: LedgerLook, taskIds: ReadonlySet<string>): unknown {
  return look.kind === 'read' ? look.runs.filter(run => run.taskId !== null && taskIds.has(run.taskId)) : look.why;
}

/**
 * The logs of the runs waited for. Each log is read once while it stays as it was (its mtime and size): the plugin
 * writes a log when its run ends, so after the first look only the folder listings and the files' stats are read.
 */
class RunLogs {
  private readonly known = new Map<string, { stamp: string; entry: AiRunLogEntry | null }>();

  constructor(private readonly vault: VaultService, private readonly logs: AiRunLogService) {}

  /** The logs with these run_ids, and the notes and month folders that could not be read on this look. */
  async withRunIds(runIds: ReadonlySet<string>): Promise<{ found: AiRunLogEntry[]; unread: UnreadLog[] }> {
    const found: AiRunLogEntry[] = [];
    const unread: UnreadLog[] = [];
    const seen = new Set<string>();
    const logsPath = this.logs.logsPath;
    const months = await monthFolders(this.vault, logsPath).catch((err: unknown) => {
      if (isHeld(err)) unread.push({ path: logsPath, month: null });
      return [];
    });
    for (const month of months) {
      const files = await monthLogFiles(this.vault, logsPath, month).catch((err: unknown) => {
        if (isHeld(err)) unread.push({ path: `${logsPath}/${month}`, month });
        return [];
      });
      for (const logPath of files) {
        seen.add(logPath);
        const entry = await this.entryAt(logPath);
        if (entry === 'unread') unread.push({ path: logPath, month });
        else if (entry !== null && entry.runId !== null && runIds.has(entry.runId)) found.push(entry);
      }
    }
    for (const path of this.known.keys()) if (!seen.has(path)) this.known.delete(path);
    return { found, unread };
  }

  private async entryAt(logPath: string): Promise<AiRunLogEntry | null | 'unread'> {
    let stamp: string;
    try {
      const { mtime, size } = await this.vault.stat(logPath);
      stamp = `${mtime}:${size}`;
    } catch (err) {
      this.known.delete(logPath);
      // Held a moment, else gone since the folder was listed or never to be read.
      return isHeld(err) ? 'unread' : null;
    }
    const known = this.known.get(logPath);
    if (known?.stamp === stamp) return known.entry;
    let entry: AiRunLogEntry | null;
    try {
      entry = await this.logs.entryAt(logPath);
    } catch (err) {
      // Not read (another program holds it): read again next look. One never to be read is no log while it stays as it is.
      if (isHeld(err)) {
        this.known.delete(logPath);
        return 'unread';
      }
      entry = null;
    }
    // One read while the plugin writes it is read again once the plugin is done, as its stamp then differs.
    this.known.set(logPath, { stamp, entry });
    return entry;
  }
}

/** Waits, reading only, until the runs of AI tasks end (LEV-483). Writes nothing and takes no lock. */
export class AiWaitService {
  private readonly clock: WaitClock;
  private readonly runLogs: RunLogs;

  constructor(private readonly deps: WaitDeps) {
    this.clock = deps.clock ?? systemClock;
    this.runLogs = new RunLogs(deps.vault, deps.aiRunLogService);
  }

  async wait(request: WaitRequest): Promise<WaitResult> {
    const startedAt = this.clock.now();
    const deadline = startedAt + request.timeoutMs;
    const notes = await this.targetsOf(request);
    const targets = [...notes.keys()];
    // By target: two tasks may come to one run, from one log named after both.
    const runs = new Map<WaitTarget, WaitRun>();
    const settled = new Map<WaitTarget, WaitRun>();
    // Of the runs settled while their terminal or chat was open, or with no log yet: the look they were settled by.
    const unfinished = new Map<WaitTarget, RunLook>();
    const quietSince = (ledger: LedgerLook): string | null =>
      (ledger.kind === 'read' && isQuiet(ledger.updatedAt, new Date(request.begunAt.getTime() + (this.clock.now() - startedAt))) ? ledger.updatedAt : null);
    let noted = startedAt;
    // A run was taken from the ledger, so it was read already.
    let ledgerRead = request.runId === undefined;
    let lastLedger: LedgerLook | null = null;
    for (;;) {
      const waiting = new Map([...notes].filter(([target]) => !settled.has(target)));
      const looks = await this.lookAt(waiting, ledgerRead);
      lastLedger = [...looks?.values() ?? []][0]?.ledger ?? lastLedger;
      ledgerRead ||= lastLedger?.kind === 'read';
      for (const target of waiting.keys()) {
        const read = looks?.get(target);
        if (read === undefined) continue;
        const look = { ...read, quietLedgerSince: quietSince(read.ledger) };
        const state = settle(target, look);
        if (state.kind === 'other-task') {
          throw new TcoError('conflict', `${target.title} (${target.taskId}) has no run ${target.runId}: ${state.because}.`, {
            details: { reason: 'not_running' },
          });
        }
        runs.set(target, state.run);
        if (state.kind !== 'done') continue;
        settled.set(target, state.run);
        if (isReturnedOpen(state.run) || look.logs.every(({ owner }) => owner === 'other')) unfinished.set(target, look);
      }
      const shown = targets.map(target => settled.get(target) ?? runs.get(target) ?? blankRun(target));
      const replaced = shown.filter(run => !run.done && run.newRunId !== null);
      const ended = shown.filter(run => run.done);
      if (request.any ? ended.length > 0 : ended.length === shown.length) {
        // One settled so in an earlier look may have been closed or logged since: it is looked at once more.
        const earlier = new Map([...notes].filter(([target]) => unfinished.has(target) && !waiting.has(target)));
        const again = await this.lookAt(earlier, ledgerRead);
        const latest = targets.map((target, i) => {
          const [before, look] = [unfinished.get(target), again?.get(target)];
          return (before && look && settleAgain(target, before, { ...look, quietLedgerSince: quietSince(look.ledger) })) ?? shown[i];
        });
        return { kind: 'done', runs: latest };
      }
      if (request.any ? replaced.length === shown.length : replaced.length > 0) return { kind: 'replaced', runs: shown };

      const now = this.clock.now();
      if (now >= deadline) {
        // The plugin writes the ledger while a run it lists is at work: one quiet without such a run is no news.
        const listedOpen = shown.some(run => !run.done && !run.warnings?.some(({ code }) => code === 'not-in-ledger'));
        const quietLedgerSince = listedOpen && lastLedger !== null ? quietSince(lastLedger) : null;
        return { kind: 'timed-out', runs: shown, quietLedgerSince };
      }
      if (now - noted >= NOTE_EVERY_MS) {
        noted = now;
        this.deps.note(`tco ai wait: ${ended.length} of ${shown.length} runs done, ${spoken(now - startedAt)} of ${request.timeoutText}`);
      }
      // The last look is at the deadline: a run that ends just then is not missed.
      await this.clock.sleep(Math.min(LOOK_EVERY_MS, deadline - now));
    }
  }

  /**
   * The runs to wait for, chosen once: the one given, or the one pickRun takes from the ledger, else the last logged.
   * Each with the note of its task, which tells whose run a log is.
   */
  private async targetsOf({ tasks, runId, begunAt }: WaitRequest): Promise<Map<WaitTarget, RunTask>> {
    const owned = (target: WaitTarget, note: RunNote): [WaitTarget, RunTask] => [target, { ...note, taskId: target.taskId }];
    if (runId !== undefined) return new Map(tasks.map(({ taskId, title, note }) => owned({ taskId, title, runId, picked: null }, note)));
    const at = begunAt.toISOString();
    const ledger = await this.usableLedger();
    if (ledger.kind !== 'read') {
      throw new TcoError('conflict', `${ledger.why}, so tco cannot tell which run to wait for. Give the run with --run <runId>.`, {
        details: { reason: 'run_record_unavailable' },
      });
    }
    const targets = new Map<WaitTarget, RunTask>();
    for (const { taskId, title, note } of tasks) {
      const picked = pickRun(ledger.runs, taskId);
      if (picked !== null) {
        targets.set(...owned({ taskId, title, runId: picked.runId, picked: { at, endedBefore: picked.endedBeforeWait } }, note));
        continue;
      }
      const latest = await this.deps.aiRunLogService.latestEntry(note);
      if (latest?.runId == null) {
        const logs = latest === null
          ? `neither the run ledger ${ledger.path} nor a log in the vault has one`
          : `the run ledger ${ledger.path} has none, and its last log ${latest.run.logPath} has no run_id (an older TaskChute wrote it)`;
        throw new TcoError('conflict', `${title} (${taskId}) has no AI run on this computer: ${logs}.`, { details: { reason: 'not_running' } });
      }
      targets.set(...owned({ taskId, title, runId: latest.runId, picked: { at, endedBefore: true } }, note));
    }
    return targets;
  }

  private async usableLedger(): Promise<LedgerLook> {
    let look = lookOf(await this.deps.runLedgerService.read());
    for (let tries = 1; look.kind !== 'read' && tries < LEDGER_TRIES; tries++) {
      await this.clock.sleep(LEDGER_PAUSE_MS);
      look = lookOf(await this.deps.runLedgerService.read());
    }
    return look;
  }

  /**
   * One look at every run waited for: the ledger, the logs and the reports, then the ledger again. When the runs of
   * these tasks changed in the ledger meanwhile, it looks again, so the log of one run is never put with the ledger of
   * another (LEV-538 2-2). A ledger read before that cannot be read now (the plugin swapping it in, a lock on Windows)
   * is looked at again a moment later, and taken as it is on the last try. Null when the runs kept changing.
   */
  private async lookAt(waiting: ReadonlyMap<WaitTarget, RunTask>, ledgerRead: boolean): Promise<Map<WaitTarget, Omit<RunLook, 'quietLedgerSince'>> | null> {
    const targets = [...waiting.keys()];
    if (targets.length === 0) return new Map();
    const taskIds = new Set(targets.map(({ taskId }) => taskId));
    const runIds = new Set(targets.map(({ runId }) => runId));
    let before = lookOf(await this.deps.runLedgerService.read());
    for (let tries = 0; tries < LOOK_TRIES; tries++) {
      const { found: logs, unread } = await this.runLogs.withRunIds(runIds);
      const reports = await Promise.all(targets.map(({ runId }) => this.reportOf(runId)));
      const after = lookOf(await this.deps.runLedgerService.read());
      const lost = ledgerRead && (before.kind !== 'read' || after.kind !== 'read') && tries < LOOK_TRIES - 1;
      if (lost) await this.clock.sleep(LEDGER_PAUSE_MS);
      else if (isDeepStrictEqual(partOf(before, taskIds), partOf(after, taskIds))) {
        // Whose run a log is, as tco ai report tells it; made anew each look, as a note held a moment is read again.
        const owned = await Promise.all([...waiting].map(([{ runId }, task]) => {
          const ownerOf = ownersAmong(this.deps, task);
          return Promise.all(logs.filter(entry => entry.runId === runId).map(async (log): Promise<OwnedLog> => ({ log, owner: await ownerOf(log) })));
        }));
        return new Map(targets.map((target, i) => [target, { ledger: after, logs: owned[i], unread, report: reports[i] }]));
      }
      before = after;
    }
    return null;
  }

  private async reportOf(runId: string): Promise<ReportLook> {
    if (!isReportRunId(runId)) return { kind: 'none' };
    const path = aiReportPath(this.deps.pathService.getAiLogsPath(), runId);
    let bytes: Buffer | undefined;
    for (let tries = 1; bytes === undefined; tries++) {
      try {
        bytes = await this.deps.vault.readFileBytes(path);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'none' };
        if (!isHeld(err) || tries >= REPORT_TRIES) {
          return { kind: 'unreadable', why: `tco cannot read the AI run report ${path} (${err instanceof Error ? err.message : String(err)}), and left it as it is.` };
        }
        await this.clock.sleep(LEDGER_PAUSE_MS);
      }
    }
    try {
      return { kind: 'read', path, report: aiReportFromBytes(bytes, path) };
    } catch (err) {
      return { kind: 'unreadable', why: (err as Error).message };
    }
  }
}

/** A ledger the plugin last wrote over isAlive's span before `now`; not one written after it (a clock set back). */
function isQuiet(updatedAt: string, now: Date): boolean {
  return !isAlive(updatedAt, now) && Date.parse(updatedAt) < now.getTime();
}

/** `45s`, `2m05s`. */
export function spoken(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, '0')}s`;
}
