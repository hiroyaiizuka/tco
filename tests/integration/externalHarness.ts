import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { runCli } from '../../src/cli';
import { addCommand, type AddOptions } from '../../src/commands/add';
import { FrontmatterService } from '../../src/services/FrontmatterService';
import { markerOfFrontmatter } from '../../src/services/externalMarker';
import { VaultService } from '../../src/services/VaultService';
import type { LockTiming } from '../../src/utils/fileLock';
import { posixRelative, type CommandRun, type ExecutionSandbox } from './execution-sandbox';

export const TASKS = 'TaskChute/Task';

/** Every file and folder under the sandbox (vault and HOME): a file by mtime and sha256, a folder by mtime. */
export function diskTree(box: ExecutionSandbox): Map<string, string> {
  const entries = new Map<string, string>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const key = posixRelative(box.workDir, path);
      const { mtimeMs } = statSync(path);
      if (entry.isDirectory()) {
        entries.set(`${key}/`, `${mtimeMs}`);
        walk(path);
      } else {
        entries.set(key, `${mtimeMs} ${createHash('sha256').update(readFileSync(path)).digest('hex')}`);
      }
    }
  };
  walk(box.workDir);
  return entries;
}

/** The task notes holding this marker, read as tco reads it, by vault path. */
export function markedNotes(box: ExecutionSandbox, source: string, id: string): string[] {
  const frontmatter = new FrontmatterService(new VaultService(box.vault));
  return readdirSync(box.path(TASKS)).filter(name => name.endsWith('.md')).sort()
    .filter(name => {
      const marker = markerOfFrontmatter(frontmatter.noteFromText(readFileSync(box.path(`${TASKS}/${name}`), 'utf-8')).frontmatter);
      return marker?.source === source && marker.id === id;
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
