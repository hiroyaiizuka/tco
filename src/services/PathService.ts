import type { TaskChuteSettings } from '../types/index.js';

const GROUP = 'TaskChute';
const SUBDIR_TASK = 'Task';
const SUBDIR_LOG = 'Log';
const SUBDIR_RECIPE = 'Recipes';
const SUBDIR_AI_LOGS = 'AI/Logs';

/**
 * PathService - Resolves paths based on plugin settings.
 * Uses forward-slash separated vault-relative paths.
 */
export class PathService {
  constructor(private readonly settings: TaskChuteSettings) {}

  private resolveBase(): string {
    const mode = this.settings.locationMode ?? 'vaultRoot';
    if (mode === 'specifiedFolder') {
      const specified = (this.settings.specifiedFolder || '').trim();
      if (specified) return this.normalizePath(specified);
    }
    return '';
  }

  private join(...parts: string[]): string {
    const filtered = parts.filter(p => p && p.trim().length > 0);
    return this.normalizePath(filtered.join('/'));
  }

  private normalizePath(path: string): string {
    return path.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\/|\/$/g, '');
  }

  /** Get TaskChute/Task folder path */
  getTaskFolderPath(): string {
    const base = this.resolveBase();
    return this.join(base, GROUP, SUBDIR_TASK);
  }

  /** Get TaskChute/Recipes folder path (the plugin's getRecipeFolderPath) */
  getRecipeFolderPath(): string {
    return this.join(this.resolveBase(), GROUP, SUBDIR_RECIPE);
  }

  /** TaskChute/AI/Logs, where the plugin writes a note per AI run in YYYY-MM folders (the plugin's getAiLogsPath) */
  getAiLogsPath(): string {
    return this.join(this.resolveBase(), GROUP, SUBDIR_AI_LOGS);
  }

  /** Get TaskChute/Log folder path */
  getLogDataPath(): string {
    const base = this.resolveBase();
    return this.join(base, GROUP, SUBDIR_LOG);
  }
}
