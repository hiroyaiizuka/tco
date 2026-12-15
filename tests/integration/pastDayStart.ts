import { readFileSync, statSync, type PathLike, type StatOptions, type Stats } from 'node:fs';
import fsp from 'node:fs/promises';
import { basename } from 'node:path';
import { formatDate } from '../../src/utils/date';
import { at, type ExecutionSandbox } from './execution-sandbox';
import { cli } from './externalHarness';

export const MARKER = ['--source', 'gcal', '--source-id', 'g-start'];

const DAY_MS = 24 * 60 * 60 * 1000;
export const dayBefore = (date: string): string => formatDate(new Date(at(date, '12:00:00').getTime() - DAY_MS));

/** A marked task on the day its note was made, which is the day before `today`. */
export interface UndatedTask {
  taskId: string;
  notePath: string;
  madeDay: string;
  today: string;
}

/**
 * The day the note was made is the day before the one its file was really made on: Obsidian and tco read it from
 * the file's birth time, which no test can set on every OS, so stat gives it for the note's own file (its inode).
 * A new file at the note's path (a rewrite through rename) has a birth time of now, and so a day of today.
 */
async function madeTheDayBefore(box: ExecutionSandbox, notePath: string): Promise<string> {
  const realDay = formatDate(new Date(Math.round(statSync(box.path(notePath)).birthtimeMs)));
  const madeDay = dayBefore(realDay);
  const own = (await fsp.stat(box.path(notePath), { bigint: true })).ino;
  const realStat = fsp.stat;
  jest.spyOn(fsp, 'stat').mockImplementation((async (path: PathLike, options?: StatOptions) => {
    const info = await realStat(path, options);
    if (!options?.bigint && (await realStat(path, { bigint: true })).ino === own) (info as Stats).birthtimeMs = at(madeDay, '10:00:00').getTime();
    return info;
  }) as typeof fsp.stat);
  return madeDay;
}

/** A marked task whose target_date the plugin cleared (Clear destination: processFrontMatter writes in place). */
export async function clearedTask(box: ExecutionSandbox): Promise<UndatedTask> {
  const first = await cli(box, 'add', '会議', ...MARKER);
  const notePath = String(first.body.filePath);
  const madeDay = await madeTheDayBefore(box, notePath);
  await box.write(notePath, (await box.readText(notePath)).replace(/^target_date: .*\n/mu, ''));
  const today = formatDate(new Date(at(madeDay, '12:00:00').getTime() + DAY_MS));
  return { taskId: String(first.body.taskId), notePath, madeDay, today };
}

/** Write a line at the top of the note's frontmatter, in place as Obsidian does. */
export async function addFrontmatterLine(box: ExecutionSandbox, notePath: string, line: string): Promise<void> {
  await box.write(notePath, (await box.readText(notePath)).replace(/^---\n/u, `---\n${line}\n`));
}

export const noteAt = (box: ExecutionSandbox, notePath: string): { text: string; birthtimeMs: number } =>
  ({ text: readFileSync(box.path(notePath), 'utf-8'), birthtimeMs: statSync(box.path(notePath)).birthtimeMs });

/** The fs call fails with EPERM on the paths `when` picks, once `before` ran. */
export function failing(
  name: 'link' | 'lstat' | 'readFile' | 'writeFile' | 'rename', when: (path: string) => boolean, before: () => void = () => undefined,
): void {
  const real = fsp[name] as (...args: unknown[]) => Promise<void>;
  jest.spyOn(fsp, name).mockImplementation((async (path: PathLike, ...rest: unknown[]) => {
    if (!when(String(path))) return real(path, ...rest);
    before();
    throw Object.assign(new Error(`EPERM: operation not permitted, ${name}`), { code: 'EPERM' });
  }) as never);
}

/** Another writer gets in once, right after the first such call of tco's on the note came back from the disk. */
export function rightAfter(name: 'link' | 'readFile', notePath: string, write: () => Promise<unknown>): void {
  const real = fsp[name] as (...args: unknown[]) => Promise<unknown>;
  let wrote = false;
  jest.spyOn(fsp, name).mockImplementation((async (path: PathLike, ...rest: unknown[]) => {
    const result = await real(path, ...rest);
    if (!wrote && basename(String(path)) === basename(notePath)) {
      wrote = true;
      await write();
    }
    return result;
  }) as never);
}

/** Another writer gets in each time tco is about to make such a call on a path `when` picks. */
export function rightBefore(name: 'link' | 'writeFile', when: (path: string) => boolean, act: () => void): void {
  const real = fsp[name] as (...args: unknown[]) => Promise<unknown>;
  jest.spyOn(fsp, name).mockImplementation((async (path: PathLike, ...rest: unknown[]) => {
    if (when(String(path))) act();
    return real(path, ...rest);
  }) as never);
}
