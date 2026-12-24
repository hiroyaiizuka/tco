import { readFileSync, statSync, unlinkSync, writeFileSync, type PathLike, type StatOptions, type Stats } from 'node:fs';
import fsp from 'node:fs/promises';
import { basename } from 'node:path';
import { formatDate } from '../../src/utils/date';
import { LOG, at, type ExecutionSandbox } from './execution-sandbox';
import { cli } from './externalHarness';

export const RUNNING = `${LOG}/running-task.json`;

export const MARKER = ['--source', 'gcal', '--source-id', 'g-start'];

const DAY_MS = 24 * 60 * 60 * 1000;
export const dayBefore = (date: string): string => formatDate(new Date(at(date, '12:00:00').getTime() - DAY_MS));

/** A marked task on the day its note was made, which is the day before `today`. */
export interface PastTask {
  taskId: string;
  notePath: string;
  madeDay: string;
  today: string;
}

/**
 * The day the note was made is the day before the one its file was really made on: Obsidian and tco read it from
 * the file's birth time, which no test can set on every OS, so stat gives it for the note's own file (its inode).
 * A new file at the note's path (a rewrite through rename) has its own: the one tco carried over on macOS, else now.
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
export async function clearedTask(box: ExecutionSandbox): Promise<PastTask> {
  const first = await cli(box, 'add', '会議', ...MARKER);
  const notePath = String(first.body.filePath);
  const madeDay = await madeTheDayBefore(box, notePath);
  await box.write(notePath, (await box.readText(notePath)).replace(/^target_date: .*\n/mu, ''));
  const today = formatDate(new Date(at(madeDay, '12:00:00').getTime() + DAY_MS));
  return { taskId: String(first.body.taskId), notePath, madeDay, today };
}

/** The note's text with a line added at the top of its frontmatter. */
export const withLine = (text: string, line: string): string => text.replace(/^---\n/u, `---\n${line}\n`);

/** Write a line at the top of the note's frontmatter, in place as Obsidian does. */
export async function addFrontmatterLine(box: ExecutionSandbox, notePath: string, line: string): Promise<void> {
  await box.write(notePath, withLine(await box.readText(notePath), line));
}

/** The three kinds of task tco starts from a past day: what puts each on that day's list. */
export const KINDS = ['a task without target_date', 'a task with target_date', 'a routine'] as const;
export type Kind = (typeof KINDS)[number];

/** A marked task of that kind on the day before `today`, and the same marker's task (a routine's is itself) on `today`. */
export async function taskOfKind(box: ExecutionSandbox, kind: Kind): Promise<PastTask> {
  const task = await clearedTask(box);
  if (kind === 'a task with target_date') await addFrontmatterLine(box, task.notePath, `target_date: '${task.madeDay}'`);
  if (kind === 'a routine') {
    await addFrontmatterLine(box, task.notePath, `isRoutine: true\nroutine_type: daily\nroutine_start: '${dayBefore(task.madeDay)}'`);
  }
  await cli(box, 'add', '会議', ...MARKER, '--date', task.today);
  return task;
}

/** What both days show: every row of the lists, and what a re-import of the marker answers and plans. */
export async function bothDays(box: ExecutionSandbox, { madeDay, today }: PastTask): Promise<unknown[]> {
  const days: unknown[] = [];
  for (const day of [madeDay, today]) {
    days.push(await box.listBody(day), (await cli(box, 'add', '会議', ...MARKER, '--date', day, '--dry-run')).body);
  }
  return days;
}

/**
 * The file itself, not only its text: while these stay the same, nothing wrote or replaced it, nor gave it another
 * name (a hard link moves the change time; left out on Windows, where other programs move it too).
 */
export function fileAt(box: ExecutionSandbox, notePath: string): Record<string, string> {
  const info = statSync(box.path(notePath), { bigint: true });
  return {
    text: readFileSync(box.path(notePath), 'utf-8'),
    ino: String(info.ino),
    birthtimeNs: String(info.birthtimeNs),
    mtimeNs: String(info.mtimeNs),
    ...(process.platform === 'win32' ? {} : { ctimeNs: String(info.ctimeNs) }),
  };
}

/** A timer of another task, with a field tco does not know. */
export const otherTimer = (date: string, instanceId = 'other'): Record<string, unknown> => ({
  date, taskTitle: 'other', taskPath: 'TaskChute/Task/other.md', startTime: at(date, '08:00:00').toISOString(), instanceId, futureField: 1,
});

export const timers = (box: ExecutionSandbox): Array<Record<string, unknown>> =>
  JSON.parse(readFileSync(box.path(RUNNING), 'utf-8')) as Array<Record<string, unknown>>;

type Step = 'readFile' | 'stat' | 'writeFile' | 'rename' | 'link';

/** The file a call of tco's is about: what a rename replaces, the one a temp file is written for, else the path's own. */
const aboutFile = (name: Step, args: unknown[]): string =>
  basename(String(name === 'rename' ? args[1] : args[0])).replace(/^\.(.+)\.tmp-.*$/u, '$1');

/** Run `instead` in the place of tco's `nth` call `name` about that file from now on (of every one, without `nth`). */
function change(name: Step, path: string, instead: (real: () => Promise<unknown>) => Promise<unknown>, nth?: number): { ran: boolean } {
  const spy = jest.spyOn(fsp, name) as unknown as jest.SpyInstance<Promise<unknown>, unknown[]>;
  const real = spy.getMockImplementation()!;
  const state = { ran: false };
  let calls = 0;
  spy.mockImplementation(async (...args: unknown[]) => {
    if (aboutFile(name, args) !== basename(path)) return real(...args);
    calls += 1;
    if (nth !== undefined && calls !== nth) return real(...args);
    state.ran = true;
    return instead(() => real(...args));
  });
  return state;
}

/** Another writer gets in right after that call of tco's came back from the disk. */
export const after = (name: Step, path: string, act: () => unknown, nth = 1): { ran: boolean } =>
  change(name, path, async real => {
    const result = await real();
    await act();
    return result;
  }, nth);

/** Another writer gets in right before that call of tco's. */
export const before = (name: Step, path: string, act: () => unknown, nth = 1): { ran: boolean } =>
  change(name, path, async real => {
    await act();
    return real();
  }, nth);

/** A sync takes running-task.json away, and puts it back as it was a moment later. */
export const goneForAMoment = (box: ExecutionSandbox) => (): void => {
  const text = readFileSync(box.path(RUNNING), 'utf-8');
  unlinkSync(box.path(RUNNING));
  setTimeout(() => writeFileSync(box.path(RUNNING), text, 'utf-8'), 100);
};

/** That call of tco's fails, with the disk as it was. */
export const failing = (name: Step, path: string, nth?: number): { ran: boolean } =>
  change(name, path, async () => {
    throw Object.assign(new Error(`EIO: i/o error, ${name}`), { code: 'EIO' });
  }, nth);

/** Node gives the change time where it can read no birth time: any change to the file, a second name too, moves its day. */
export function birthTimeIsChangeTime(box: ExecutionSandbox, notePath: string): void {
  const { ctimeMs } = statSync(box.path(notePath));
  const spy = jest.spyOn(fsp, 'stat') as unknown as jest.SpyInstance<Promise<Stats>, unknown[]>;
  const real = spy.getMockImplementation()!;
  spy.mockImplementation(async (...args: unknown[]) => {
    const info = await real(...args);
    if (basename(String(args[0])) === basename(notePath) && info.ctimeMs !== ctimeMs) info.birthtimeMs = info.ctimeMs;
    return info;
  });
}
