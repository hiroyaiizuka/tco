import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import type { FrontmatterService } from './FrontmatterService.js';
import { isFiniteNumber } from '../utils/number.js';
import { taskNoteName } from '../utils/taskTitle.js';

/** One AI run, from the frontmatter of the log note the plugin writes (AiTaskLogWriter.composeFrontmatter). */
export interface AiRunSummary {
  logPath: string;
  status: string | null;
  /** The plugin stamps `mode: terminal` only; a note without it is a headless run. */
  mode: string;
  startedAt: string;
  endedAt: string | null;
  exitCode: number | null;
  costUsd: number | null;
  numTurns: number | null;
  error: string | null;
}

/** A run read for `tco ai logs`: its summary, and what its log says of the task, host and recipe. */
export interface AiRunLogEntry {
  run: AiRunSummary;
  /** The log's `run_id`, which ties a report to the run (aiRunReport.ts); null in the logs of a plugin that writes none. */
  runId: string | null;
  /** started_at as epoch milliseconds. */
  at: number;
  taskPath: string | null;
  taskName: string | null;
  /**
   * The log's `task_path` is the empty string: a shell session the plugin
   * opened (AiTaskManager.startShellSession, `host: shell`), no task's run.
   */
  taskless: boolean;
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

/** A string value, or null when it is not one or is empty. */
function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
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

export type AiRunOwner = Pick<AiRunLogEntry, 'runId' | 'taskPath' | 'taskName' | 'taskless'>;

/** Which run a log is, and whose. */
export function ownerOf({ run_id: runId, task_path: taskPath, task_name: taskName }: Record<string, unknown>): AiRunOwner {
  return { runId: text(runId), taskPath: text(taskPath), taskName: text(taskName), taskless: taskPath === '' };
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
async function monthLogFiles(vault: VaultService, logsPath: string, month: string): Promise<string[]> {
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
  constructor(
    private readonly vault: VaultService,
    private readonly pathService: PathService,
    private readonly frontmatter: FrontmatterService,
  ) {}

  get logsPath(): string {
    return this.pathService.getAiLogsPath();
  }

  /**
   * The run of this note that started last (isRunOfNote, newestFirst), read as
   * `tco ai logs --task` reads a month. Months are read newest first, stopping
   * at the first that has one. A log note whose frontmatter does not parse or
   * has no `started_at` date is skipped.
   */
  async latestRun(task: { filePath: string; name: string }): Promise<AiRunSummary | null> {
    return (await this.latestEntry(task))?.run ?? null;
  }

  /** latestRun, with what its log says of the run besides its summary. */
  async latestEntry(task: { filePath: string; name: string }): Promise<AiRunLogEntry | null> {
    for (const month of await monthFolders(this.vault, this.logsPath)) {
      const { runs } = await this.monthRuns(month, task.name);
      const latest = runs
        .filter(entry => isRunOfNote(entry, task))
        .reduce<AiRunLogEntry | null>((newest, entry) => (newest && newestFirst(newest, entry) <= 0 ? newest : entry), null);
      if (latest) return latest;
    }
    return null;
  }

  /**
   * The run logs right in one YYYY-MM folder, where the plugin writes them;
   * with a task name, only those named after it: the plugin names a log after
   * the note's name when the run started, which a log of this path shares. A
   * note whose frontmatter does not parse or has no `started_at` date is in
   * `skipped`, in file name order. An empty string reads as null.
   */
  async monthRuns(month: string, taskName?: string): Promise<{ runs: AiRunLogEntry[]; skipped: string[] }> {
    const named = taskName === undefined ? null : logFileName(taskName.normalize('NFC'));
    const runs: AiRunLogEntry[] = [];
    const skipped: string[] = [];
    for (const logPath of await monthLogFiles(this.vault, this.logsPath, month)) {
      if (named && !named.test(logFileNameOf(logPath))) continue;
      const found = await this.readRun(logPath);
      if (!found) {
        skipped.push(logPath);
        continue;
      }
      const { host, recipe_path: recipePath } = found.frontmatter;
      runs.push({
        run: found.run,
        at: found.at,
        ...ownerOf(found.frontmatter),
        host: text(host),
        recipePath: text(recipePath),
      });
    }
    return { runs, skipped: skipped.sort() };
  }

  /**
   * The taskId of the note each run belongs to (isRunOfNote), or null: the note
   * at its `task_path`, or, in a log without one, the only note named its
   * `task_name`; and the log is named after that note, as --task reads it.
   * Reads the frontmatter of those notes only.
   */
  async taskIdsOf(entries: AiRunLogEntry[]): Promise<Array<string | null>> {
    if (entries.length === 0) return [];
    const { byPath, byName } = await indexTaskNotes(this.vault, this.pathService.getTaskFolderPath());
    const taskIds = new Map<string, Promise<string | null>>();
    const taskIdAt = (filePath: string): Promise<string | null> => {
      const known = taskIds.get(filePath);
      if (known) return known;
      const read = this.frontmatter.parseFrontmatter(filePath).then(({ data }) => text(data.taskId), () => null);
      taskIds.set(filePath, read);
      return read;
    };
    return Promise.all(entries.map(entry => {
      const filePath = entry.taskless
        ? null
        : entry.taskPath === null
          ? (entry.taskName === null ? null : byName.get(entry.taskName.normalize('NFC')) ?? null)
          : byPath.get(entry.taskPath.normalize('NFC')) ?? null;
      // A log not named after the note is not its run in --task (monthRuns), so it has no taskId either.
      return filePath === null || !logFileName(taskNoteName(filePath).normalize('NFC')).test(logFileNameOf(entry.run.logPath)) ? null : taskIdAt(filePath);
    }));
  }

  private async readRun(logPath: string): Promise<{ run: AiRunSummary; at: number; frontmatter: Record<string, unknown> } | null> {
    let frontmatter: Record<string, unknown>;
    try {
      frontmatter = this.frontmatter.noteFromText(await this.vault.readFile(logPath)).frontmatter;
    } catch {
      return null;
    }
    const start = startOf(frontmatter);
    if (!start) return null;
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
    return { run, at: start.at, frontmatter };
  }
}

/**
 * Whether a run is of this note, in `tco show`'s lastAiRun and `tco ai logs --task`:
 * its `task_path` is the note's path, or, in a log without a `task_path`, its
 * `task_name` is the note's name. A shell session (`task_path: ""`) is no note's.
 * Compared in NFC, as Obsidian names files: the plugin's `task_path` is NFC
 * whatever the disk holds.
 */
export function isRunOfNote(
  entry: Pick<AiRunLogEntry, 'taskPath' | 'taskName' | 'taskless'>,
  note: { filePath: string; name: string },
): boolean {
  if (entry.taskless) return false;
  if (entry.taskPath !== null) return entry.taskPath.normalize('NFC') === note.filePath.normalize('NFC');
  return entry.taskName !== null && entry.taskName.normalize('NFC') === note.name.normalize('NFC');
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
