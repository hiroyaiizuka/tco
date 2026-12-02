import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import type { FrontmatterService } from './FrontmatterService.js';
import { isFiniteNumber } from '../utils/number.js';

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
  /** started_at as epoch milliseconds. */
  at: number;
  taskPath: string | null;
  taskName: string | null;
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

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function finite(value: unknown): number | null {
  return isFiniteNumber(value) ? value : null;
}

/** The YYYY-MM folders of the AI run logs, newest first. */
async function monthFolders(vault: VaultService, logsPath: string): Promise<string[]> {
  return (await vault.listFolders(logsPath))
    .filter(name => MONTH_FOLDER.test(name))
    .sort()
    .reverse()
    .map(name => `${logsPath}/${name}`);
}

/** How many month folders and run notes the AI log folder holds (tco doctor's ai-logs). */
export async function aiLogsInventory(vault: VaultService, logsPath: string): Promise<AiLogsInventory> {
  const months = await monthFolders(vault, logsPath);
  let notes = 0;
  for (const month of months) notes += (await vault.listMarkdownFiles(month)).length;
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
   * The run of this note that started last: a log whose `task_path` is the
   * note's path, or, in a log without a `task_path`, whose `task_name` is its
   * name. Months are read newest first, stopping at the first that has one.
   * A log note whose frontmatter does not parse or has no `started_at` date is skipped.
   * Only notes named after the task are read: the plugin names a log after
   * the note's name when the run started, which a log of this path shares.
   */
  async latestRun(task: { filePath: string; name: string }): Promise<AiRunSummary | null> {
    const named = logFileName(task.name.normalize('NFC'));
    for (const month of await monthFolders(this.vault, this.logsPath)) {
      let latest: { run: AiRunSummary; at: number } | null = null;
      const logs = (await this.vault.listMarkdownFiles(month)).filter(path => named.test(path.slice(path.lastIndexOf('/') + 1).normalize('NFC')));
      for (const logPath of logs.sort()) {
        const found = await this.readRun(logPath);
        if (!found || !this.isRunOf(found.frontmatter, task)) continue;
        if (!latest || found.at > latest.at) latest = { run: found.run, at: found.at };
      }
      if (latest) return latest.run;
    }
    return null;
  }

  /**
   * The run logs right in one YYYY-MM folder, where the plugin writes them;
   * with a task name, only those named after it, as latestRun reads them. A
   * note whose frontmatter does not parse or has no `started_at` date is in
   * `skipped`, in file name order. An empty string reads as null.
   */
  async monthRuns(month: string, taskName?: string): Promise<{ runs: AiRunLogEntry[]; skipped: string[] }> {
    const folder = `${this.logsPath}/${month}`;
    const named = taskName === undefined ? null : logFileName(taskName.normalize('NFC'));
    const runs: AiRunLogEntry[] = [];
    const skipped: string[] = [];
    for (const logPath of await this.vault.listMarkdownFiles(folder)) {
      const fileName = logPath.slice(folder.length + 1);
      if (fileName.includes('/') || (named && !named.test(fileName.normalize('NFC')))) continue;
      const found = await this.readRun(logPath);
      if (!found) {
        skipped.push(logPath);
        continue;
      }
      const { task_path: taskPath, task_name: name, host, recipe_path: recipePath } = found.frontmatter;
      runs.push({
        run: found.run,
        at: found.at,
        taskPath: text(taskPath) || null,
        taskName: text(name) || null,
        host: text(host) || null,
        recipePath: text(recipePath) || null,
      });
    }
    return { runs, skipped: skipped.sort() };
  }

  /**
   * The taskId of the note each run belongs to (isRunOfNote), or null: the note
   * at its `task_path`, or, in a log without one, the only note named its
   * `task_name`. Reads the frontmatter of those notes only.
   */
  async taskIdsOf(entries: AiRunLogEntry[]): Promise<Array<string | null>> {
    if (entries.length === 0) return [];
    const byPath = new Map<string, string>();
    const byName = new Map<string, string | null>();
    for (const filePath of await this.vault.listMarkdownFiles(this.pathService.getTaskFolderPath())) {
      byPath.set(filePath.normalize('NFC'), filePath);
      const name = noteName(filePath).normalize('NFC');
      byName.set(name, byName.has(name) ? null : filePath);
    }
    const taskIds = new Map<string, Promise<string | null>>();
    const taskIdAt = (filePath: string): Promise<string | null> => {
      const known = taskIds.get(filePath);
      if (known) return known;
      const read = this.frontmatter.parseFrontmatter(filePath).then(({ data }) => text(data.taskId), () => null);
      taskIds.set(filePath, read);
      return read;
    };
    return Promise.all(entries.map(entry => {
      const filePath = entry.taskPath === null
        ? (entry.taskName === null ? null : byName.get(entry.taskName.normalize('NFC')) ?? null)
        : byPath.get(entry.taskPath.normalize('NFC')) ?? null;
      return filePath === null ? null : taskIdAt(filePath);
    }));
  }

  private isRunOf(frontmatter: Record<string, unknown>, task: { filePath: string; name: string }): boolean {
    return isRunOfNote(text(frontmatter.task_path) || null, text(frontmatter.task_name), task);
  }

  private async readRun(logPath: string): Promise<{ run: AiRunSummary; at: number; frontmatter: Record<string, unknown> } | null> {
    let frontmatter: Record<string, unknown>;
    try {
      frontmatter = this.frontmatter.noteFromText(await this.vault.readFile(logPath)).frontmatter;
    } catch {
      return null;
    }
    const startedAt = text(frontmatter.started_at);
    const at = startedAt === null ? NaN : Date.parse(startedAt);
    if (startedAt === null || Number.isNaN(at)) return null;
    const run: AiRunSummary = {
      logPath,
      status: text(frontmatter.status),
      mode: text(frontmatter.mode) ?? 'headless',
      startedAt,
      endedAt: text(frontmatter.ended_at),
      exitCode: finite(frontmatter.exit_code),
      costUsd: finite(frontmatter.cost_usd),
      numTurns: finite(frontmatter.num_turns),
      error: text(frontmatter.error),
    };
    return { run, at, frontmatter };
  }
}

/**
 * Whether a run is of this note, in `tco show`'s lastAiRun and `tco ai logs --task`:
 * its `task_path` is the note's path, or, in a log without a `task_path`, its
 * `task_name` is the note's name. Compared in NFC, as Obsidian names files:
 * the plugin's `task_path` is NFC whatever the disk holds.
 */
export function isRunOfNote(taskPath: string | null, taskName: string | null, note: { filePath: string; name: string }): boolean {
  if (taskPath !== null) return taskPath.normalize('NFC') === note.filePath.normalize('NFC');
  return taskName !== null && taskName.normalize('NFC') === note.name.normalize('NFC');
}

/** A task note's name: its file name without .md, as TaskLoaderService names it. */
export function noteName(filePath: string): string {
  return filePath.slice(filePath.lastIndexOf('/') + 1).replace(/\.md$/, '');
}
