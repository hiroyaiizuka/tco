import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import type { FrontmatterService } from './FrontmatterService.js';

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

/** `YYYYMMDD-HHmmss-<name>.md`, or `…-<name>-2.md` when that was taken: the plugin's names for this task's logs. */
function logFileName(taskName: string): RegExp {
  const name = sanitizeTaskName(taskName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^\\d{8}-\\d{6}-${name}(?:-\\d+)?\\.md$`, 'u');
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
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

  /** The YYYY-MM folders, newest first. */
  private async monthFolders(): Promise<string[]> {
    const logs = this.pathService.getAiLogsPath();
    return (await this.vault.listFolders(logs))
      .filter(name => MONTH_FOLDER.test(name))
      .sort()
      .reverse()
      .map(name => `${logs}/${name}`);
  }

  async inventory(): Promise<AiLogsInventory> {
    const path = this.pathService.getAiLogsPath();
    const months = await this.monthFolders();
    let notes = 0;
    for (const month of months) notes += (await this.vault.listMarkdownFiles(month)).length;
    return { path, exists: this.vault.fileExists(path), months: months.length, notes };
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
    for (const month of await this.monthFolders()) {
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
