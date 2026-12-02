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

/** A task note as `tco ai logs` matches runs to it. */
export interface AiLogTaskNote {
  filePath: string;
  name: string;
  taskId: string | null;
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
   * Every run log in one YYYY-MM folder, in file name order. A note whose
   * frontmatter does not parse or has no `started_at` date is in `skipped`.
   */
  async monthRuns(month: string): Promise<{ runs: AiRunLogEntry[]; skipped: string[] }> {
    const runs: AiRunLogEntry[] = [];
    const skipped: string[] = [];
    for (const logPath of (await this.vault.listMarkdownFiles(`${this.logsPath}/${month}`)).sort()) {
      const found = await this.readRun(logPath);
      if (!found) {
        skipped.push(logPath);
        continue;
      }
      const { task_path: taskPath, task_name: taskName, host, recipe_path: recipePath } = found.frontmatter;
      runs.push({
        run: found.run,
        at: found.at,
        taskPath: text(taskPath) || null,
        taskName: text(taskName),
        host: text(host),
        recipePath: text(recipePath),
      });
    }
    return { runs, skipped };
  }

  /** The task notes in the task folder, in the order TaskMutationService.findTaskByTaskId reads them; a note that does not parse is left out. */
  async taskNotes(): Promise<AiLogTaskNote[]> {
    const notes: AiLogTaskNote[] = [];
    for (const filePath of await this.vault.listMarkdownFiles(this.pathService.getTaskFolderPath())) {
      try {
        const { data } = await this.frontmatter.parseFrontmatter(filePath);
        const name = filePath.slice(filePath.lastIndexOf('/') + 1).replace(/\.md$/, '');
        notes.push({ filePath, name, taskId: text(data.taskId) });
      } catch {
        continue;
      }
    }
    return notes;
  }

  /** Compared in NFC, as Obsidian names files: the plugin's `task_path` is NFC whatever the disk holds. */
  private isRunOf(frontmatter: Record<string, unknown>, task: { filePath: string; name: string }): boolean {
    const { task_path: taskPath, task_name: taskName } = frontmatter;
    if (typeof taskPath === 'string' && taskPath.length > 0) return taskPath.normalize('NFC') === task.filePath.normalize('NFC');
    return typeof taskName === 'string' && taskName.normalize('NFC') === task.name.normalize('NFC');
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
 * Which runs belong to this note in `tco ai logs --task`: a run whose
 * `task_path` is the note's path; or, when the log has no `task_path` or its
 * `task_path` names no note in the task folder now (the note was moved), whose
 * `task_name` is the note's name and no other note's. Compared in NFC, as in latestRun.
 */
export function runsOfNote(note: AiLogTaskNote, notes: AiLogTaskNote[]): (entry: AiRunLogEntry) => boolean {
  const nfc = (value: string): string => value.normalize('NFC');
  const notePath = nfc(note.filePath);
  const noteName = nfc(note.name);
  const paths = new Set(notes.map(candidate => nfc(candidate.filePath)));
  const nameIsThisNotesOnly = notes.filter(candidate => nfc(candidate.name) === noteName).length === 1;
  return entry => {
    const taskPath = entry.taskPath === null ? null : nfc(entry.taskPath);
    if (taskPath === notePath) return true;
    if (taskPath !== null && paths.has(taskPath)) return false;
    return nameIsThisNotesOnly && entry.taskName !== null && nfc(entry.taskName) === noteName;
  };
}
