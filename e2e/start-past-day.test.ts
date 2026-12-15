import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Sandbox, TCO_TZ, type RunResult } from './tco';

const dayOf = (millis: number): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: TCO_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(millis));

/**
 * Loaded into every tco run of this file before dist/tco.js: the note's own file was made yesterday (no test can set a
 * birth time on every OS), and with KILLED=1 the process is gone right after it saved running-task.json, as by kill -9.
 */
const PRELOAD = `
const fsp = require('node:fs/promises');
const { stat, rename, link } = fsp;
fsp.stat = async (path, options) => {
  const info = await stat(path, options);
  const own = String((await stat(path, { bigint: true })).ino) === process.env.NOTE_INO;
  if (own && !(options && options.bigint)) info.birthtimeMs = Number(process.env.NOTE_MADE);
  return info;
};
const killedAfterSaving = async to => {
  if (process.env.KILLED !== '1' || !String(to).endsWith('running-task.json')) return;
  process.kill(process.pid, 'SIGKILL');
  await new Promise(() => {});
};
fsp.rename = async (from, to) => {
  await rename(from, to);
  await killedAfterSaving(to);
};
fsp.link = async (from, to) => {
  await link(from, to);
  await killedAfterSaving(to);
};
`;

const KINDS: Array<[kind: string, frontmatter: (yesterday: string) => string]> = [
  ['a task without target_date', () => ''],
  ['a task with target_date', yesterday => `target_date: '${yesterday}'\n`],
  ['a routine', () => 'isRoutine: true\nroutine_type: daily\nroutine_start: \'2026-01-01\'\n'],
];

/** A tco killed between its two writes leaves the timer, and the note on its day; docs/commands.md says what to run then. */
describe.each(KINDS)('tco start from a past day, killed after the timer was saved: %s (CLI E2E, LEV-516)', (_kind, frontmatter) => {
  let sandbox: Sandbox;
  let taskId: string;
  let note: string;
  let before: string;
  let today: string;
  let yesterday: string;
  let env: Record<string, string>;

  const tco = (...args: string[]): RunResult => sandbox.runWithEnv(env, ...args, '--json');
  const body = (...args: string[]): Record<string, unknown> => JSON.parse(tco(...args).stdout) as Record<string, unknown>;
  const states = (date: string): string[] =>
    (body('list', date).tasks as Array<{ taskId: string; state: string }>).filter(row => row.taskId === taskId).map(row => row.state);
  const timers = (): unknown[] => JSON.parse(readFileSync(sandbox.path('TaskChute', 'Log', 'running-task.json'), 'utf8')) as unknown[];
  const start = (): Record<string, unknown> => body('start', taskId, '--date', yesterday);

  beforeEach(() => {
    sandbox = new Sandbox();
    const added = sandbox.json<{ taskId: string; filePath: string }>('add', '下書き').body;
    taskId = added.taskId;
    note = sandbox.path(...added.filePath.split('/'));
    const now = Date.now();
    today = dayOf(now);
    yesterday = dayOf(now - 24 * 60 * 60 * 1000);
    before = readFileSync(note, 'utf8').replace(/^target_date: .*\n/mu, frontmatter(yesterday));
    writeFileSync(note, before);
    writeFileSync(join(sandbox.root, 'preload.cjs'), PRELOAD);
    env = {
      NODE_OPTIONS: `--require ${join(sandbox.root, 'preload.cjs').replaceAll('\\', '/')}`,
      NOTE_INO: String(statSync(note, { bigint: true }).ino),
      NOTE_MADE: String(now - 24 * 60 * 60 * 1000),
    };

    const killed = sandbox.runWithEnv({ ...env, KILLED: '1' }, 'start', taskId, '--date', yesterday, '--json');
    expect([killed.status === 0, killed.stdout]).toEqual([false, '']);
  });
  afterEach(() => sandbox.dispose());

  it('leaves the timer on today and the note on its day, and a second start counts nothing twice', () => {
    expect(timers()).toEqual([expect.objectContaining({ taskId, date: today, instanceId: `${taskId}::${today}` })]);
    expect(readFileSync(note, 'utf8')).toBe(before);
    expect(states(today)).toEqual(['running']);
    expect(states(yesterday)).toEqual(['idle']);

    expect(start()).toMatchObject({ success: true, alreadyRunning: true, date: today, instanceId: `${taskId}::${today}` });
    expect(timers()).toHaveLength(1);
    expect(readFileSync(note, 'utf8')).toBe(before);
  });

  it('goes on measuring with tco move: the task is today\'s, with the one timer, and stops as usual', () => {
    expect(body('move', taskId, '--from', yesterday, '--date', today)).toMatchObject({ success: true });

    expect(readFileSync(note, 'utf8')).toContain(`target_date: '${today}'\n`);
    expect(states(yesterday)).toEqual([]);
    expect(states(today)).toEqual(['running']);
    expect(timers()).toHaveLength(1);
    expect(body('stop', taskId)).toMatchObject({ success: true, date: today });
    expect(states(today)).toEqual(['done']);
    expect(timers()).toEqual([]);
  });

  it('starts over with tco reset and the same tco start', () => {
    expect(body('reset', taskId)).toMatchObject({ success: true });

    expect(timers()).toEqual([]);
    expect(readFileSync(note, 'utf8')).toBe(before);
    expect(states(yesterday)).toEqual(['idle']);
    expect(start()).toMatchObject({ success: true, alreadyRunning: false, date: today });
    expect(readFileSync(note, 'utf8')).toContain(`target_date: '${today}'\n`);
    expect(states(yesterday)).toEqual([]);
    expect(states(today)).toEqual(['running']);
    expect(timers()).toHaveLength(1);
  });

  it('takes the task off its day with tco move after a tco stop too', () => {
    expect(body('stop', taskId)).toMatchObject({ success: true, date: today });
    expect(states(yesterday)).toEqual(['idle']);

    expect(body('move', taskId, '--from', yesterday, '--date', today)).toMatchObject({ success: true });

    expect(states(yesterday)).toEqual([]);
    expect(states(today)).toEqual(['done']);
  });

  it('leaves no hidden file beside the note', () => {
    expect(readdirSync(sandbox.path('TaskChute', 'Task')).filter(name => name.startsWith('.'))).toEqual([]);
  });
});
