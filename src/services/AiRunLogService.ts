import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import { FrontmatterService } from './FrontmatterService.js';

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
  private readonly frontmatter: FrontmatterService;

  constructor(private readonly vault: VaultService, private readonly pathService: PathService) {
    this.frontmatter = new FrontmatterService(vault);
  }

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
   */
  async latestRun(task: { filePath: string; name: string }): Promise<AiRunSummary | null> {
    for (const month of await this.monthFolders()) {
      let latest: { run: AiRunSummary; at: number } | null = null;
      for (const logPath of (await this.vault.listMarkdownFiles(month)).sort()) {
        const found = await this.readRun(logPath);
        if (!found || !this.isRunOf(found.frontmatter, task)) continue;
        if (!latest || found.at > latest.at) latest = { run: found.run, at: found.at };
      }
      if (latest) return latest.run;
    }
    return null;
  }

  private isRunOf(frontmatter: Record<string, unknown>, task: { filePath: string; name: string }): boolean {
    const taskPath = frontmatter.task_path;
    if (typeof taskPath === 'string' && taskPath.length > 0) return taskPath === task.filePath;
    return frontmatter.task_name === task.name;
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
