import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { RunResult, Sandbox } from './tco';

/** What the E2E of `tco add --source --source-id` share. */

export const TASKS = ['TaskChute', 'Task'];

export type Added = {
  success: boolean; taskId: string; name: string; filePath: string; date: string; scheduledTime?: string | null;
  alreadyExists: boolean; externalSource: string; externalId: string;
};

export function parsed(result: RunResult): Added {
  return JSON.parse(result.stdout) as Added;
}

/**
 * Every file (mtime and sha256) and folder (mtime) under the sandbox, the vault and HOME; a link by where it points
 * and anything else by its mtime, neither followed nor read.
 */
export function diskTree(sandbox: Sandbox): Map<string, string> {
  const entries = new Map<string, string>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const key = relative(sandbox.root, path).split('\\').join('/');
      const { mtimeMs } = lstatSync(path);
      if (entry.isDirectory()) {
        entries.set(`${key}/`, `${mtimeMs}`);
        walk(path);
      } else if (entry.isSymbolicLink()) {
        entries.set(key, `link ${readlinkSync(path)}`);
      } else if (entry.isFile()) {
        entries.set(key, `${mtimeMs} ${createHash('sha256').update(readFileSync(path)).digest('hex')}`);
      } else {
        entries.set(key, `special ${mtimeMs}`);
      }
    }
  };
  walk(sandbox.root);
  return entries;
}

/** The frontmatter between a first line `---` and the next (after a BOM), read as YAML 1.2 apart from tco's code. */
function frontmatterOf(text: string): Record<string, unknown> | null {
  const lines = text.replace(/^\uFEFF/u, '').split(/\r?\n/u);
  const close = lines.indexOf('---', 1);
  if (lines[0] !== '---' || close < 0) return null;
  try {
    const data: unknown = parseYaml(lines.slice(1, close).join('\n'));
    return data !== null && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : {};
  } catch {
    return null;
  }
}

/** The notes in the task folder whose frontmatter holds `external_source: gcal` and this `external_id` as strings. */
export function markedNotes(sandbox: Sandbox, id: string, source = 'gcal'): string[] {
  return readdirSync(sandbox.path(...TASKS)).filter(name => name.endsWith('.md')).sort().filter(name => {
    const data = frontmatterOf(readFileSync(sandbox.path(...TASKS, name), 'utf8'));
    return data?.external_source === source && data.external_id === id;
  });
}

export function hiddenInTaskFolder(sandbox: Sandbox): string[] {
  return readdirSync(sandbox.path(...TASKS)).filter(name => name.startsWith('.'));
}
