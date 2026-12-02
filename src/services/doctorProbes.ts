import type { VaultService } from './VaultService.js';
import { PLUGIN_DIR } from './SettingsService.js';
import { FrontmatterService } from './FrontmatterService.js';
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

/**
 * Notes whose date keys hold a date-time (`2026-02-10T00:00:00.000Z`, as a
 * YAML dump of a Date writes, or `2026-02-10 09:00`), read as written. A note that does not parse is
 * skipped: it is not this check's to report.
 */
export async function notesWithDateTimes(vault: VaultService, taskFolder: string): Promise<string[]> {
  const frontmatterService = new FrontmatterService(vault);
  const found: string[] = [];
  for (const path of await vault.listMarkdownFiles(taskFolder)) {
    try {
      const { frontmatter } = await frontmatterService.readNote(path);
      if (DATE_KEYS.some(key => typeof frontmatter[key] === 'string' && DATE_TIME.test(frontmatter[key]))) found.push(path);
    } catch {
      // Unreadable note or frontmatter.
    }
  }
  return found.sort();
}

/** Why a file is not a JSON object, or null when it is one. */
export async function jsonObjectProblem(vault: VaultService, path: string): Promise<string | null> {
  try {
    return isObject(JSON.parse(await vault.readFile(path))) ? null : `Failed to parse ${path}: not a JSON object`;
  } catch (err) {
    return `Failed to parse ${path}: ${errorMessage(err)}`;
  }
}

export function fileStatus(vault: VaultService, path: string): FileStatus {
  return { path, exists: vault.fileExists(path) };
}
