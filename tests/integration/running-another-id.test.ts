import { resolveTaskSelector } from '../../src/services/taskSelector';
import { CHANGES_RUNNING, HUMAN } from '../runningCommands';
import { ExecutionSandbox, LOG, at, type CommandRun } from './execution-sandbox';
import { cli } from './externalHarness';

// LEV-577: the note where the timer points has another taskId than the timer. Another task's note took the place of the
// renamed one, or the timed note itself was given a new taskId: tco cannot tell which, so it changes neither.

const DAY = '2026-02-26';
const NEXT = '2026-02-27';
const NOW = at(NEXT, '09:30:00');
const TIMED = 'tc-task-timed-1';
const PRESENT = 'tc-task-present-1';
const PLACE = 'TaskChute/Task/作業.md';
const RENAMED = ['TaskChute/Task/前の作業 1.md', 'TaskChute/Task/前の作業 2.md'];
const TIMERS = `${LOG}/running-task.json`;
const OTHER = { taskId: 'tc-task-daily-001', taskPath: 'TaskChute/Task/daily-task.md', instanceId: 'other-1' };
const POINTS = `The running timer points at ${PLACE}, but the note there now has another taskId than the timer's, ` +
  'so it may be another task\'s note, and tco did nothing. ';
const EDIT = ['edit', 'running', '--body', '書き換えた本文'];

type Json = Record<string, unknown>;

describe('running, where the note of the timer has another taskId (LEV-577)', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    // Only the clock: file locks and the like still run on real timers.
    jest.useFakeTimers({
      now: NOW,
      doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
    });
    await box.setUp();
    // Were a command not refused, it must not reach the Obsidian of this machine.
    process.env.TCO_DISABLE_LIVE_URI = '1';
  });
  afterEach(async () => {
    delete process.env.TCO_DISABLE_LIVE_URI;
    delete process.env.TCO_READONLY;
    jest.useRealTimers();
    await box.tearDown();
  });

  const note = (path: string, id: string, ...frontmatter: string[]): Promise<void> =>
    box.write(path, ['---', ...id ? [`taskId: ${id}`] : [], 'tags: [task]', `target_date: '${DAY}'`, ...frontmatter, '---', '', path, ''].join('\n'));
  const timer = (over: Json = {}): Json => ({
    date: DAY, taskTitle: '作業', taskPath: PLACE, taskId: TIMED, startTime: at(DAY, '09:00:00').toISOString(), instanceId: `${PLACE}_${DAY}_base`, ...over,
  });
  const writeTimers = (...timers: Json[]): Promise<void> => box.writeJson(TIMERS, timers);

  /** The note with another taskId at the place of the timer, and as many with the timer's own elsewhere. */
  async function apart(others = 1, frontmatter = HUMAN): Promise<void> {
    await note(PLACE, PRESENT, 'title: 今ここにある題名', ...frontmatter);
    for (const path of RENAMED.slice(0, others)) await note(path, TIMED, ...frontmatter);
    await writeTimers(timer());
  }

  /** The command is refused in the same words for real, as a rehearsal and with writes off, and touches no file. */
  async function refused(args: string[]): Promise<string> {
    const before = await box.files();
    const errors = new Set<string>();
    for (const mode of ['live', '--dry-run', 'TCO_READONLY']) {
      if (mode === 'TCO_READONLY') process.env.TCO_READONLY = '1';
      const run = await cli(box, ...args, ...mode === '--dry-run' ? [mode] : []);
      delete process.env.TCO_READONLY;
      expect(run).toEqual({ exitCode: 1, body: { success: false, code: 'conflict', error: expect.any(String) as string } });
      expect(await box.files()).toEqual(before);
      errors.add(run.body.error as string);
    }
    const [error] = errors;
    expect(errors.size).toBe(1);
    expect(error.startsWith(POINTS)).toBe(true);
    for (const there of [PRESENT, '今ここにある題名']) expect(error).not.toContain(there);
    return error;
  }

  /** Types the stop the error gives, as it is written there. */
  function follow(error: string): Promise<CommandRun> {
    const [, taskId, date, named] = /"tco stop (\S+) --date (\S+?)( --instance <instanceId>)?"/u.exec(error) ?? [];
    return box.stop(taskId, NOW, date, {}, named && /instanceId: (.+)$/u.exec(error)?.[1]);
  }

  it.each(CHANGES_RUNNING)('refuses %s and changes no file', async (...[, frontmatter, args, instead]) => {
    await apart(1, frontmatter);

    const error = await refused(args);

    expect(error).toBe(POINTS + (instead?.trim() ?? `First run "tco stop ${TIMED} --date ${DAY} --instance <instanceId>" to keep the run in the log, ` +
    `then give the command the taskId of the note you mean in the place of running, with --date ${DAY} for tco delete or --from ${DAY} for tco move, ` +
    `which take the row of today without it. instanceId: ${PLACE}_${DAY}_base`));
  });

  it.each([0, 1, 2])('is refused with %i notes that have the taskId of the timer', async others => {
    await apart(others);

    await refused(EDIT);
  });

  describe.each([['today', NEXT], ['the day before', DAY]])('for a timer of %s', (_when, date) => {
    it.each([
      ['the ID of Obsidian', `${PLACE}_${date}_base`],
      ['the ID of tco', `${TIMED}::${date}`],
      ['no ID', undefined],
    ])('the stop it names logs the run once, and the note there can be edited: %s', async (_id, instanceId) => {
      for (const others of [0, 1, 2]) {
        const month = `${LOG}/2026-02-tasks.json`;
        const done = { taskTitle: 'daily-task', ...OTHER, instanceId: 'done-1', startTime: '07:00:00', stopTime: '07:10:00', durationSec: 600 };
        await box.writeJson(month, { taskExecutions: { [date]: [done] }, dailySummary: {} });
        await apart(others);
        await writeTimers(timer({ date, instanceId, startTime: at(date, `0${others + 1}:00:00`).toISOString() }));
        const runs = async (): Promise<unknown[]> => (await box.log(date, NOW)).body.executions as unknown[];

        const error = await refused(EDIT);
        expect((await follow(error)).body).toMatchObject({ success: true, taskId: TIMED });

        expect(await box.readJson(TIMERS)).toEqual([]);
        const logged = await runs();
        expect(logged).toHaveLength(2);
        expect(logged).toEqual(expect.arrayContaining([
          expect.objectContaining({ instanceId: 'done-1', startTime: '07:00:00' }),
          expect.objectContaining({ taskId: TIMED, startTime: `0${others + 1}:00:00` }),
        ]));
        const stopped = await box.files();
        expect((await follow(error)).exitCode).toBe(1);
        expect(await box.files()).toEqual(stopped);
        expect((await cli(box, 'edit', PRESENT, ...EDIT.slice(2))).body).toMatchObject({ success: true, filePath: PLACE });
      }
    });

    describe.each([['there', PRESENT], ['of the timer', TIMED]])('and a routine, the note %s', (_which, taskId) => {
      it.each([
        ['delete', [], { date }],
        ['move', ['--date', '2026-03-05'], { movedDate: { from: date, to: '2026-03-05' } }],
        ['move', ['--slot', '16:00-0:00'], { movedSlot: { date, slot: '16:00-0:00' } }],
      ])('the stop and the day it names make %s %j take the row of that day', async (command, args, done) => {
        await apart(1, ['isRoutine: true', 'routine_type: daily', 'routine_start: \'2026-01-01\'']);
        await writeTimers(timer({ date, instanceId: `${PLACE}_${date}_base`, startTime: at(date, '08:15:00').toISOString() }));
        const waiting = async (): Promise<unknown[]> =>
          (await box.list(date)).filter(row => row.taskId === taskId && row.state === 'idle' && row.slotKey === 'none');

        const error = await refused([command, 'running', ...args]);
        expect((await follow(error)).body).toMatchObject({ success: true });
        expect(await waiting()).toHaveLength(1);
        const day = new RegExp(`(--\\w+) (\\S+) for tco ${command}`, 'u').exec(error)?.slice(1) ?? [];

        expect((await cli(box, command, taskId, ...args, ...day)).body).toMatchObject({ success: true, ...done });
        expect(await waiting()).toEqual([]);
      });
    });
  });

  it.each([['today', NEXT], ['the day before', DAY]])('names no stop that would write over a done run of the other task, but where the times of both are: %s', async (_when, date) => {
    await apart();
    const instanceId = `${PLACE}_${date}_base`;
    const startTime = at(date, '08:15:00').toISOString();
    await writeTimers(timer({ date, instanceId, startTime }));
    const run = { taskTitle: '作業', taskPath: PLACE, taskId: PRESENT, instanceId, startTime: '07:00:00', stopTime: '07:10:00', durationSec: 600, executionComment: 'メモ' };
    await box.writeJson(`${LOG}/2026-02-tasks.json`, { taskExecutions: { [date]: [run] }, dailySummary: {} });

    const error = await refused(EDIT);

    expect(error).toContain(`from "tco log ${date}", "tco list ${date} --json" and "tco today", then put them right in Obsidian.`);
    expect(error).not.toContain('"tco stop');
    const done = { taskId: PRESENT, startTime: '07:00:00', stopTime: '07:10:00', executionComment: 'メモ' };
    expect((await box.log(date, NOW)).body.executions).toEqual([expect.objectContaining(done)]);
    expect(await box.list(date)).toEqual(expect.arrayContaining([expect.objectContaining({ state: 'running', instanceId, startTime: '08:15:00' })]));
    expect((await box.today(NOW)).body.runningTasks).toEqual([expect.objectContaining({ instanceId, startTime })]);
  });

  it.each([false, true])('is refused beside the timer of another task, whichever is first: turned round %s', async turned => {
    await apart();
    const timers = [timer(), timer(OTHER)];
    await writeTimers(...turned ? timers.reverse() : timers);

    await refused(EDIT);
  });

  it('goes by the timers left once a day or an instance is given', async () => {
    await apart();
    await writeTimers(timer(), timer({ ...OTHER, date: NEXT }));

    await expect(resolveTaskSelector(await box.services(), 'running', { changesTask: true, instanceId: OTHER.instanceId })).resolves
      .toMatchObject({ taskId: OTHER.taskId, chosen: { filePath: OTHER.taskPath } });
    expect((await cli(box, 'move', 'running', '--from', NEXT, '--slot', 'none')).body).toMatchObject({ success: true, taskId: OTHER.taskId });
  });

  describe('goes on as before', () => {
    const edited = async (path: string): Promise<void> => {
      expect((await cli(box, ...EDIT)).body).toMatchObject({ success: true, filePath: path });
      expect(await box.readText(path)).toContain('書き換えた本文');
    };

    it('for the note of the timer, where it was and renamed', async () => {
      await note(PLACE, TIMED);
      await writeTimers(timer());
      await edited(PLACE);

      await box.remove(PLACE);
      await note(RENAMED[0], TIMED);
      await edited(RENAMED[0]);
    });

    it.each([['no taskId', undefined], ['one that is not valid', 'not an id']])('for a timer with %s', async (_what, taskId) => {
      await note(PLACE, PRESENT);
      await writeTimers(timer({ taskId }));

      await edited(PLACE);
    });

    it.each([['no ID', []], ['the old taskchuteId alone', [`taskchuteId: ${PRESENT}`]]])('for a note with %s', async (_what, frontmatter) => {
      await note(PLACE, '', ...frontmatter);
      await writeTimers(timer());
      expect(await cli(box, ...EDIT)).toMatchObject({ exitCode: 1, body: { code: 'not_found' } });

      await note(RENAMED[0], TIMED);
      expect(await cli(box, ...EDIT)).toMatchObject({ exitCode: 1, body: {
        code: 'conflict', error: expect.stringContaining(`but tco would take ${RENAMED[0]} by its taskId`) as string,
      } });

      await writeTimers(timer({ taskId: undefined }));
      expect(await cli(box, ...EDIT)).toMatchObject({ exitCode: 1, body: {
        code: 'conflict', error: expect.stringContaining('has no valid taskId; operate on it in Obsidian.') as string,
      } });
    });
  });
});
