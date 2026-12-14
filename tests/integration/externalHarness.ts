import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { runCli } from '../../src/cli';
import { addCommand, type AddOptions } from '../../src/commands/add';
import type { LockTiming } from '../../src/utils/fileLock';
import { posixRelative, type CommandRun, type ExecutionSandbox } from './execution-sandbox';

export const TASKS = 'TaskChute/Task';

/**
 * Every file and folder under the sandbox (vault and HOME): a file by mtime and sha256, a folder by mtime, a link
 * by where it points and anything else (a FIFO) by its mtime, neither followed nor read.
 */
export function diskTree(box: ExecutionSandbox): Map<string, string> {
  const entries = new Map<string, string>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const key = posixRelative(box.workDir, path);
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
  walk(box.workDir);
  return entries;
}

/**
 * The frontmatter of a note's text, read apart from tco's own code: the lines between a first line `---` and the
 * next `---` (after a BOM), as YAML 1.2. Null without a block or when YAML 1.2 cannot read it.
 */
export function yaml12Frontmatter(text: string): Record<string, unknown> | null {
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

/** The task notes whose frontmatter holds this marker as two strings (read by yaml12Frontmatter), by vault path. */
export function markedNotes(box: ExecutionSandbox, source: string, id: string): string[] {
  return readdirSync(box.path(TASKS)).filter(name => name.endsWith('.md')).sort()
    .filter(name => {
      const data = yaml12Frontmatter(readFileSync(box.path(`${TASKS}/${name}`), 'utf-8'));
      return data?.external_source === source && data.external_id === id;
    })
    .map(name => `${TASKS}/${name}`);
}

/** Entries of the task folder whose name starts with a dot: lock files and temp files, none after a run. */
export function hiddenInTaskFolder(box: ExecutionSandbox): string[] {
  return readdirSync(box.path(TASKS)).filter(name => name.startsWith('.'));
}

function captured(): CommandRun {
  const log = jest.mocked(console.log);
  const exit = jest.mocked(process.exit);
  const printed = log.mock.calls.at(-1)?.[0] as string | undefined;
  return {
    exitCode: (exit.mock.calls[0] as [number] | undefined)?.[0],
    body: printed ? JSON.parse(printed) as Record<string, unknown> : {},
  };
}

function clear(): void {
  jest.mocked(console.log).mockClear();
  jest.mocked(console.error).mockClear();
  jest.mocked(process.exit).mockClear();
}

/** `tco <args> --vault <sandbox> --json`, in-process through the CLI (so --dry-run and TCO_READONLY apply). */
export async function cli(box: ExecutionSandbox, ...args: string[]): Promise<CommandRun> {
  clear();
  await runCli(['node', 'tco', ...args, '--vault', box.vault, '--json']);
  return captured();
}

/** `tco add` with an explicit clock and lock timing, as JSON. */
export async function addAt(
  box: ExecutionSandbox,
  now: Date,
  name: string,
  options: Omit<AddOptions, 'json'>,
  timing?: LockTiming,
): Promise<CommandRun> {
  clear();
  await addCommand(await box.services(), name, { json: true, ...options }, async () => '', now, timing);
  return captured();
}

/** What `tco add` prints without --json. */
export async function addText(box: ExecutionSandbox, name: string, options: Omit<AddOptions, 'json'>, now: Date): Promise<string> {
  clear();
  await addCommand(await box.services(), name, { json: false, ...options }, async () => '', now);
  return jest.mocked(console.log).mock.calls.map(call => String(call[0])).join('\n');
}
