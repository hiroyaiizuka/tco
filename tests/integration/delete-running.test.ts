import { deleteCommand } from '../../src/commands/delete';
import { ExecutionSandbox, LOG, at, type CommandRun } from './execution-sandbox';

// LEV-736: tco delete refuses a row that is running. Deleted, the row would be gone from both lists and its timer left.

const DAY = '2026-02-26';
const NEXT = '2026-02-27';
const ONE_OFF = 'tc-task-daily-001';
const ROUTINE = 'tc-task-routine-001';
const PATHS: Record<string, string> = { [ONE_OFF]: 'TaskChute/Task/daily-task.md', [ROUTINE]: 'TaskChute/Task/routine-task.md' };
const STATE = `${LOG}/2026-02-state.json`;
const TIMERS = `${LOG}/running-task.json`;
const baseOf = (taskId: string) => `${PATHS[taskId]}_${DAY}_base`;
const COPY = `${PATHS[ONE_OFF]}_${DAY}_1772064900000_def456`;
const NOW = at(DAY, '12:00:00');

/** What the refusal says to type once the duplicate is stopped: no day of its own, for the task's row may be on another than the duplicate's. */
const COPIES_ALONE = /it again with (\S+) in the place of running and --date <date> \(a day its own row is on the list\), which names the task, not a duplicate\./u;

type Json = Record<string, unknown>;
type Day = { deletedInstances: Json[]; duplicatedInstances: Json[]; [key: string]: unknown };

describe('tco delete of a running row (LEV-736)', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

  const timer = (taskId: string, instanceId?: string, over: Json = {}): Json => ({
    date: DAY, taskTitle: 'timer', taskPath: PATHS[taskId], taskId, instanceId, slotKey: '8:00-12:00',
    startTime: at(DAY, '09:00:00').toISOString(), ...over,
  });
  const writeTimers = (...timers: Json[]) => box.writeJson(TIMERS, timers);
  const timersLeft = async () => (await box.readJson<Json[]>(TIMERS)).map(left => left.instanceId);
  async function editDay(edit: (day: Day) => void): Promise<void> {
    const state = await box.readJson<{ days: Record<string, Day> }>(STATE);
    edit(state.days[DAY]);
    await box.writeJson(STATE, state);
  }
  const rows = async (taskId = ONE_OFF): Promise<string[]> => (await box.list(DAY))
    .filter(row => row.taskId === taskId).map(row => `${row.state as string} ${row.instanceId as string}`);

  /** Each deletion is refused with the same error, and nothing under the vault or HOME is touched. */
  async function refused(taskId: string, date = DAY, permanents = [false, true]): Promise<string> {
    const before = await box.files();
    const errors = new Set<string>();
    for (const permanent of permanents) {
      const run = await box.delete(taskId, date, permanent);
      expect(run).toMatchObject({ exitCode: 1, body: { success: false, code: 'conflict' } });
      errors.add(run.body.error as string);
    }
    expect(await box.files()).toEqual(before);
    expect(errors.size).toBe(1);
    return [...errors][0];
  }

  /** Types the `verb` command the error gives, with the instanceId it names. */
  function follow(error: string, verb: 'stop' | 'reset'): Promise<CommandRun> {
    const [, taskId, date, named] = new RegExp(`"tco ${verb} (\\S+) --date (\\S+?)( --instance <instanceId>)?"`, 'u').exec(error) ?? [];
    const instance = named && /instanceId: (.+)$/u.exec(error)?.[1];
    return verb === 'stop' ? box.stop(taskId, NOW, date, {}, instance) : box.reset(taskId, NOW, { date, instance });
  }

  it.each([
    ['a one-off task tco started', ONE_OFF, `${ONE_OFF}::${DAY}`],
    ['a one-off task Obsidian started', ONE_OFF, baseOf(ONE_OFF)],
    ['a routine tco started', ROUTINE, `${ROUTINE}::${DAY}`],
    ['a routine Obsidian started', ROUTINE, baseOf(ROUTINE)],
  ])('refuses %s, and after the reset or the stop it names deletes and restores it', async (_name, taskId, instanceId) => {
    for (const [verb, state] of [['reset', 'idle'], ['stop', 'done']] as const) {
      await writeTimers(timer(taskId, instanceId, { isRoutine: taskId === ROUTINE }));

      expect((await follow(await refused(taskId), verb)).body.success).toBe(true);

      expect(await timersLeft()).toEqual([]);
      const before = await rows(taskId);
      expect(before).toEqual([expect.stringMatching(`^${state} `)]);
      expect((await box.delete(taskId, DAY)).body.success).toBe(true);
      expect(await rows(taskId)).toEqual([]);
      expect((await box.restore(taskId, NOW)).body.success).toBe(true);
      expect(await rows(taskId)).toEqual(before);
    }
  });

  it('names the stop alone for a timer without an instanceId: a reset without one would take the done run too', async () => {
    await writeTimers(timer(ONE_OFF));

    const error = await refused(ONE_OFF);

    expect(error).not.toContain('tco reset');
    expect((await follow(error, 'stop')).body.success).toBe(true);
    expect((await box.delete(ONE_OFF, DAY)).body.success).toBe(true);
  });

  it('refuses a task that is done and running again, and stopping it keeps the done run', async () => {
    const done = {
      taskTitle: 'daily-task', taskPath: PATHS[ONE_OFF], taskId: ONE_OFF, instanceId: 'done-1',
      startTime: '07:00:00', stopTime: '07:10:00', durationSec: 600,
    };
    await box.writeJson(`${LOG}/2026-02-tasks.json`, { taskExecutions: { [DAY]: [done] }, dailySummary: {} });
    await writeTimers(timer(ONE_OFF, baseOf(ONE_OFF)));

    await follow(await refused(ONE_OFF), 'stop');

    expect(await rows()).toEqual(['done done-1', `done ${baseOf(ONE_OFF)}`]);
    await box.delete(ONE_OFF, DAY);
    expect(await rows()).toEqual([]);
  });

  it('refuses a running row that is deleted already, naming the stop alone; then it deletes and restores', async () => {
    await writeTimers(timer(ONE_OFF, baseOf(ONE_OFF)));
    await editDay(day => {
      for (const instanceId of [`${ONE_OFF}::${DAY}`, baseOf(ONE_OFF)]) {
        day.deletedInstances.push({ path: PATHS[ONE_OFF], deletionType: 'temporary', deletedAt: 5, taskId: ONE_OFF, instanceId });
      }
    });

    const error = await refused(ONE_OFF);

    // tco reset goes by the rows on the list, and this one is not there.
    expect(error).not.toContain('tco reset');
    expect((await follow(error, 'stop')).body.success).toBe(true);
    expect((await box.delete(ONE_OFF, DAY)).body.success).toBe(true);
    expect(await rows()).toEqual([]);
    expect((await box.restore(ONE_OFF, NOW)).body).toMatchObject({ restored: { deletedInstances: 1 } });
    expect(await rows()).toEqual([`done ${baseOf(ONE_OFF)}`]);
  });

  it('deletes the task while only its duplicate runs; --permanent, which takes the duplicate\'s note, is refused', async () => {
    await editDay(day => {
      day.duplicatedInstances.push({ instanceId: COPY, originalPath: PATHS[ONE_OFF], originalTaskId: ONE_OFF, slotKey: '8:00-12:00', createdMillis: 5 });
    });
    await writeTimers(timer(ONE_OFF, COPY));

    const error = await refused(ONE_OFF, DAY, [true]);
    expect((await box.delete(ONE_OFF, DAY)).body.success).toBe(true);

    expect(await rows()).toEqual([`running ${COPY}`]);
    expect((await follow(error, 'stop')).body.success).toBe(true);
    expect(await timersLeft()).toEqual([]);
    expect((await box.delete(ONE_OFF, DAY, true)).body.success).toBe(true);
  });

  it('deletes the task from a day while it runs on another; --permanent is refused with the day of the timer', async () => {
    await writeTimers(timer(ONE_OFF, `${ONE_OFF}::${DAY}`));

    const error = await refused(ONE_OFF, NEXT, [true]);
    expect((await box.delete(ONE_OFF, NEXT)).body.success).toBe(true);

    expect(await timersLeft()).toHaveLength(1);
    await follow(error, 'stop');
    expect((await box.delete(ONE_OFF, NEXT, true)).body.success).toBe(true);
    expect(box.exists(PATHS[ONE_OFF])).toBe(false);
  });

  it('refuses the note of a timer that names another taskId, and gives the stop by that one', async () => {
    for (const instanceId of ['old-1', undefined]) {
      await writeTimers(timer(ONE_OFF, instanceId, { taskId: 'tc-task-before-1' }));

      const error = await refused(ONE_OFF);

      expect(error).toContain('"tco stop tc-task-before-1 ');
      expect(error).not.toContain('tco reset');
      expect((await follow(error, 'stop')).body.success).toBe(true);
      expect(await timersLeft()).toEqual([]);
      expect((await box.delete(ONE_OFF, DAY)).body.success).toBe(true);
      expect(await rows()).toEqual([]);
      await box.restore(ONE_OFF, NOW);
    }
  });

  it('sends to Obsidian for a timer whose taskId tco does not take', async () => {
    await writeTimers(timer(ONE_OFF, 'old-1', { taskId: 'not an id' }));

    const error = await refused(ONE_OFF);

    expect(error).toContain('in Obsidian');
    expect(error).not.toContain('"tco ');
  });

  it('names the stop alone for a timer whose run is logged already: a reset would take that run off the log', async () => {
    const saved = {
      taskTitle: 'daily-task', taskPath: PATHS[ONE_OFF], taskId: ONE_OFF, instanceId: baseOf(ONE_OFF),
      startTime: '09:00:00', stopTime: '09:10:00', durationSec: 600, executionComment: 'kept',
    };
    await box.writeJson(`${LOG}/2026-02-tasks.json`, { taskExecutions: { [DAY]: [saved] }, dailySummary: {} });
    await writeTimers(timer(ONE_OFF, baseOf(ONE_OFF)));

    const error = await refused(ONE_OFF);

    expect(error).not.toContain('tco reset');
    expect((await follow(error, 'stop')).body.success).toBe(true);
    expect(await timersLeft()).toEqual([]);
    expect((await box.delete(ONE_OFF, DAY)).body.success).toBe(true);
  });

  describe('while a run of another task has the instanceId of the timer (LEV-745)', () => {
    const OTHER = 'tc-task-before-1';
    const saved = (taskId: string): Json => ({
      taskTitle: 'daily-task', taskPath: PATHS[ONE_OFF], taskId, instanceId: baseOf(ONE_OFF),
      startTime: '07:00:00', stopTime: '07:10:00', durationSec: 600, executionComment: 'kept',
    });
    const own = timer(ONE_OFF, baseOf(ONE_OFF));
    const others = timer(ONE_OFF, baseOf(ONE_OFF), { taskId: OTHER });

    it.each([
      ['the task\'s timer, a done run of another', [saved(OTHER)], [own]],
      ['another\'s timer, a done run of the task', [saved(ONE_OFF)], [others]],
      ['two timers, the task\'s first', [], [own, others]],
      ['two timers, the task\'s last', [], [others, own]],
      ['the timer of a taskId tco does not take, a done run of the task', [saved(ONE_OFF)], [{ ...others, taskId: 'not an id' }]],
    ])('names no command, for a stop would write over one of the two: %s', async (_name, runs, timers) => {
      await box.writeJson(`${LOG}/2026-02-tasks.json`, { taskExecutions: { [DAY]: runs }, dailySummary: {} });
      await writeTimers(...timers);

      const error = await refused(ONE_OFF);

      expect(error).toContain(`another task than the timer's (${String(timers[0].taskId)}) on ${DAY} has the same instanceId`);
      expect(error).toContain(`"tco log ${DAY}", "tco list ${DAY} --json" and "tco today"`);
      expect(error).toContain('in Obsidian');
      expect(error).not.toMatch(/"tco (stop|reset) /u);
      const moved = await box.move(ONE_OFF, DAY, NEXT, NOW);
      expect(moved.body).toMatchObject({ success: false, code: 'conflict', error: expect.stringContaining('has the same instanceId') });
    });

    it('names the stop for another\'s timer whose own run is logged already', async () => {
      await box.writeJson(`${LOG}/2026-02-tasks.json`, { taskExecutions: { [DAY]: [saved(OTHER)] }, dailySummary: {} });
      await writeTimers(others);

      expect((await follow(await refused(ONE_OFF), 'stop')).body).toMatchObject({ success: true, taskId: OTHER });

      expect(await timersLeft()).toEqual([]);
    });
  });

  describe('tco delete running, past midnight', () => {
    const deleteRunning = async (date?: string, permanent = false) => {
      await deleteCommand(await box.services(), 'running', { json: true, permanent, date }, at(NEXT, '00:10:00'));
      return JSON.parse(jest.mocked(console.log).mock.calls.at(-1)?.[0] as string) as Json;
    };

    const addCopy = (taskId = ONE_OFF, instanceId = COPY) => editDay(day => {
      day.duplicatedInstances.push({ instanceId, originalPath: PATHS[taskId], originalTaskId: taskId, slotKey: '8:00-12:00', createdMillis: 5 });
    });

    it.each([
      ['alone', []],
      ['beside a duplicate of the day', [timer(ONE_OFF, COPY, { date: NEXT })]],
    ])('refuses the timer of the day before, %s, with the day of the timer', async (_name, others) => {
      if (others.length > 0) await addCopy();
      await writeTimers(...others, timer(ONE_OFF, baseOf(ONE_OFF)));
      const before = await box.files();

      const body = await deleteRunning();

      expect(body).toMatchObject({ success: false, code: 'conflict' });
      expect(body.error).toContain(`"tco stop ${ONE_OFF} --date ${DAY} --instance <instanceId>"`);
      expect(await box.files()).toEqual(before);
      await follow(body.error as string, 'stop');
      expect(await timersLeft()).toEqual(others.map(left => left.instanceId));
    });

    describe.each([['a one-off task', ONE_OFF], ['a routine', ROUTINE]])('while only duplicates of %s run (LEV-708)', (_name, taskId) => {
      const copies = ['1772064900000_def456', '1772064900001_abc123'].map(end => `${PATHS[taskId]}_${DAY}_${end}`);

      it.each([
        ['', undefined, false],
        ['--date', DAY, false],
        ['--permanent', undefined, true],
      ])('refuses running %s with nothing written, and deletes the task as the error says', async (_option, date, permanent) => {
        for (const instanceId of copies) await addCopy(taskId, instanceId);
        for (const ids of [copies, [...copies].reverse()]) {
          await writeTimers(...ids.map(id => timer(taskId, id)));
          const before = await box.files();

          expect(await deleteRunning(date, permanent)).toMatchObject({ success: false, code: 'conflict' });

          expect(await box.files()).toEqual(before);
        }

        let error = '';
        while ((await timersLeft()).length > 0) {
          error = (await deleteRunning(date, permanent)).error as string;
          expect(error).toContain(`Task ${taskId} is running on ${DAY}`);
          expect((await follow(error, 'stop')).body.success).toBe(true);
        }
        const [, again] = COPIES_ALONE.exec(error) ?? [];
        expect((await box.delete(again, DAY, permanent)).body).toMatchObject({ success: true, taskId });
        expect((await rows(taskId)).sort()).toEqual(permanent ? [] : copies.map(id => `done ${id}`).sort());
      });

      it('names no day, for the task\'s own row may be on another', async () => {
        await addCopy(taskId, copies[0]);
        if (taskId === ONE_OFF) await box.write(PATHS[taskId], (await box.readText(PATHS[taskId])).replace(DAY, NEXT));
        await writeTimers(timer(taskId, copies[0]));

        const error = (await deleteRunning()).error as string;
        expect((await follow(error, 'stop')).body.success).toBe(true);
        const [, again] = COPIES_ALONE.exec(error) ?? [];

        const ownRows = async () => (await box.list(NEXT)).filter(row => row.taskId === taskId);
        expect(await ownRows()).toHaveLength(1);
        expect((await box.delete(again, NEXT)).body).toMatchObject({ success: true, taskId });
        expect(await ownRows()).toEqual([]);
      });

      it('gives the day of the timer when the task\'s own row runs too, whichever is first in the file', async () => {
        await addCopy(taskId, copies[0]);
        const both = [timer(taskId, copies[0]), timer(taskId, baseOf(taskId))];
        for (const timers of [both, [...both].reverse()]) {
          await writeTimers(...timers);
          for (const permanent of [false, true]) {
            expect((await deleteRunning(undefined, permanent)).error).toContain(`delete it again with ${taskId} in the place of running and --date ${DAY}, which names the task, not a duplicate.`);
          }
        }
      });

      it('deletes the task\'s own row for its taskId, and leaves the duplicate\'s timer', async () => {
        await addCopy(taskId, copies[0]);
        await writeTimers(timer(taskId, copies[0]));

        expect((await box.delete(taskId, DAY)).body).toMatchObject({ success: true, taskId });

        expect(await rows(taskId)).toEqual([`running ${copies[0]}`]);
        expect(await timersLeft()).toEqual([copies[0]]);
      });
    });

    it('goes by the timers of a day given with --date, and by the day alone for a taskId', async () => {
      await addCopy();
      await writeTimers(timer(ONE_OFF, COPY, { date: NEXT }), timer(ONE_OFF, baseOf(ONE_OFF)));

      expect(await deleteRunning(NEXT)).toMatchObject({ success: false, code: 'conflict', error: expect.stringContaining(`instanceId: ${COPY}`) });
      expect((await box.delete(ONE_OFF, NEXT)).body.success).toBe(true);
    });
  });

  it.each([['cut short', '[{"date":'], ['empty', '']])('writes nothing while the timers\' file is %s', async (_name, content) => {
    await box.write(TIMERS, content);
    const before = await box.files();

    for (const permanent of [false, true]) {
      expect(await box.delete(ONE_OFF, DAY, permanent)).toMatchObject({ exitCode: 1, body: { success: false, code: 'io_error' } });
    }

    expect(box.exists(PATHS[ONE_OFF])).toBe(true);
    expect(await box.files()).toEqual(before);
  });
});
