import type { VaultService } from './VaultService.js';
import type { FrontmatterService } from './FrontmatterService.js';
import type { PathService } from './PathService.js';
import { indexTaskNotes, monthFolders, type TaskNoteIndex } from './AiRunLogService.js';
import { isRunOfNote, ownerOf, type AiRunOwner, type RunNote } from './aiRunOwner.js';
import { utcTimeOf } from '../utils/date.js';

/**
 * Where a run stands among the runs of its task, as far as the run logs tell. The plugin writes a log when its run
 * ends, so a run that is still going has none, and a plugin that writes no `run_id` leaves none tco can tell apart.
 */
export type RunStanding =
  | { kind: 'newest' } |
  /** A log with this run_id is another task's, or no task's (a shell session). */
  { kind: 'other-task'; logPath: string } |
  /** Over: stopped, or followed by a newer run of the task. `currentRunId` is the one sure to be the newest, else null. */
  { kind: 'stale'; because: string; currentRunId: string | null } |
  /** The logs do not settle it: `unlogged` when no log has this run_id (it is still going, say), and why else. */
  { kind: 'untold'; unlogged: boolean; doubts: string[] };

/** The task a run is said to be of. */
export type RunTask = RunNote & { taskId: string };

/** What a log says of its run; `at` (started_at) is null unless it is a time as the plugin writes it. */
interface LoggedRun extends AiRunOwner {
  logPath: string;
  status: unknown;
  at: number | null;
}

const OVER = new Set<unknown>(['stopped', 'interrupted']);

/** At most this many paths are named in a message; the rest are counted. */
const PATHS_SHOWN = 3;

function listed(paths: readonly string[]): string {
  const rest = paths.length - PATHS_SHOWN;
  return `${paths.slice(0, PATHS_SHOWN).join(', ')}${rest > 0 ? ` and ${rest} more` : ''}`;
}

interface HistoryServices {
  vault: Pick<VaultService, 'readFile' | 'listFolders' | 'listMarkdownFiles'>;
  frontmatterService: Pick<FrontmatterService, 'noteFromText'>;
  pathService: Pick<PathService, 'getAiLogsPath' | 'getTaskFolderPath'>;
}

/**
 * Every run log under `logsPath`, of every month and task: the run asked about may be logged under any of them. What
 * could not be read (a log, or a folder that could not be listed whole) is in `unreadable`.
 */
async function readLoggedRuns(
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

type Owner = 'this' | 'other' | 'untold';
type OwnerOfLog = (log: LoggedRun) => Promise<Owner>;

/**
 * Tells whose run a log is: `task`'s, another's, or untold. Its `task_id` always tells. Without one it is untold when its
 * `task_path` names no note with a taskId tco can read (the note was moved, renamed or deleted since, say), or when it
 * has no `task_path`, and its `task_name` is not the task's alone. Looks at each path once.
 */
function ownersAmong({ vault, frontmatterService, pathService }: HistoryServices, task: RunTask): OwnerOfLog {
  const read = async (path: string): Promise<Owner> => {
    const { taskId } = frontmatterService.noteFromText(await vault.readFile(path)).frontmatter;
    // As the plugin reads it: a blank taskId is none.
    if (typeof taskId !== 'string' || !taskId.trim()) return 'untold';
    return taskId === task.taskId ? 'this' : 'other';
  };
  let index: Promise<TaskNoteIndex> | undefined;
  const notes = (): Promise<TaskNoteIndex> => index ??= indexTaskNotes(vault, pathService.getTaskFolderPath());
  const ownerAt = (taskPath: string): Promise<Owner> => read(taskPath).catch(async () => {
    // The plugin names a note in NFC, whatever the disk holds.
    const path = (await notes()).byPath.get(taskPath.normalize('NFC'));
    return path === undefined ? 'untold' : read(path);
  }).catch(() => 'untold');
  const hasItsNameAlone = (): Promise<boolean> =>
    notes().then(({ byName }) => typeof byName.get(task.name.normalize('NFC')) === 'string', () => false);

  const known = new Map<string, Promise<Owner>>();
  return async ({ claim }) => {
    const isOurs = isRunOfNote(claim, task);
    switch (claim.by) {
      case 'taskId': return isOurs ? 'this' : 'other';
      case 'nobody': return 'other';
      case 'name': return isOurs && await hasItsNameAlone() ? 'this' : 'untold';
      case 'path': {
        if (isOurs) return 'this';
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

/** Another run that is the task's (`ours`), or may be. */
interface Rival {
  runId: string | null;
  logs: LoggedRun[];
  ours: boolean;
  start: Start | null;
}

/** The runs in `logs` but those of other tasks, newest first, the ones without a time last. Logs of one run_id are one run. */
async function rivalsAmong(logs: readonly LoggedRun[], ownerOfLog: OwnerOfLog): Promise<Rival[]> {
  const rivals = new Map<string, Rival>();
  for (const log of logs) {
    const owner = await ownerOfLog(log);
    if (owner === 'other') continue;
    const key = log.runId === null ? `log ${log.logPath}` : `run ${log.runId}`;
    const rival = rivals.get(key) ?? { runId: log.runId, logs: [], ours: false, start: null };
    rival.logs.push(log);
    rival.ours ||= owner === 'this';
    rivals.set(key, rival);
  }
  const order = ({ start }: Rival): number => start?.from ?? Number.MIN_SAFE_INTEGER;
  return [...rivals.values()].map(rival => ({ ...rival, start: startOf(rival.logs) })).sort((a, b) => order(b) - order(a));
}

const pathsOf = (logs: readonly LoggedRun[]): string[] => logs.map(({ logPath }) => logPath);

/** Why the runs that are neither older than `start` nor newer, for certain, leave a doubt. */
function doubtsOver(rivals: readonly Rival[], start: Start | null): string[] {
  const tied: string[] = [];
  const split: string[] = [];
  const unknown: string[] = [];
  const undated: string[] = [];
  for (const rival of rivals) {
    if (rival.start === null) undated.push(...pathsOf(rival.logs.filter(({ at }) => at === null)));
    else if (start === null || isAfter(start, rival.start)) continue;
    else if (!rival.ours) unknown.push(...pathsOf(rival.logs));
    else if (!isOneTime(rival.start)) split.push(...pathsOf(rival.logs));
    else if (isOneTime(start)) tied.push(...pathsOf(rival.logs));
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
export async function standingOf(services: HistoryServices, task: RunTask, runId: string): Promise<RunStanding> {
  const { runs, unreadable } = await readLoggedRuns(services, services.pathService.getAiLogsPath());
  const ownerOfLog = ownersAmong(services, task);
  const logged = runs.filter(log => log.runId === runId);
  const owners = await Promise.all(logged.map(ownerOfLog));
  const elsewhere = owners.indexOf('other');
  if (elsewhere !== -1 && !owners.includes('this')) return { kind: 'other-task', logPath: logged[elsewhere].logPath };
  const own = logged.filter((_, i) => owners[i] !== 'other');
  const start = startOf(own);
  const rivals = await rivalsAmong(runs.filter(log => log.runId !== runId), ownerOfLog);

  const newer = rivals.find(rival => rival.ours && isAfter(rival.start, start));
  // Newer than this run is enough to refuse it; only one newer than every other run is the current one.
  const isNewest = newer !== undefined && unreadable.length === 0 && rivals.every(rival => rival === newer || isAfter(newer.start, rival.start));
  const currentRunId = isNewest ? newer.runId : null;
  const over = own.filter(log => OVER.has(log.status));
  if (over.length > 0 && over.length === own.length) {
    return { kind: 'stale', because: `its log ${over[0].logPath} says ${String(over[0].status)}`, currentRunId };
  }
  if (newer) return { kind: 'stale', because: `a newer run of the task is logged in ${newer.logs[0].logPath}`, currentRunId };

  const unlogged = own.length === 0;
  const doubts: string[] = [];
  // Without a log of its own there is no time of its own to doubt: start is null.
  if (start === null) {
    if (!unlogged) doubts.push(`its log ${own.find(log => log.at === null)?.logPath} has no valid started_at time`);
  } else if (!isOneTime(start)) doubts.push(`its logs disagree on when it started: ${listed(pathsOf(own))}`);
  else if (!owners.includes('this')) doubts.push(`tco cannot tell from its log ${own[0].logPath} whose run it is`);
  if (elsewhere !== -1) doubts.push(`${logged[elsewhere].logPath} has the same run_id and is another task's`);
  // A copy a sync left, say, of the log as it was before the run was resumed.
  if (over.length > 0) doubts.push(`its logs disagree on whether it was stopped: ${listed(pathsOf(over))}`);
  if (unreadable.length > 0) doubts.push(`tco could not read ${listed(unreadable)}`);
  doubts.push(...doubtsOver(rivals, start));
  return unlogged || doubts.length > 0 ? { kind: 'untold', unlogged, doubts } : { kind: 'newest' };
}
