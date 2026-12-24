import { constants } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { utcTimeOf } from '../utils/date.js';
import { isObject } from '../utils/object.js';
import { runLedgerFile } from '../utils/security.js';

/**
 * The run ledger the TaskChute plugin keeps of its AI runs, one JSON file per vault outside it (LEV-563, plugin PR 403, not released yet):
 * which runs are at work, and how the latest ones ended. The plugin writes it; tco only reads it. The form here is the
 * plugin's `runLedgerFormat.ts` of PR 403 (`f5be493c`).
 */

/** The one version of the ledger's form this tco reads. */
export const RUN_LEDGER_SCHEMA_VERSION = 1;

/**
 * The key of the time the AI's CLI ended (LEV-607). A conversation keeps its run `running` until its shell ends,
 * but the plugin counts it at work no more from then, and may start another run of the task.
 */
export const CLI_ENDED_AT_KEY = 'cliEndedAt';

/**
 * The key the plugin sets to true on a run whose AI process is its work (LEV-607, a talk with the AI in a terminal):
 * that run ends when the CLI does, whatever it reported before.
 */
export const ENDS_WITH_PROCESS_KEY = 'endsWithProcess';

/**
 * The plugin writes the ledger every 30 s (BEAT_MS) while a run is not settled. One quiet for longer than this may be
 * from a plugin at work no more (LEV-538: Obsidian quit, AI tasks turned off, an older version): what it says of runs
 * at work is no longer known to be so.
 */
const QUIET_MS = 180_000;

/**
 * Whether the ledger, written at `updatedAt`, still tells which runs are at work at `now`. One written after `now` is,
 * as the plugin writes on while a command reads (`now` is when it began), but not one from much later: a clock set back.
 */
export function isAlive(updatedAt: string, now: Date): boolean {
  return Math.abs(now.getTime() - Date.parse(updatedAt)) <= QUIET_MS;
}

/** The plugin keeps a week of runs, some kilobytes: a file larger than this is no ledger it wrote. */
const MAX_LEDGER_BYTES = 8 * 1024 * 1024;

/**
 * One run as the ledger lists it. A value tco does not know (a new `status`, say) is kept as it is: the plugin may add
 * values without a new version. Times are UTC, as `toISOString` writes them.
 */
export interface LedgerRun {
  runId: string;
  /** Null for a run of a note without a taskId. */
  taskId: string | null;
  /** `headless`, `terminal` or `chat`. */
  mode: string;
  /** `starting`, `running`, `stopping` while at work; `succeeded`, `failed`, `stopped`, `interrupted` once ended. */
  status: string;
  /** Null while the run waits for its turn. */
  startedAt: string | null;
  /** Null until the run ended. */
  endedAt: string | null;
  /** Null until the run ended; then `saving`, `saved`, `failed` or `none`, as its log note goes. */
  log: string | null;
  /** When its CLI ended (CLI_ENDED_AT_KEY), if the ledger says so. */
  cliEndedAt?: string;
  /** ENDS_WITH_PROCESS_KEY, when the ledger says so. */
  endsWithProcess?: true;
}

/** When the run ended: at `endedAt`, or when its CLI did though the ledger still says it is `running` (LEV-607). */
export function endedAtOf(run: LedgerRun): string | null {
  return run.endedAt ?? run.cliEndedAt ?? null;
}

/** What tco found where the ledger is to be. Only `read` tells anything of the runs. */
export type RunLedgerReading =
  /** `runs` oldest first, as the plugin keeps them; a run not of the form is left out. */
  | { kind: 'read'; path: string; updatedAt: string; runs: LedgerRun[] } |
  /** No ledger: a plugin that writes none (PR 403 is not released yet), or one that has not written it yet. */
  { kind: 'missing'; path: string } |
  /** `path` is null when not even where it is could be told. */
  { kind: 'unreadable'; path: string | null; reason: string } |
  { kind: 'broken'; path: string } |
  /** Written in a later form than this tco knows. */
  { kind: 'unknown-version'; path: string; version: number };

/** What the text of a ledger says; RunLedgerReading without where it is. */
type ParsedLedger =
  { kind: 'read'; updatedAt: string; runs: LedgerRun[] } |
  { kind: 'broken' } |
  { kind: 'unknown-version'; version: number };

const isNullOr = <T>(value: unknown, is: (value: unknown) => value is T): value is T | null => value === null || is(value);
const isText = (value: unknown): value is string => typeof value === 'string';
const isTime = (value: unknown): value is string => utcTimeOf(value) !== null;

function runOf(value: unknown): LedgerRun | null {
  if (!isObject(value)) return null;
  const { runId, taskId, mode, status, startedAt, endedAt, log } = value;
  if (!isText(runId) || runId === '' || !isNullOr(taskId, isText) || !isText(mode) || !isText(status)) return null;
  if (!isNullOr(startedAt, isTime) || !isNullOr(endedAt, isTime) || !isNullOr(log, isText)) return null;
  // A time as the others are, or none: one in another form is the plugin's error, which tco does not read around.
  const cliEndedAt = value[CLI_ENDED_AT_KEY];
  // A blank taskId is none, as tco reads one in a note (ownersAmong).
  const task = taskId === null || taskId.trim() === '' ? null : taskId;
  return {
    runId, taskId: task, mode, status, startedAt, endedAt, log,
    ...(isTime(cliEndedAt) ? { cliEndedAt } : {}),
    ...(value[ENDS_WITH_PROCESS_KEY] === true ? { endsWithProcess: true as const } : {}),
  };
}

/** The ledger in `text`, as the plugin's `parseLedger` reads it, but for values it does not know yet. */
export function parseRunLedger(text: string): ParsedLedger {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { kind: 'broken' };
  }
  if (!isObject(value)) return { kind: 'broken' };
  const { schemaVersion, updatedAt, runs } = value;
  if (typeof schemaVersion === 'number' && schemaVersion > RUN_LEDGER_SCHEMA_VERSION) {
    return { kind: 'unknown-version', version: schemaVersion };
  }
  if (schemaVersion !== RUN_LEDGER_SCHEMA_VERSION || !isTime(updatedAt) || !Array.isArray(runs)) return { kind: 'broken' };
  return { kind: 'read', updatedAt, runs: runs.flatMap(run => runOf(run) ?? []) };
}

/** Where a run stands in the ledger, said to be of the task `taskId`. */
export type LedgerStanding =
  /** Not in it, or in it with no task: the ledger does not tell. */
  | { kind: 'unlisted' } |
  { kind: 'other-task'; run: LedgerRun & { taskId: string } } |
  { kind: 'listed'; run: LedgerRun };

/**
 * Where the ledger lists a run. Which run of a task is newer it does not tell by its order: the plugin puts the runs a
 * window kept while it could not open the file after those already in it (RunLedger.tryToOpen), so the times tell.
 */
export function standingInLedger(runs: readonly LedgerRun[], taskId: string, runId: string): LedgerStanding {
  const run = runs.find(one => one.runId === runId);
  if (run === undefined || run.taskId === null) return { kind: 'unlisted' };
  if (run.taskId !== taskId) return { kind: 'other-task', run: { ...run, taskId: run.taskId } };
  return { kind: 'listed', run };
}

/** Reads the run ledger of one vault; never writes it, nor anything beside it (its lock, its draft). */
export class RunLedgerService {
  constructor(private readonly vaultPath: string) {}

  async read(): Promise<RunLedgerReading> {
    // Outside the try: a home that cannot be had is no reason of the vault's (and a test that reaches the real one fails).
    const home = homedir();
    let path: string;
    try {
      path = runLedgerFile(this.vaultPath, home);
    } catch (err) {
      return { kind: 'unreadable', path: null, reason: `the vault's real path cannot be had: ${(err as Error).message}` };
    }
    let text: string | null;
    try {
      text = await readLedgerText(path);
    } catch (err) {
      return { kind: 'unreadable', path, reason: (err as Error).message };
    }
    return text === null ? { kind: 'missing', path } : { path, ...parseRunLedger(text) };
  }
}

/**
 * The file's text, or null when there is none. Read without blocking: a FIFO put there is no ledger, and is not waited
 * on. A link is not followed, as tco reads no other file outside the vault (the plugin renames a real file into place).
 * Never opened in a way that could make or change a file.
 */
async function readLedgerText(path: string): Promise<string | null> {
  let stats;
  try {
    stats = await lstat(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  const tooLarge = (): Error => new Error(`${path} is larger than ${MAX_LEDGER_BYTES} bytes`);
  if (!stats.isFile()) throw new Error(`${path} is not a regular file`);
  if (stats.size > MAX_LEDGER_BYTES) throw tooLarge();
  // O_NOFOLLOW is not on Windows, where lstat above has told a link already.
  const text = await readFile(path, { encoding: 'utf8', flag: constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0) });
  // It may have grown since lstat.
  if (Buffer.byteLength(text, 'utf8') > MAX_LEDGER_BYTES) throw tooLarge();
  return text;
}
