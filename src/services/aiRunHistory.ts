import type { VaultService } from './VaultService.js';
import type { FrontmatterService } from './FrontmatterService.js';
import type { PathService } from './PathService.js';
import { indexTaskNotes, monthFolders, type TaskNoteIndex } from './AiRunLogService.js';
import { isRunOfNote, ownerOf, type AiRunOwner, type RunClaim, type RunNote } from './aiRunOwner.js';
import { utcTimeOf } from '../utils/date.js';

/**
 * Where a run stands among the runs of its task, as far as the run logs tell. The plugin writes a log when its run
 * ends, so a run that is still going has none, and a plugin that writes no `run_id` leaves none tco can tell apart.
 */
export type RunStanding =
  | { kind: 'newest' } |
  /** A log with this run_id is another task's, or no task's (a shell session). */
  { kind: 'other-task'; logPath: string } |
  /**
   * Over: stopped, or followed by a newer run of the task. `currentRunId` is the one sure to be the newest, else null.
   * `owned`, here and below: a log of the run says it is of the task.
   */
  { kind: 'stale'; because: string; currentRunId: string | null; owned: boolean } |
  /** The logs do not settle it: `unlogged` when no log has this run_id (it is still going, say), and why else. */
  { kind: 'untold'; unlogged: boolean; owned: boolean; doubts: string[] };

/** The task a run is said to be of. */
export type RunTask = RunNote & { taskId: string };

/**
 * What the plugin's run ledger adds to the logs (LEV-565): the runs of this computer that started, the ones with no log
 * yet too. The plugin writes the same start to the ledger as to the log.
 */
export interface LedgerStarts {
  path: string;
  /** Whether the ledger lists the run asked about as a run of the task, and when it started there. */
  listed: boolean;
  start: number | null;
  /** The task's other runs in the ledger that started. */
  runs: ReadonlyArray<{ runId: string; at: number }>;
}

/** What a log says of its run; `at` (started_at) is null unless it is a time as the plugin writes it. */
interface LoggedRun extends AiRunOwner {
  logPath: string;
  status: unknown;
  at: number | null;
}

const OVER = new Set<unknown>(['stopped', 'interrupted']);

/** At most this many paths are named in a message; the rest are counted. */
const PATHS_SHOWN = 3;

/** `paths` for a message: the first few, and how many more. */
export function listed(paths: readonly string[]): string {
  const rest = paths.length - PATHS_SHOWN;
  return `${paths.slice(0, PATHS_SHOWN).join(', ')}${rest > 0 ? ` and ${rest} more` : ''}`;
}

export interface HistoryServices {
  vault: Pick<VaultService, 'readFile' | 'listFolders' | 'listMarkdownFiles'>;
  frontmatterService: Pick<FrontmatterService, 'noteFromText'>;
  pathService: Pick<PathService, 'getAiLogsPath' | 'getTaskFolderPath'>;
}

/**
 * Every run log under `logsPath`, of every month and task: the run asked about may be logged under any of them. What
 * could not be read (a log, or a folder that could not be listed whole) is in `unreadable`.
 */
export async function readLoggedRuns(
  { vault, frontmatterService }: HistoryServices,
  logsPath: string,
): Promise<{ runs: LoggedRun[]; unreadable: string[] }> {
  const runs: LoggedRun[] = [];
  const unreadable: string[] = [];
  const months = await monthFolders(vault, logsPath).catch(() => {
    unreadable.push(logsPath);
    return [];
  });
  // A month that is a link is not among them.
  if (unreadable.length === 0) await vault.listMarkdownFiles(logsPath, { recursive: false, strict: true }).catch(() => unreadable.push(logsPath));
  for (const month of months) {
    const folder = `${logsPath}/${month}`;
    const files = await vault.listMarkdownFiles(folder, { recursive: false, strict: true }).catch(() => {
      unreadable.push(folder);
      // Only a link, say, is in the way: the logs beside it still tell what they can.
      return vault.listMarkdownFiles(folder, { recursive: false }).catch(() => []);
    });
    for (const logPath of files) {
      try {
        const { frontmatter } = frontmatterService.noteFromText(await vault.readFile(logPath));
        runs.push({ logPath, status: frontmatter.status, at: utcTimeOf(frontmatter.started_at), ...ownerOf(frontmatter) });
      } catch {
        unreadable.push(logPath);
      }
    }
  }
  return { runs, unreadable };
}

export type LogOwner = 'this' | 'other' | 'untold';
export type OwnerOfLog = (log: { claim: RunClaim }) => Promise<LogOwner>;

/**
 * Tells whose run a log is: `task`'s, another's, or untold. Its `task_id` always tells. Without one it is untold when its
 * `task_path` names no note with a taskId tco can read (the note was moved, renamed or deleted since, say), or when it
 * has no `task_path`, and its `task_name` is not the task's alone. Looks at each path once.
 */
export function ownersAmong({ vault, frontmatterService, pathService }: HistoryServices, task: RunTask | Pick<RunTask, 'taskId'>): OwnerOfLog {
  const read = async (path: string): Promise<LogOwner> => {
    const { taskId } = frontmatterService.noteFromText(await vault.readFile(path)).frontmatter;
    // As the plugin reads it: a blank taskId is none.
    if (typeof taskId !== 'string' || !taskId.trim()) return 'untold';
    return taskId === task.taskId ? 'this' : 'other';
  };
  let index: Promise<TaskNoteIndex> | undefined;
  const notes = (): Promise<TaskNoteIndex> => index ??= indexTaskNotes(vault, pathService.getTaskFolderPath());
  const ownerAt = (taskPath: string): Promise<LogOwner> => read(taskPath).catch(async () => {
    // The plugin names a note in NFC, whatever the disk holds.
    const path = (await notes()).byPath.get(taskPath.normalize('NFC'));
    return path === undefined ? 'untold' : read(path);
  }).catch(() => 'untold');
  const hasItsNameAlone = (name: string): Promise<boolean> =>
    notes().then(({ byName }) => typeof byName.get(name.normalize('NFC')) === 'string', () => false);

  const known = new Map<string, Promise<LogOwner>>();
  return async ({ claim }) => {
    switch (claim.by) {
      case 'taskId': return claim.taskId === task.taskId ? 'this' : 'other';
      case 'nobody': return 'other';
      case 'name': return 'name' in task && isRunOfNote(claim, task) && await hasItsNameAlone(task.name) ? 'this' : 'untold';
      case 'path': {
        if ('filePath' in task && isRunOfNote(claim, task)) return 'this';
        const owner = known.get(claim.taskPath) ?? ownerAt(claim.taskPath);
        known.set(claim.taskPath, owner);
        return owner;
      }
    }
  };
}

/** When a run started, by the earliest and the latest of its logs: one time, unless a log is broken or a stray copy. */
interface Start {
  from: number;
  to: number;
}

/** null without a log, or when one of them has no time. */
function startOf(logs: readonly LoggedRun[]): Start | null {
  const times = logs.flatMap(({ at }) => at ?? []);
  return times.length === 0 || times.length < logs.length ? null : { from: Math.min(...times), to: Math.max(...times) };
}

/** Whether `a` started after `b` by every log of the two. */
const isAfter = (a: Start | null, b: Start | null): boolean => a !== null && b !== null && a.from > b.to;

const isOneTime = ({ from, to }: Start): boolean => from === to;

/** Another run that is the task's (`ours`), or may be. `listedIn`: the ledger, for a run it lists and no log has. */
interface Rival {
  runId: string | null;
  logs: LoggedRun[];
  ours: boolean;
  start: Start | null;
  listedIn: string | null;
}

/**
 * The runs in `logs` but those of other tasks, and those the ledger lists that no log has, newest first, the ones
 * without a time last. Logs of one run_id are one run.
 */
async function rivalsAmong(logs: readonly LoggedRun[], ownerOfLog: OwnerOfLog, ledger: LedgerStarts | undefined): Promise<Rival[]> {
  const rivals = new Map<string, Rival>();
  const others = new Set<string>();
  for (const log of logs) {
    const owner = await ownerOfLog(log);
    if (owner === 'other') {
      if (log.runId !== null) others.add(log.runId);
      continue;
    }
    const key = log.runId === null ? `log ${log.logPath}` : `run ${log.runId}`;
    const rival = rivals.get(key) ?? { runId: log.runId, logs: [], ours: false, start: null, listedIn: null };
    rival.logs.push(log);
    rival.ours ||= owner === 'this';
    rivals.set(key, rival);
  }
  const dated = [...rivals.values()].map(rival => ({ ...rival, start: startOf(rival.logs) }));
  for (const { runId, at } of ledger?.runs ?? []) {
    // A log says whose run it is first, as `tco ai logs` reads it: one of another task leaves it to the logs.
    if (others.has(runId)) continue;
    const logged = dated.find(rival => rival.runId === runId);
    // The ledger says whose run it is.
    if (logged === undefined) dated.push({ runId, logs: [], ours: true, start: { from: at, to: at }, listedIn: ledger!.path });
    // Its start only when no log of it has one, as for the run asked about (standingOf).
    else Object.assign(logged, { ours: true, start: logged.logs.some(log => log.at !== null) ? logged.start : { from: at, to: at } });
  }
  const order = ({ start }: Rival): number => start?.from ?? Number.MIN_SAFE_INTEGER;
  return dated.sort((a, b) => order(b) - order(a));
}

const pathsOf = (logs: readonly LoggedRun[]): string[] => logs.map(({ logPath }) => logPath);
const placesOf = (rival: Rival): string[] => (rival.listedIn === null ? pathsOf(rival.logs) : [`${rival.runId} in the run ledger ${rival.listedIn}`]);

/** Why the runs that are neither older than `start` nor newer, for certain, leave a doubt. */
function doubtsOver(rivals: readonly Rival[], start: Start | null): string[] {
  const tied: string[] = [];
  const split: string[] = [];
  const unknown: string[] = [];
  const undated: string[] = [];
  for (const rival of rivals) {
    if (rival.start === null) undated.push(...pathsOf(rival.logs.filter(({ at }) => at === null)));
    else if (start === null || isAfter(start, rival.start)) continue;
    else if (!rival.ours) unknown.push(...placesOf(rival));
    else if (!isOneTime(rival.start)) split.push(...placesOf(rival));
    else if (isOneTime(start)) tied.push(...placesOf(rival));
  }
  return [
    ...(tied.length > 0 ? [`${listed(tied)} started at the same time`] : []),
    ...(split.length > 0 ? [`${listed(split)} disagree on when their run started`] : []),
    ...(unknown.length > 0 ? [`${listed(unknown)} did not start before it, and tco cannot tell whose run that is`] : []),
    ...(undated.length > 0 ? [`no valid started_at time is in ${listed(undated)}`] : []),
  ];
}

/**
 * Where the run `runId`, said to be of `task`, stands. Runs are ordered by `started_at` only, never by their ids: the
 * form of an id is the plugin's to change. Reads the logs; writes nothing.
 */
export async function standingOf(services: HistoryServices, task: RunTask, runId: string, ledger?: LedgerStarts): Promise<RunStanding> {
  const { runs, unreadable } = await readLoggedRuns(services, services.pathService.getAiLogsPath());
  const ownerOfLog = ownersAmong(services, task);
  const logged = runs.filter(log => log.runId === runId);
  const owners = await Promise.all(logged.map(ownerOfLog));
  const elsewhere = owners.indexOf('other');
  if (elsewhere !== -1 && !owners.includes('this')) return { kind: 'other-task', logPath: logged[elsewhere].logPath };
  const own = logged.filter((_, i) => owners[i] !== 'other');
  const unlogged = own.length === 0;
  const owned = owners.includes('this');
  const listedStart = ledger?.start ?? null;
  // The ledger's start stands in when no log of the run gives one; one log without it among others is still a doubt.
  const start = own.some(log => log.at !== null) || listedStart === null ? startOf(own) : { from: listedStart, to: listedStart };
  const rivals = await rivalsAmong(runs.filter(log => log.runId !== runId), ownerOfLog, ledger);

  const newer = rivals.find(rival => rival.ours && isAfter(rival.start, start));
  // Newer than this run is enough to refuse it; only one newer than every other run is the current one.
  const isNewest = newer !== undefined && unreadable.length === 0 && rivals.every(rival => rival === newer || isAfter(newer.start, rival.start));
  const currentRunId = isNewest ? newer.runId : null;
  const over = own.filter(log => OVER.has(log.status));
  if (over.length > 0 && over.length === own.length) {
    return { kind: 'stale', because: `its log ${over[0].logPath} says ${String(over[0].status)}`, currentRunId, owned };
  }
  if (newer) {
    const because = newer.listedIn === null
      ? `a newer run of the task is logged in ${newer.logs[0].logPath}`
      : `a newer run of the task, ${newer.runId}, is in the run ledger ${newer.listedIn}`;
    return { kind: 'stale', because, currentRunId, owned };
  }

  const doubts: string[] = [];
  if (!unlogged) {
    if (start === null) doubts.push(`its log ${own.find(log => log.at === null)?.logPath} has no valid started_at time`);
    else if (!isOneTime(start)) doubts.push(`its logs disagree on when it started: ${listed(pathsOf(own))}`);
    else if (!owned && ledger?.listed !== true) doubts.push(`tco cannot tell from its log ${own[0].logPath} whose run it is`);
  }
  if (elsewhere !== -1) doubts.push(`${logged[elsewhere].logPath} has the same run_id and is another task's`);
  // A copy a sync left, say, of the log as it was before the run was resumed.
  if (over.length > 0) doubts.push(`its logs disagree on whether it was stopped: ${listed(pathsOf(over))}`);
  if (unreadable.length > 0) doubts.push(`tco could not read ${listed(unreadable)}`);
  doubts.push(...doubtsOver(rivals, start));
  return unlogged || doubts.length > 0 ? { kind: 'untold', unlogged, owned, doubts } : { kind: 'newest' };
}
