import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { chmod } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { exitedPid } from '../processes';
import { itWithPosixPermissions } from '../permissions';
import { ExecutionSandbox, LOG, at, type CommandRun } from './execution-sandbox';
import { cli } from './externalHarness';
import { RUNNING, after, otherTimer, taskOfKind, timers, type PastTask } from './pastDayStart';

jest.setTimeout(30_000);

const LOCK = '.tco-timers.lock';
const RANDOM = 'ab'.repeat(12);
const BREAKER = `${LOCK}.${RANDOM}.break`;
/** A command that takes less did not wait for a lock to be 2 seconds old. */
const NOT_WAITED = 1_900;
/** A pid that runs on this machine whatever tco it was: what a token of another machine, or of a reused pid, looks like. */
const RUNS = `${process.pid} ${RANDOM}`;

/** tco start, stop and reset hold `.tco-timers.lock` in the log folder while they write the timers (LEV-521). */
describe('the lock of the timers', () => {
  const box = new ExecutionSandbox();
  let task: PastTask;

  beforeEach(async () => {
    await box.setUp();
    task = await taskOfKind(box, 'a task with target_date');
  });
  afterEach(() => box.tearDown());

  const leave = (name: string, content: string): void => writeFileSync(box.path(`${LOG}/${name}`), content);
  const hidden = (): string[] => readdirSync(box.path(LOG)).filter(name => name.startsWith('.'));
  const COMMANDS: Record<string, (time: string) => Promise<CommandRun>> = {
    start: time => box.start(task.taskId, at(task.madeDay, time)),
    stop: time => box.stop(task.taskId, at(task.madeDay, time)),
    reset: time => box.reset(task.taskId, at(task.madeDay, time)),
  };
  /** Runs the commands one after another, all of which go through, and gives how long each took. */
  const took = async (...names: string[]): Promise<number[]> => {
    const times: number[] = [];
    for (const [i, name] of names.entries()) {
      const since = performance.now();
      const { body } = await COMMANDS[name](`10:0${i}:00`);
      times.push(performance.now() - since);
      expect(body).toMatchObject({ success: true });
    }
    return times;
  };

  it.each<[left: string, files: Record<string, string>]>([
    ['an empty lock', { [LOCK]: '' }],
    ['a lock written by half', { [LOCK]: `${process.pid} abab` }],
    ['an old lock whose pid runs', { [LOCK]: RUNS }],
    ['an old lock whose pid runs, and the file of a tco killed while it removed it', { [LOCK]: RUNS, [BREAKER]: `${exitedPid()} ${'cd'.repeat(12)}` }],
    ['the lock of a killed tco, and the empty file of one killed while it removed it', { [LOCK]: `${exitedPid()} ${RANDOM}`, [BREAKER]: '' }],
  ])('%s is removed after 2 seconds by the first command, and the next ones do not wait', async (_left, files) => {
    Object.entries(files).forEach(([name, content]) => leave(name, content));

    const [first, ...next] = await took('start', 'reset', 'start', 'stop');

    expect(first).toBeGreaterThan(NOT_WAITED);
    expect(first).toBeLessThan(4_900);
    expect(Math.max(...next)).toBeLessThan(NOT_WAITED);
    expect(timers(box)).toEqual([]);
    expect(hidden()).toEqual([]);
  });

  it.each(['stop', 'reset'])('tco %s removes an old lock too', async name => {
    await took('start');
    leave(LOCK, RUNS);

    const [first] = await took(name);

    expect(first).toBeGreaterThan(NOT_WAITED);
    expect(first).toBeLessThan(4_900);
    expect(timers(box)).toEqual([]);
    expect(hidden()).toEqual([]);
  });

  it('the lock of a killed tco is removed at once', async () => {
    leave(LOCK, `${exitedPid()} ${RANDOM}`);

    expect(Math.max(...await took('start', 'reset', 'start', 'stop'))).toBeLessThan(NOT_WAITED);
    expect(hidden()).toEqual([]);
  });

  it.each<[what: string, put: (path: string) => void]>([
    ['a folder', path => mkdirSync(path)],
    ['a file of another program', path => writeFileSync(path, 'mine')],
    ...process.platform === 'win32' ? [] : [['a link', path => symlinkSync('nowhere', path)] as [string, (path: string) => void]],
  ])('%s in the place of the lock stays, and stops or delays no command', async (_what, put) => {
    put(box.path(`${LOG}/${LOCK}`));

    expect(Math.max(...await took('start', 'reset', 'start', 'stop'))).toBeLessThan(NOT_WAITED);
    expect(timers(box)).toEqual([]);
    expect(hidden()).toEqual([LOCK]);
  });

  itWithPosixPermissions('a log folder tco cannot write to fails as the timers do, and a running task is still answered', async () => {
    await took('start');
    const held = timers(box);
    const another = String((await cli(box, 'add', '別の仕事')).body.taskId);
    await chmod(box.path(LOG), 0o555);
    try {
      expect((await COMMANDS.start('10:05:00')).body).toMatchObject({ success: true, alreadyRunning: true });
      const { body } = await cli(box, 'start', another);
      expect(body).toMatchObject({ success: false });
      expect(body.error).toMatch(/^EACCES: permission denied, open '.*running-task\.json\.tmp-/u);
    } finally {
      await chmod(box.path(LOG), 0o755);
    }
    expect(timers(box)).toEqual(held);
  });

  itWithPosixPermissions('a umask that lets nobody read new files leaves no lock behind', async () => {
    await cli(box, 'start', String((await cli(box, 'add', '別の仕事')).body.taskId));
    const usual = process.umask(0o444);
    try {
      await took('start');
    } finally {
      process.umask(usual);
    }
    expect(hidden()).toEqual([]);

    await took('reset');
    expect(hidden()).toEqual([]);
  });

  it('is held while the timers are written, and not while the note is', async () => {
    writeFileSync(box.path(RUNNING), JSON.stringify([otherTimer(task.today)]));
    const during: Record<string, string[]> = {};
    after('writeFile', RUNNING, () => {
      during.timers = hidden().filter(name => !name.includes('.tmp-'));
    });
    after('writeFile', task.notePath, () => {
      during.note = hidden();
    });

    const { body } = await box.start(task.taskId, at(task.today, '10:00:00'), task.madeDay);

    expect(body).toMatchObject({ success: true });
    expect(during).toEqual({ timers: [LOCK], note: [] });
  });

  it('is neither made nor waited for by --dry-run', async () => {
    const another = String((await cli(box, 'add', '別の仕事')).body.taskId);
    leave(LOCK, RUNS);
    const since = performance.now();

    const { body } = await cli(box, 'start', another, '--dry-run');

    expect(performance.now() - since).toBeLessThan(NOT_WAITED);
    expect(body).toMatchObject({ success: true, dryRun: true });
    expect(readFileSync(box.path(`${LOG}/${LOCK}`), 'utf8')).toBe(RUNS);
    expect(hidden()).toEqual([LOCK]);
  });
});
