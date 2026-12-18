import type { TaskChuteSettings } from '../types/index.js';
import type { VaultService } from './VaultService.js';
import { FOLDER_NAME_PAIRS, type FolderKind, type FolderNameChoices } from './folderNames.js';
import { DEFAULT_GOAL_TITLE_PREFIX, DEFAULT_PROJECT_TITLE_PREFIX } from './goalConfig.js';
import { pickAllowedKeys, isSafeKey, MAX_REMIND_MINUTES } from '../utils/security.js';
import { TcoError } from '../utils/tcoError.js';
import { isMissing, UnreadableError } from '../utils/unreadable.js';
import { isUtf8 } from '../utils/utf8.js';

/** The TaskChute plugin's folder in the vault. */
export const PLUGIN_DIR = '.obsidian/plugins/taskchute-plus';
export const SETTINGS_PATH = `${PLUGIN_DIR}/data.json`;

const DEFAULT_SETTINGS: TaskChuteSettings = {
  projectTitlePrefix: DEFAULT_PROJECT_TITLE_PREFIX,
  goalFeatureEnabled: false,
  goalTitlePrefix: DEFAULT_GOAL_TITLE_PREFIX,
  useOrderBasedSort: true,
  slotKeys: {},
};

const ALLOWED_SETTINGS_KEYS = new Set([
  'locationMode', 'specifiedFolder',
  'projectsFolder', 'projectTitlePrefix', 'projectTemplatePath',
  'goalFeatureEnabled', 'goalsFolder', 'goalTitlePrefix',
  'recipeFeatureEnabled',
  'folderNames',
  'useOrderBasedSort', 'slotKeys', 'customSections', 'defaultReminderMinutes',
  'aiTaskLogRetentionDays',
]);

function normalizeSettings(raw: Partial<Record<string, unknown>>): Partial<TaskChuteSettings> {
  const result: Partial<TaskChuteSettings> = {};

  if (raw.locationMode === 'vaultRoot' || raw.locationMode === 'specifiedFolder') {
    result.locationMode = raw.locationMode;
  }

  if (typeof raw.specifiedFolder === 'string' && raw.specifiedFolder.length > 0) {
    result.specifiedFolder = raw.specifiedFolder;
  }

  if (typeof raw.projectsFolder === 'string') {
    const trimmed = raw.projectsFolder.trim();
    if (trimmed.length > 0) result.projectsFolder = trimmed;
  } else if (raw.projectsFolder === null) {
    result.projectsFolder = null;
  }

  if (typeof raw.projectTitlePrefix === 'string') {
    result.projectTitlePrefix = raw.projectTitlePrefix;
  }

  // Trimmed where it is used, as the plugin's createProject does.
  if (typeof raw.projectTemplatePath === 'string' || raw.projectTemplatePath === null) {
    result.projectTemplatePath = raw.projectTemplatePath;
  }

  if (typeof raw.goalFeatureEnabled === 'boolean') {
    result.goalFeatureEnabled = raw.goalFeatureEnabled;
  }

  if (typeof raw.goalsFolder === 'string') {
    const trimmed = raw.goalsFolder.trim();
    if (trimmed.length > 0) result.goalsFolder = trimmed;
  } else if (raw.goalsFolder === null) {
    result.goalsFolder = null;
  }

  if (typeof raw.goalTitlePrefix === 'string') {
    result.goalTitlePrefix = raw.goalTitlePrefix;
  }

  if (typeof raw.recipeFeatureEnabled === 'boolean') {
    result.recipeFeatureEnabled = raw.recipeFeatureEnabled;
  }

  if (raw.folderNames && typeof raw.folderNames === 'object' && !Array.isArray(raw.folderNames)) {
    const safeFolderNames: FolderNameChoices = {};
    for (const [k, v] of Object.entries(raw.folderNames as Record<string, unknown>)) {
      if (isSafeKey(k) && Object.prototype.hasOwnProperty.call(FOLDER_NAME_PAIRS, k) && typeof v === 'string') {
        safeFolderNames[k as FolderKind] = v;
      }
    }
    if (Object.keys(safeFolderNames).length > 0) {
      result.folderNames = safeFolderNames;
    }
  }

  if (typeof raw.useOrderBasedSort === 'boolean') {
    result.useOrderBasedSort = raw.useOrderBasedSort;
  }

  if (raw.slotKeys && typeof raw.slotKeys === 'object' && !Array.isArray(raw.slotKeys)) {
    const safeSlotKeys: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw.slotKeys as Record<string, unknown>)) {
      if (isSafeKey(k) && typeof v === 'string') {
        safeSlotKeys[k] = v;
      }
    }
    result.slotKeys = safeSlotKeys;
  }

  if (Array.isArray(raw.customSections)) {
    result.customSections = raw.customSections;
  }

  if (typeof raw.defaultReminderMinutes === 'number' &&
    raw.defaultReminderMinutes >= 0 && raw.defaultReminderMinutes <= MAX_REMIND_MINUTES) {
    result.defaultReminderMinutes = raw.defaultReminderMinutes;
  }

  // As the plugin's prepareSettings (app/bootstrap.ts) makes it: whole days, at least 1; anything but a number is the default.
  if (typeof raw.aiTaskLogRetentionDays === 'number' && Number.isFinite(raw.aiTaskLogRetentionDays)) {
    result.aiTaskLogRetentionDays = Math.max(1, Math.round(raw.aiTaskLogRetentionDays));
  }

  return result;
}

export class SettingsService {
  private settings: TaskChuteSettings | null = null;
  /** Why data.json, which is there or may be, could not be read as JSON: the defaults stand in for it. */
  private unread: string | null = null;

  constructor(private readonly vault: VaultService) {}

  /**
   * Load settings from data.json. One that is not there, or is JSON but no object (which the plugin reads as no
   * settings too), gives the defaults. So does one that cannot be read or is not JSON, for every command but
   * tco add's lookup of a marker (assertRead).
   */
  async loadSettings(): Promise<TaskChuteSettings> {
    if (this.settings) return this.settings;
    this.settings = { ...DEFAULT_SETTINGS, ...await this.readSettingsFile() };
    return this.settings;
  }

  private async readSettingsFile(): Promise<Partial<TaskChuteSettings>> {
    // existsSync also says "not there" when tco may not look (a folder it cannot search); the read tells which.
    const seen = this.lookForFile();
    let text: string;
    try {
      const bytes = await this.vault.readFileBytes(SETTINGS_PATH);
      // Read on as U+FFFD, as before, for every command but tco add's lookup, which may not take another folder name.
      if (!isUtf8(bytes)) this.unread = 'it holds bytes that are not UTF-8';
      text = bytes.toString('utf-8');
    } catch (err) {
      if (seen || !isMissing(err)) this.unread = (err as Error).message;
      return {};
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      this.unread ??= (err as Error).message;
      return {};
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return normalizeSettings(pickAllowedKeys<Record<string, unknown>>(parsed as Record<string, unknown>, ALLOWED_SETTINGS_KEYS));
  }

  /**
   * Whether data.json is there, as existsSync tells. When tco cannot resolve its path in the vault (an I/O error),
   * every command stops there, as before, with the vault path and what to do.
   */
  private lookForFile(): boolean {
    try {
      return this.vault.fileExists(SETTINGS_PATH);
    } catch (err) {
      if (err instanceof TcoError || isMissing(err)) throw err;
      throw new TcoError('io_error', `tco could not look for ${SETTINGS_PATH} (${(err as Error).message}), which says where the ` +
        'task folder is; nothing was written. Make the folders on its path readable and run the command again.', { cause: err });
    }
  }

  /**
   * For a lookup that must not run on the defaults when data.json says otherwise: an UnreadableError when data.json
   * is there, or tco cannot tell, but could not be read as JSON in UTF-8. Settings that were read, or are not there, pass.
   */
  assertRead(): void {
    if (this.unread === null) return;
    throw new UnreadableError(`tco could not read ${SETTINGS_PATH} (${this.unread}), which says where the task folder is`,
      'Make the file readable, as valid JSON in UTF-8, and run the command again.');
  }

  /** Get cached settings (must call loadSettings first) */
  getSettings(): TaskChuteSettings {
    if (!this.settings) {
      throw new Error('Settings not loaded. Call loadSettings() first.');
    }
    return this.settings;
  }
}
