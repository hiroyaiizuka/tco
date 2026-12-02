import type { VaultService } from './VaultService.js';
import { PLUGIN_DIR } from './SettingsService.js';
import { FrontmatterService, normalizeReminderTime } from './FrontmatterService.js';
import { isAiTask } from '../utils/aiTask.js';
import { knownAiTaskHost, promptMarkersBroken, readAiTaskLink } from '../utils/aiTaskRead.js';
import { isObject } from '../utils/object.js';

// Small reads tco doctor makes, each on its own; none writes.

export interface FileStatus {
  path: string;
  exists: boolean;
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The plugin's version from its manifest.json, or null when there is none to read. */
export async function pluginVersion(vault: VaultService): Promise<string | null> {
  try {
    const manifest: unknown = JSON.parse(await vault.readFile(`${PLUGIN_DIR}/manifest.json`));
    return isObject(manifest) && typeof manifest.version === 'string' ? manifest.version : null;
  } catch {
    return null;
  }
}

/** The frontmatter dates the plugin reads as plain days (YYYY-MM-DD). */
export const DATE_KEYS = ['target_date', 'routine_start', 'routine_end'] as const;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}[Tt ]/;

export interface TaskNoteScan {
  /**
   * Notes whose date keys hold a date-time (`2026-02-10T00:00:00.000Z`, as a
   * YAML dump of a Date writes, or `2026-02-10 09:00`), read as written.
   */
  dateTimes: string[];
  ai: {
    /** Notes with `ai_task: true`. */
    tasks: number;
    /** Of those, linked to a task by an enabled `obsidian_sync`. */
    linked: number;
    /** Not linked, with a scheduled time: the ones the plugin's automatic run may pick up. */
    scheduled: number;
    /** Prompt markers the plugin's AiTaskEditService refuses to edit. */
    brokenMarkers: string[];
    /** No `ai_task_host`, or one the plugin does not know; it runs them with claude. */
    unknownHost: string[];
  };
}

/**
 * Each note of the task folder, read once and as written. A note that does
 * not parse is skipped: it is not these checks' to report.
 */
export async function scanTaskNotes(vault: VaultService, taskFolder: string): Promise<TaskNoteScan> {
  const frontmatterService = new FrontmatterService(vault);
  const scan: TaskNoteScan = { dateTimes: [], ai: { tasks: 0, linked: 0, scheduled: 0, brokenMarkers: [], unknownHost: [] } };
  for (const path of (await vault.listMarkdownFiles(taskFolder)).sort()) {
    let raw: string;
    let frontmatter: Record<string, unknown>;
    try {
      raw = await vault.readFile(path);
      frontmatter = frontmatterService.noteFromText(raw).frontmatter;
    } catch {
      continue;
    }
    if (DATE_KEYS.some(key => typeof frontmatter[key] === 'string' && DATE_TIME.test(frontmatter[key]))) scan.dateTimes.push(path);
    if (!isAiTask(frontmatter)) continue;
    const { ai } = scan;
    ai.tasks += 1;
    if (readAiTaskLink(frontmatter)?.enabled) ai.linked += 1;
    else if (normalizeReminderTime(scheduledTime(frontmatter))) ai.scheduled += 1;
    if (promptMarkersBroken(raw)) ai.brokenMarkers.push(path);
    if (knownAiTaskHost(frontmatter.ai_task_host) === null) ai.unknownHost.push(path);
  }
  return scan;
}

/** The start time as the plugin reads it (getScheduledTime): `scheduled_time`, else the legacy `開始時刻`. */
function scheduledTime(frontmatter: Record<string, unknown>): string | undefined {
  const value = frontmatter.scheduled_time || frontmatter['開始時刻'];
  return typeof value === 'string' ? value : undefined;
}

/** Why a file is not a JSON object, or null when it is one. */
export async function jsonObjectProblem(vault: VaultService, path: string): Promise<string | null> {
  try {
    return isObject(JSON.parse(await vault.readFile(path))) ? null : `Failed to parse ${path}: not a JSON object`;
  } catch (err) {
    return `Failed to parse ${path}: ${errorMessage(err)}`;
  }
}

/** Up to five paths for a check's message. */
export function firstPaths(paths: string[]): string {
  return paths.slice(0, 5).join(', ') + (paths.length > 5 ? ', ...' : '');
}

export function fileStatus(vault: VaultService, path: string): FileStatus {
  return { path, exists: vault.fileExists(path) };
}
