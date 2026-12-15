import type { TaskChuteSettings } from '../types/index.js';
import { FOLDER_NAME_PAIRS, decideFolderName, type FolderKind, type FolderState } from './folderNames.js';
import { obsidianNormalizePath } from '../utils/obsidianFrontmatter.js';

const GROUP = 'TaskChute';
const SUBDIR_RECIPE = 'Recipes';
const SUBDIR_AI_LOGS = 'AI/Logs';
const SUBDIR_AI_PROJECTS = 'AI/Projects';

export interface FolderStateReader {
  getFolderState(vaultRelativeDir: string, options?: { strict?: boolean }): FolderState;
}

/** How a folder kind is chosen: `strict` (tco add's lookup) when a folder that cannot be looked at must stop the command. */
export interface FolderChoice {
  strict?: boolean;
}

/**
 * PathService - Resolves paths based on plugin settings and existing vault folders.
 * Uses forward-slash separated vault-relative paths.
 *
 * Follows the plugin's decideFolderName rules (LEV-458) without writing
 * `folderNames` to data.json, and caches each folder kind once per instance
 * so reads and writes within one command always agree.
 */
export class PathService {
  /** Each kind's folder as first chosen, and whether that choice read every folder it looked at (`strict`). */
  private readonly decided = new Map<FolderKind, { path: string; strict: boolean }>();

  constructor(
    private readonly settings: TaskChuteSettings,
    private readonly vault: FolderStateReader,
  ) {}

  private resolveBase(): string {
    const mode = this.settings.locationMode ?? 'vaultRoot';
    if (mode === 'specifiedFolder') {
      const specified = (this.settings.specifiedFolder || '').trim();
      // As the plugin reads it, through Obsidian's normalizePath (no-break spaces, NFC).
      if (specified) return this.normalizePath(obsidianNormalizePath(specified));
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

  private groupPath(): string {
    return this.join(this.resolveBase(), GROUP);
  }

  /**
   * <base>/TaskChute/<Task|Tasks, …>, whichever this vault uses. Decided once per kind, and kept for every later
   * call: a strict choice reads each spelling it looks at or throws (VaultService.getFolderState), so a failed look
   * never picks the other spelling. A strict call after a lenient choice chooses again, strictly.
   */
  getGroupFolderPath(kind: FolderKind, { strict = false }: FolderChoice = {}): string {
    const cached = this.decided.get(kind);
    if (cached !== undefined && (cached.strict || !strict)) return cached.path;

    const group = this.groupPath();
    const { singular, plural } = FOLDER_NAME_PAIRS[kind];
    const remembered = this.settings.folderNames?.[kind];
    const decision = decideFolderName({
      singular,
      plural,
      remembered,
      stateOf: name => this.vault.getFolderState(this.join(group, name), { strict }),
    });
    const resolved = this.join(group, decision.name);
    this.decided.set(kind, { path: resolved, strict });
    return resolved;
  }

  /** Get <base>/TaskChute/Tasks (or Task in older vaults) folder path */
  getTaskFolderPath(choice: FolderChoice = {}): string {
    return this.getGroupFolderPath('task', choice);
  }

  /** Get <base>/TaskChute/Logs (or Log in older vaults) folder path */
  getLogDataPath(): string {
    return this.getGroupFolderPath('log');
  }

  /** Get <base>/TaskChute/Reviews (or Review in older vaults) folder path */
  getReviewDataPath(): string {
    return this.getGroupFolderPath('review');
  }

  /** The folder chosen in settings.projectsFolder, or <base>/TaskChute/Projects (or Project in older vaults). */
  getProjectFolderPath(): string {
    return this.getChosenProjectFolderPath() ?? this.getGroupFolderPath('project');
  }

  /** Only the project folder chosen in settings, through Obsidian's normalizePath as the plugin reads it; null while unset. */
  getChosenProjectFolderPath(): string | null {
    const raw = (this.settings.projectsFolder || '').trim();
    if (!raw) return null;
    const normalized = obsidianNormalizePath(raw);
    return normalized === '/' ? null : normalized;
  }

  /** Only settings.goalsFolder; null while unset (no fallback to TaskChute/Goals). */
  getGoalFolderPath(): string | null {
    const raw = (this.settings.goalsFolder || '').trim();
    if (!raw) return null;
    const normalized = this.normalizePath(raw);
    return normalized || null;
  }

  /** Get TaskChute/Recipes folder path (the plugin's getRecipeFolderPath) */
  getRecipeFolderPath(): string {
    return this.join(this.resolveBase(), GROUP, SUBDIR_RECIPE);
  }

  /** TaskChute/AI/Logs, where the plugin writes a note per AI run in YYYY-MM folders (the plugin's getAiLogsPath) */
  getAiLogsPath(): string {
    return this.join(this.resolveBase(), GROUP, SUBDIR_AI_LOGS);
  }

  /** TaskChute/AI/Projects, where each project's AI room is (the plugin's getAiProjectsPath) */
  getAiProjectsPath(): string {
    return this.join(this.resolveBase(), GROUP, SUBDIR_AI_PROJECTS);
  }
}
