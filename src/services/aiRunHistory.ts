import type { VaultService } from './VaultService.js';
import type { FrontmatterService } from './FrontmatterService.js';
import type { PathService } from './PathService.js';
import { isRunOfNote, monthFolders, ownerOf, startOf, type AiRunOwner } from './AiRunLogService.js';

/**
 * Where a run stands among the runs of its task, as far as the run logs tell. The plugin writes a log when its run
 * ends, so a run that is still going has none, and a plugin that writes no `run_id` leaves none tco can tell apart.
 */
export type RunStanding =
  | { kind: 'newest' } |
  /** A log with this run_id is another task's, or no task's (a shell session). */
  { kind: 'other-task'; logPath: string } |
  /** Over: stopped, or followed by a newer run of the task. `currentRunId` is the newest one's, null when not known. */
  { kind: 'stale'; because: string; currentRunId: string | null } |
  /** The logs do not settle it. */
  { kind: 'untold'; because: string };

/** The task a run is said to be of. */
export interface RunTask {
  taskId: string;
  filePath: string;
  name: string;
}

/** What a log says of its run; `at` (started_at) is null without a date. */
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
        runs.push({ logPath, status: frontmatter.status, at: startOf(frontmatter)?.at ?? null, ...ownerOf(frontmatter) });
      } catch {
        unreadable.push(logPath);
      }
    }
  }
  return { runs, unreadable };
}

type Owner = 'this' | 'other' | 'untold';

/**
 * Tells whose run a log is: `task`'s, another's, or untold (its `task_path` names no note with a taskId tco can read:
 * the note was moved, renamed or deleted since, say). Looks at each path once.
 */
function ownersAmong({ vault, frontmatterService, pathService }: HistoryServices, task: RunTask): (run: LoggedRun) => Promise<Owner> {
  const read = async (path: string): Promise<Owner> => {
    const { taskId } = frontmatterService.noteFromText(await vault.readFile(path)).frontmatter;
    if (typeof taskId !== 'string') return 'untold';
    return taskId === task.taskId ? 'this' : 'other';
  };
  let listing: Promise<Map<string, string>> | undefined;
  const onDisk = async (path: string): Promise<string | undefined> => {
    listing ??= vault.listMarkdownFiles(pathService.getTaskFolderPath())
      .then(paths => new Map(paths.map(each => [each.normalize('NFC'), each])));
    return (await listing).get(path.normalize('NFC'));
  };
  const ownerAt = (taskPath: string): Promise<Owner> => read(taskPath).catch(async () => {
    // The plugin names a note in NFC, whatever the disk holds.
    const path = await onDisk(taskPath);
    return path === undefined ? 'untold' : read(path);
  }).catch(() => 'untold');

  const known = new Map<string, Promise<Owner>>();
  return async run => {
    if (run.taskless) return 'other';
    if (isRunOfNote(run, task)) return 'this';
    if (run.taskPath === null) return 'untold';
    const owner = known.get(run.taskPath) ?? ownerAt(run.taskPath);
    known.set(run.taskPath, owner);
    return owner;
  };
}

/**
 * Where the run `runId`, said to be of `task`, stands. Runs are ordered by `started_at` only, never by their ids: the
 * form of an id is the plugin's to change. Reads the logs; writes nothing.
 */
export async function standingOf(services: HistoryServices, task: RunTask, runId: string): Promise<RunStanding> {
  const { runs, unreadable } = await readLoggedRuns(services, services.pathService.getAiLogsPath());
  const ownerOfRun = ownersAmong(services, task);
  const logged = runs.filter(run => run.runId === runId);
  const owners = await Promise.all(logged.map(ownerOfRun));
  const elsewhere = owners.indexOf('other');
  if (elsewhere !== -1 && !owners.includes('this')) return { kind: 'other-task', logPath: logged[elsewhere].logPath };
  const own = logged.filter((_, i) => owners[i] !== 'other');

  const ownStart = own.length > 0 && own.every(run => run.at !== null) ? Math.max(...own.map(run => run.at as number)) : null;
  const others = runs.filter(run => run.runId !== runId);
  // Newest first; with no time to compare to, none can be called newer.
  const notOlder = ownStart === null
    ? []
    : others.filter(run => run.at !== null && run.at >= ownStart).sort((a, b) => (b.at as number) - (a.at as number));
  const tied: string[] = [];
  const unknown: string[] = [];
  let newer: LoggedRun | undefined;
  for (const run of notOlder) {
    const owner = await ownerOfRun(run);
    if (owner === 'other') continue;
    if (owner === 'this' && run.at !== ownStart) {
      newer = run;
      break;
    }
    (owner === 'this' ? tied : unknown).push(run.logPath);
  }

  const over = own.filter(run => OVER.has(run.status));
  if (over.length > 0 && over.length === own.length) {
    return { kind: 'stale', because: `its log ${over[0].logPath} says ${String(over[0].status)}`, currentRunId: newer?.runId ?? null };
  }
  if (newer) return { kind: 'stale', because: `a newer run of the task is logged in ${newer.logPath}`, currentRunId: newer.runId };

  const doubts: string[] = [];
  if (own.length === 0) doubts.push(`no AI run log has run_id ${runId}`);
  else if (ownStart === null) doubts.push(`its log ${own.find(run => run.at === null)?.logPath} has no started_at date`);
  else if (!owners.includes('this')) doubts.push(`its log ${own[0].logPath} names no task note tco can read`);
  if (tied.length > 0) doubts.push(`${listed(tied)} started at the same time`);
  if (unknown.length > 0) doubts.push(`${listed(unknown)} did not start before it, and tco cannot tell whose run that is`);
  if (elsewhere !== -1) doubts.push(`${logged[elsewhere].logPath} has the same run_id and is another task's`);
  // A copy a sync left, say, of the log as it was before the run was resumed.
  if (over.length > 0) doubts.push(`its logs disagree on whether it was stopped: ${listed(over.map(run => run.logPath))}`);
  const undated: string[] = [];
  for (const run of others) {
    if (run.at === null && (await ownerOfRun(run)) !== 'other') undated.push(run.logPath);
  }
  if (unreadable.length > 0) doubts.push(`tco could not read ${listed(unreadable)}`);
  if (undated.length > 0) doubts.push(`no started_at date is in ${listed(undated)}`);
  return doubts.length > 0 ? { kind: 'untold', because: doubts.join('; ') } : { kind: 'newest' };
}
