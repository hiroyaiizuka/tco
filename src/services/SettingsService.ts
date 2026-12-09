import type { TaskChuteSettings } from '../types/index.js';
import type { VaultService } from './VaultService.js';
import { FOLDER_NAME_PAIRS, type FolderKind, type FolderNameChoices } from './folderNames.js';
import { DEFAULT_GOAL_TITLE_PREFIX, DEFAULT_PROJECT_TITLE_PREFIX } from './goalConfig.js';
import { pickAllowedKeys, isSafeKey, MAX_REMIND_MINUTES } from '../utils/security.js';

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

  return result;
}

export class SettingsService {
  private settings: TaskChuteSettings | null = null;

  constructor(private readonly vault: VaultService) {}

  /** Load settings from data.json */
  async loadSettings(): Promise<TaskChuteSettings> {
    if (this.settings) return this.settings;

    if (!this.vault.fileExists(SETTINGS_PATH)) {
      this.settings = { ...DEFAULT_SETTINGS };
      return this.settings;
    }

    try {
      const raw = await this.vault.readFile(SETTINGS_PATH);
      const rawParsed = JSON.parse(raw) as Record<string, unknown>;
      const safeFields = pickAllowedKeys<Record<string, unknown>>(rawParsed, ALLOWED_SETTINGS_KEYS);
      this.settings = { ...DEFAULT_SETTINGS, ...normalizeSettings(safeFields) };
      return this.settings;
    } catch {
      this.settings = { ...DEFAULT_SETTINGS };
      return this.settings;
    }
  }

  /** Get cached settings (must call loadSettings first) */
  getSettings(): TaskChuteSettings {
    if (!this.settings) {
      throw new Error('Settings not loaded. Call loadSettings() first.');
    }
    return this.settings;
  }
}
