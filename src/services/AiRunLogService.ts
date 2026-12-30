import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import type { FrontmatterService } from './FrontmatterService.js';
import { isRunOfNote, ownerOf, text, type AiRunOwner, type RunClaim, type RunNote } from './aiRunOwner.js';
import { isFiniteNumber } from '../utils/number.js';
import { taskNoteName } from '../utils/taskTitle.js';

/** One AI run, from the frontmatter of the log note the plugin writes (AiTaskLogWriter.composeFrontmatter). */
export interface AiRunSummary {
  logPath: string;
  status: string | null;
  /**
   * The plugin stamps `mode: terminal` only. A note without it is a headless run up to 3.1; from 3.2.0 it may
   * be a chat too, which the log does not tell apart (LEV-770), so both read `headless` here.
   */
  mode: string;
  startedAt: string;
  endedAt: string | null;
  exitCode: number | null;
  costUsd: number | null;
  numTurns: number | null;
  error: string | null;
}

/** A run read for `tco ai logs`: its summary, and what its log says of the task, host and recipe. */
export interface AiRunLogEntry extends AiRunOwner {
  run: AiRunSummary;
  /** started_at as epoch milliseconds. */
  at: number;
  host: string | null;
  recipePath: string | null;
}

export interface AiLogsInventory {
  path: string;
  exists: boolean;
  months: number;
  notes: number;
}

const MONTH_FOLDER = /^\d{4}-\d{2}$/;
const MAX_NAME_LENGTH = 60;

/** The task name in a log note's file name (AiTaskLogWriter.sanitizeTaskName). */
function sanitizeTaskName(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|#^[\]]/g, '-')
    .replace(/\p{C}/gu, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, MAX_NAME_LENGTH)
    .replace(/^[-.]+/, '')
    .replace(/[-.]+$/, '');
  return cleaned.length > 0 ? cleaned : 'task';
}

/**
 * `YYYYMMDD-HHmmss-<name>.md`, or `…-<name>-2.md` when that was taken: the plugin's names for this task's logs.
 * A surrogate pair the 60-unit cut split is stored on disk as U+FFFD.
 */
function logFileName(taskName: string): RegExp {
  const name = sanitizeTaskName(taskName).replace(/\p{Cs}/gu, '�').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^\\d{8}-\\d{6}-${name}(?:-\\d+)?\\.md$`, 'u');
}

/** A log note's file name, in NFC as the plugin named it. */
function logFileNameOf(logPath: string): string {
  return logPath.slice(logPath.lastIndexOf('/') + 1).normalize('NFC');
}

function finite(value: unknown): number | null {
  return isFiniteNumber(value) ? value : null;
}

/** `started_at` as written and as epoch milliseconds, or null when it is not a date. */
function startOf({ started_at: value }: Record<string, unknown>): { startedAt: string; at: number } | null {
  const startedAt = text(value);
  const at = startedAt === null ? NaN : Date.parse(startedAt);
  return startedAt === null || Number.isNaN(at) ? null : { startedAt, at };
}

/** A log note once read: `claim` is null when its frontmatter does not parse, `entry` also when it has no `started_at` date. */
interface ReadLog {
  logPath: string;
  claim: RunClaim | null;
  entry: AiRunLogEntry | null;
}

/**
 * Picks the logs `tco show` and `tco ai logs --task` read for a note. A `task_id` settles it, whatever the log is named.
 * A log without one is to be named after the note as well, which the plugin does when the run starts; what cannot be
 * read of such a log counts as the note's by that name alone.
 */
function isLogOf(note: RunNote): (log: ReadLog) => boolean {
  const named = logFileName(note.name.normalize('NFC'));
  return ({ logPath, claim, entry }) => (claim?.by === 'taskId'
    ? isRunOfNote(claim, note)
    : named.test(logFileNameOf(logPath)) && (entry === null || isRunOfNote(entry.claim, note)));
}

/** The task notes by what a log names them with, in NFC: the path, or the name, which is null when two notes have it. */
export interface TaskNoteIndex {
  byPath: Map<string, string>;
  byName: Map<string, string | null>;
}

export async function indexTaskNotes(vault: Pick<VaultService, 'listMarkdownFiles'>, taskFolderPath: string): Promise<TaskNoteIndex> {
  const byPath = new Map<string, string>();
  const byName = new Map<string, string | null>();
  for (const filePath of await vault.listMarkdownFiles(taskFolderPath)) {
    byPath.set(filePath.normalize('NFC'), filePath);
    const name = taskNoteName(filePath).normalize('NFC');
    byName.set(name, byName.has(name) ? null : filePath);
  }
  return { byPath, byName };
}

/** The YYYY-MM names of the AI run log folders, newest first. */
export async function monthFolders(vault: Pick<VaultService, 'listFolders'>, logsPath: string): Promise<string[]> {
  return (await vault.listFolders(logsPath)).filter(name => MONTH_FOLDER.test(name)).sort().reverse();
}

/** The notes right in a month folder, where the plugin writes its logs (a subfolder is not read). */
export async function monthLogFiles(vault: VaultService, logsPath: string, month: string): Promise<string[]> {
  return vault.listMarkdownFiles(`${logsPath}/${month}`, { recursive: false });
}

/** How many month folders and run notes the AI log folder holds (tco doctor's ai-logs), counted as monthRuns reads them. */
export async function aiLogsInventory(vault: VaultService, logsPath: string): Promise<AiLogsInventory> {
  const months = await monthFolders(vault, logsPath);
  let notes = 0;
  for (const month of months) notes += (await monthLogFiles(vault, logsPath, month)).length;
  return { path: logsPath, exists: vault.fileExists(logsPath), months: months.length, notes };
}

/**
 * The AI run log notes under <base>/TaskChute/AI/Logs/YYYY-MM/, read only.
 * tco never writes them: the plugin does, when it runs an AI task.
 */
export class AiRunLogService {
  /** The months read so far, or being read. A log may be any task's, so `tco today` would read each once for every AI task. */
  private readonly months = new Map<string, Promise<ReadLog[]>>();

  constructor(
    private readonly vault: VaultService,
    private readonly pathService: PathService,
    private readonly frontmatter: FrontmatterService,
  ) {}

  get logsPath(): string {
    return this.pathService.getAiLogsPath();
  }

  /**
   * The run of this note that started last (newestFirst), of those `tco ai logs
   * --task` lists. Months are read newest first, stopping at the first that has one.
   */
  async latestEntry(note: RunNote): Promise<AiRunLogEntry | null> {
    for (const month of await monthFolders(this.vault, this.logsPath)) {
      const { runs } = await this.monthRuns(month, note);
      const latest = runs.reduce<AiRunLogEntry | null>((newest, entry) => (newest && newestFirst(newest, entry) <= 0 ? newest : entry), null);
      if (latest) return latest;
    }
    return null;
  }

  /**
   * The run logs right in one YYYY-MM folder, where the plugin writes them;
   * with a note, only that note's (isLogOf). A log whose frontmatter does not
   * parse or has no `started_at` date is in `skipped`, in file name order.
   */
  async monthRuns(month: string, note?: RunNote): Promise<{ runs: AiRunLogEntry[]; skipped: string[] }> {
    const logs = await this.readMonth(month);
    const wanted = note === undefined ? logs : logs.filter(isLogOf(note));
    return {
      runs: wanted.flatMap(({ entry }) => entry ?? []),
      skipped: wanted.filter(({ entry }) => entry === null).map(({ logPath }) => logPath).sort(),
    };
  }

  private readMonth(month: string): Promise<ReadLog[]> {
    const known = this.months.get(month);
    if (known) return known;
    const read = (async () => {
      const logs: ReadLog[] = [];
      for (const logPath of await monthLogFiles(this.vault, this.logsPath, month)) logs.push(await this.readLog(logPath));
      return logs;
    })();
    this.months.set(month, read);
    // A failure is not kept: the next task to look in the month may be able to read it.
    read.catch(() => this.months.delete(month));
    return read;
  }

  /**
   * The taskId of the task each run is of, or null: the log's `task_id`, whether
   * or not a note has it now. Without one, that of the note at its `task_path`,
   * or, in a log without that too, of the only note named its `task_name`; and
   * the log is named after that note, as --task reads it (isLogOf). Reads the
   * frontmatter of those notes only.
   */
  async taskIdsOf(entries: { claim: RunClaim; run: Pick<AiRunSummary, 'logPath'> }[]): Promise<Array<string | null>> {
    const told = entries.flatMap(({ claim }) => (claim.by === 'taskId' ? [claim.taskId] : []));
    if (told.length === entries.length) return told;
    const { byPath, byName } = await indexTaskNotes(this.vault, this.pathService.getTaskFolderPath());
    const taskIds = new Map<string, Promise<string | null>>();
    const taskIdAt = (filePath: string): Promise<string | null> => {
      const known = taskIds.get(filePath);
      if (known) return known;
      const read = this.frontmatter.parseFrontmatter(filePath).then(({ data }) => text(data.taskId), () => null);
      taskIds.set(filePath, read);
      return read;
    };
    const noteOf = (claim: Exclude<RunClaim, { by: 'taskId' }>): string | null => {
      switch (claim.by) {
        case 'nobody': return null;
        case 'path': return byPath.get(claim.taskPath.normalize('NFC')) ?? null;
        case 'name': return claim.taskName === null ? null : byName.get(claim.taskName.normalize('NFC')) ?? null;
      }
    };
    return Promise.all(entries.map(({ claim, run }) => {
      if (claim.by === 'taskId') return claim.taskId;
      const filePath = noteOf(claim);
      // A log not named after the note is not its run in --task (isLogOf), so it has no taskId either.
      return filePath === null || !logFileName(taskNoteName(filePath).normalize('NFC')).test(logFileNameOf(run.logPath)) ? null : taskIdAt(filePath);
    }));
  }

  /**
   * The run the log note at `logPath` tells of; null when its frontmatter does not parse or has no `started_at` date.
   * Throws when the note cannot be read, which may pass (a file another program holds).
   */
  async entryAt(logPath: string): Promise<AiRunLogEntry | null> {
    return this.logOf(logPath, await this.vault.readFrontmatterText(logPath)).entry;
  }

  private async readLog(logPath: string): Promise<ReadLog> {
    try {
      return this.logOf(logPath, await this.vault.readFrontmatterText(logPath));
    } catch {
      return { logPath, claim: null, entry: null };
    }
  }

  private logOf(logPath: string, noteText: string): ReadLog {
    let frontmatter: Record<string, unknown>;
    try {
      frontmatter = this.frontmatter.noteFromText(noteText).frontmatter;
    } catch {
      return { logPath, claim: null, entry: null };
    }
    const owner = ownerOf(frontmatter);
    const start = startOf(frontmatter);
    if (!start) return { logPath, claim: owner.claim, entry: null };
    const run: AiRunSummary = {
      logPath,
      status: text(frontmatter.status),
      mode: text(frontmatter.mode) ?? 'headless',
      startedAt: start.startedAt,
      endedAt: text(frontmatter.ended_at),
      exitCode: finite(frontmatter.exit_code),
      costUsd: finite(frontmatter.cost_usd),
      numTurns: finite(frontmatter.num_turns),
      error: text(frontmatter.error),
    };
    const entry = { run, at: start.at, ...owner, host: text(frontmatter.host), recipePath: text(frontmatter.recipe_path) };
    return { logPath, claim: owner.claim, entry };
  }
}

/** Log paths without .md, the plugin's collision numbers read as numbers (`…-x` < `…-x-2` < `…-x-10`), in one fixed locale. */
const LOG_STEM_ORDER = new Intl.Collator('en', { numeric: true });

/**
 * Newest started_at first; the same start, the later log first: the plugin
 * names the next run in the same second `…-2.md`, then `…-3.md`.
 */
export function newestFirst(a: AiRunLogEntry, b: AiRunLogEntry): number {
  const stem = (entry: AiRunLogEntry): string => entry.run.logPath.replace(/\.md$/, '');
  return b.at - a.at || LOG_STEM_ORDER.compare(stem(b), stem(a));
}
