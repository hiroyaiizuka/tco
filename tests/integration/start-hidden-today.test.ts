import { ExecutionSandbox, LOG, at, type CommandRun } from './execution-sandbox';
import { after, failing, timers } from './pastDayStart';
import { pluginBoard } from './plugin-board';

// LEV-752: a task that was taken off today and starts from the day before is on today's list again, as after tco move.

const BEFORE = '2026-02-26';
const DAY = '2026-02-27';
const NEXT = '2026-02-28';
const STATE = `${LOG}/2026-02-state.json`;
const ID = 'tc-task-752';
const PATH = 'TaskChute/Task/task-752.md';
const RUNNING = `${LOG}/running-task.json`;
const HIDDEN = at(DAY, '08:30:00').getTime();
const NOW = at(DAY, '10:00:00');
const COPY = `${PATH}_${DAY}_1_dup`;
const BOARD_ROW = `${PATH}_${DAY}_base`;
const OWN_ROW = `${ID}::${DAY}`;

const routine = (...more: string[]): string[] => ['isRoutine: true', 'routine_type: "daily"', 'routine_interval: 1', 'routine_start: "2026-01-01"', ...more];
const KINDS: Array<[string, string[]]> = [
  ['a daily routine', routine()],
  // BEFORE is a Thursday: the routine is not due today.
  ['a weekly routine', ['isRoutine: true', 'routine_type: "weekly"', 'routine_weekday: 4', 'routine_interval: 1', 'routine_start: "2026-01-01"']],
  ['a stopped routine', routine('routine_enabled: false', `target_date: '${BEFORE}'`)],
  ['an AI routine', routine('ai_task: true', 'ai_task_host: claude')],
  ['a one-off task', [`target_date: '${BEFORE}'`]],
];

interface Hidden { path: string; instanceId?: string | null; hiddenAt?: number; restoredAt?: number }
interface Mark { path?: string; instanceId?: string; deletionType: string; deletedAt: number; taskId?: string; restoredAt?: number }
interface Day { hiddenRoutines: Hidden[]; deletedInstances: Mark[]; duplicatedInstances: Array<Record<string, unknown>>; [key: string]: unknown }

const hide = (instanceId?: string | null): Hidden => ({ path: PATH, ...(instanceId === undefined ? {} : { instanceId }), hiddenAt: HIDDEN });
const mark = (instanceId: string): Mark => ({ path: PATH, instanceId, deletionType: 'temporary', deletedAt: HIDDEN, taskId: ID });
const deletedInObsidian = (day: Day): void => {
  day.hiddenRoutines.push(hide(null));
  day.deletedInstances.push(mark(BOARD_ROW));
};

const TAKEN_OFF: Array<[string, (day: Day) => unknown]> = [
  ['deleted in Obsidian', deletedInObsidian],
  ['hidden alone', day => day.hiddenRoutines.push(hide(null))],
  ['hidden by a mark on the row of the board', day => day.hiddenRoutines.push(hide(BOARD_ROW))],
  ['hidden by a mark on the row of tco', day => day.hiddenRoutines.push(hide(OWN_ROW))],
  ['hidden by a mark that names no row', day => day.hiddenRoutines.push(hide())],
  ['deleted alone, on the row of the board', day => day.deletedInstances.push(mark(BOARD_ROW))],
  ['deleted alone, on the row of tco', day => day.deletedInstances.push(mark(OWN_ROW))],
  ['deleted by a mark with the note\'s place alone', day => day.deletedInstances.push({ path: PATH, deletionType: 'temporary', deletedAt: HIDDEN })],
];

describe('a task taken off today (LEV-752)', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

  const writeTask = (lines: string[], path = PATH): Promise<void> =>
    box.write(path, ['---', `taskId: "${ID}"`, 'tags:', '  - task', ...lines, '---', ''].join('\n'));
  const editDay = async (edit: (day: Day) => unknown): Promise<void> => {
    const state = await box.readJson<{ days: Record<string, Day> }>(STATE);
    state.days[DAY] ??= { hiddenRoutines: [], deletedInstances: [], duplicatedInstances: [], slotOverrides: {}, orders: {} };
    edit(state.days[DAY]);
    await box.writeJson(STATE, state);
  };
  const today = async (): Promise<Day> => (await box.readJson<{ days: Record<string, Day> }>(STATE)).days[DAY];
  const rowsOf = async (): Promise<string[]> => (await box.list(DAY)).filter(row => row.taskId === ID)
    .map(row => `${row.state as string}${row.isDuplicate === true ? ' copy' : ''}`).sort();
  const boardOf = async (): Promise<string[]> => (await pluginBoard(box, DAY)).flatMap(row => (row.endsWith(` ${ID}`) ? [row.split(' ')[0]] : [])).sort();
  const start = (): Promise<CommandRun> => box.start(ID, NOW, BEFORE, undefined, true);
  const withHiddenCopy = (day: Day): void => {
    day.duplicatedInstances.push({ instanceId: COPY, originalPath: PATH, originalTaskId: ID, slotKey: 'none', createdMillis: 1 });
    day.hiddenRoutines.push(hide(null), hide(COPY));
  };

  describe.each(KINDS)('%s, started from the day before', (_kind, lines) => {
    beforeEach(() => writeTask(lines));

    it.each(TAKEN_OFF)('is on today\'s list, show, today and the board: %s', async (_how, takeOff) => {
      await editDay(takeOff);

      expect((await start()).body).toMatchObject({ success: true, alreadyRunning: false, date: DAY, instanceId: OWN_ROW });

      expect(await rowsOf()).toEqual(['running']);
      expect(await boardOf()).toEqual(['idle']);
      const running = expect.objectContaining({ instanceId: OWN_ROW, state: 'running' }) as unknown;
      expect((await box.show(ID, NOW)).body.instances).toEqual([running]);
      expect(JSON.stringify((await box.today(NOW)).body.groups).split(`"instanceId":"${OWN_ROW}"`)).toHaveLength(2);
    });

    it('is on the list after tco delete, and stops there', async () => {
      await box.delete(ID, DAY);
      expect(await rowsOf()).toEqual([]);

      expect((await start()).body).toMatchObject({ success: true, alreadyRunning: false });

      expect(await rowsOf()).toEqual(['running']);
      expect((await box.stop(ID, at(DAY, '10:20:00'))).body).toMatchObject({ success: true, instanceId: OWN_ROW });
      expect(await rowsOf()).toEqual(['done']);
    });

    it('is reset to a row to do', async () => {
      await box.delete(ID, DAY);
      await start();

      expect((await box.reset(ID, at(DAY, '10:20:00'))).body).toMatchObject({ success: true });
      expect(await rowsOf()).toEqual(['idle']);
      expect(timers(box)).toEqual([]);
    });
  });

  it('leaves the mark of a duplicate as it is when its own row starts', async () => {
    await writeTask(routine());
    await editDay(withHiddenCopy);

    await start();

    expect((await today()).hiddenRoutines).toEqual([{ ...hide(null), restoredAt: NOW.getTime() }, hide(COPY)]);
    expect(await rowsOf()).toEqual(['running']);
  });

  it('writes no mark when none is on its row', async () => {
    await writeTask(routine());
    await editDay(day => day.hiddenRoutines.push(hide(COPY), { ...hide(null), restoredAt: HIDDEN + 1 }));
    const before = await box.readText(STATE);

    await start();

    // The line feed that has an open Obsidian read the timers again.
    expect(await box.readText(STATE)).toBe(`${before}\n`);
  });

  it('lifts no mark when its timer runs already', async () => {
    await writeTask(routine());
    await box.writeJson(RUNNING, [{ date: DAY, taskTitle: 'x', taskPath: PATH, startTime: NOW.toISOString(), slotKey: 'none', instanceId: OWN_ROW, isRoutine: true, taskId: ID }]);
    await editDay(deletedInObsidian);
    const before = await box.files();

    expect((await start()).body).toMatchObject({ success: true, alreadyRunning: true });
    expect(await box.files()).toEqual(before);
  });

  describe('a write that fails', () => {
    let day: Day;
    let note: string;
    beforeEach(async () => {
      await writeTask(routine());
      await editDay(deletedInObsidian);
      [day, note] = [await today(), await box.readText(PATH)];
    });

    it('of the timer leaves the marks and the note', async () => {
      const timer = failing('writeFile', RUNNING);

      expect(await start()).toEqual({ exitCode: 1, body: { success: false, error: 'EIO: i/o error, writeFile', code: 'io_error' } });
      expect(timer.ran).toBe(true);
      expect([await today(), await box.readText(PATH), box.exists(RUNNING)]).toEqual([day, note, false]);
    });

    it('of the day\'s state takes the timer back, and leaves the note', async () => {
      const state = failing('writeFile', STATE);

      expect(await start()).toEqual({ exitCode: 1, body: { success: false, error: 'EIO: i/o error, writeFile', code: 'io_error' } });
      expect(state.ran).toBe(true);
      expect([await today(), await box.readText(PATH), timers(box)]).toEqual([day, note, []]);
    });

    it('of the day\'s state, then of the timer, leaves the timer off the list until tco restore', async () => {
      const state = failing('writeFile', STATE, 1);
      const timer = failing('writeFile', RUNNING, 2);

      const { exitCode, body } = await start();

      expect([state.ran, timer.ran]).toEqual([true, true]);
      expect([exitCode, body.code]).toEqual([1, 'io_error']);
      expect(body.error).toContain(`A timer of ${ID} may still be running in ${RUNNING}`);
      expect([timers(box).length, await rowsOf()]).toEqual([1, []]);
      await box.restore(ID, NOW, DAY);
      expect(await rowsOf()).toEqual(['running']);
    });

    it('of the note takes the timer back, and the task off the day again', async () => {
      const write = failing('writeFile', PATH);

      expect(await start()).toEqual({ exitCode: 1, body: { success: false, error: 'EIO: i/o error, writeFile', code: 'io_error' } });
      expect(write.ran).toBe(true);
      expect([await today(), await box.readText(PATH), timers(box)]).toEqual([day, note, []]);
      expect(await rowsOf()).toEqual([]);
    });

    it('of a note that changed meanwhile keeps the change, takes the timer back, and the task off the day again', async () => {
      const changed = note.replace('  - task\n', '  - task\n  - 変えた\n');
      const state = after('writeFile', STATE, () => box.write(PATH, changed));

      expect(await start()).toMatchObject({ exitCode: 1, body: { code: 'conflict', reason: 'note_changed' } });
      expect(state.ran).toBe(true);
      expect([await today(), await box.readText(PATH), timers(box)]).toEqual([day, changed, []]);
      expect(await rowsOf()).toEqual([]);
    });

    it('of the note, then of the timer, says that the timer is there, on the list', async () => {
      const write = failing('writeFile', PATH);
      const timer = failing('writeFile', RUNNING, 2);

      const { exitCode, body } = await start();

      expect([write.ran, timer.ran]).toEqual([true, true]);
      expect([exitCode, body.code]).toEqual([1, 'io_error']);
      expect(body.error).toContain(`A timer of ${ID} may still be running in ${RUNNING}`);
      expect(body.error).toContain(`See "tco list ${DAY}"`);
      expect(timers(box)).toHaveLength(1);
      expect(await rowsOf()).toEqual(['running']);
    });

    it('of the note, then of the day\'s state, says that the marks are not back', async () => {
      const write = failing('writeFile', PATH);
      const state = failing('writeFile', STATE, 2);

      const { exitCode, body } = await start();

      expect([write.ran, state.ran]).toEqual([true, true]);
      expect([exitCode, body.code]).toEqual([1, 'io_error']);
      expect(body.error).toBe(`EIO: i/o error, writeFile (tco could not put back the marks that kept ${ID} off ${DAY}: EIO: i/o error, writeFile. See "tco list ${DAY}".)`);
      expect(timers(box)).toEqual([]);
      expect(await rowsOf()).toEqual(['idle']);
    });
  });

  describe('tco move', () => {
    it('hides a routine once however often it leaves the day, and again after it came back', async () => {
      await writeTask(routine());

      await box.move(ID, DAY, NEXT, NOW);
      await box.move(ID, DAY, NEXT, NOW);
      expect((await today()).hiddenRoutines).toHaveLength(1);

      await box.move(ID, NEXT, DAY, NOW);
      expect(await rowsOf()).toEqual(['idle']);
      await box.move(ID, DAY, NEXT, NOW);
      expect([await rowsOf(), await boardOf()]).toEqual([[], []]);
    });

    // An earlier version added a second one.
    it.each([1, 2])('adds no mark to the %i there, which tco restore undoes', async count => {
      await writeTask(routine());
      await box.delete(ID, DAY);
      if (count === 2) await editDay(day => day.hiddenRoutines.push({ ...day.hiddenRoutines[0] }));
      await box.move(ID, DAY, NEXT, NOW);
      expect((await today()).hiddenRoutines).toHaveLength(count);

      expect((await box.restore(ID, NOW)).body).toMatchObject({ success: true, restored: { deletedInstances: 1, hiddenRoutines: count } });
      // Without the date it was moved to, the routine is due again.
      await writeTask(routine());
      expect([await rowsOf(), await boardOf()]).toEqual([['idle'], ['idle']]);
    });

    // Obsidian saves the hide of a duplicate before it takes the duplicate itself off the day.
    it('brings the task\'s own row back, and not a duplicate hidden there', async () => {
      await writeTask(routine());
      await editDay(withHiddenCopy);

      expect((await box.move(ID, BEFORE, DAY, NOW)).body).toMatchObject({ success: true });
      expect([await rowsOf(), await boardOf()]).toEqual([['idle'], ['idle']]);
    });

    it('brings a one-off task back to the board, which a hide of its days as a routine keeps it off', async () => {
      await writeTask([`target_date: '${BEFORE}'`]);
      await editDay(day => day.hiddenRoutines.push(hide(null)));

      await box.move(ID, BEFORE, DAY, NOW);
      expect([await rowsOf(), await boardOf()]).toEqual([['idle'], ['idle']]);
    });

    it('brings back a note whose name is in NFD, hidden by the row of the board', async () => {
      const path = 'TaskChute/Task/ガイド.md';
      const place = path.normalize('NFC');
      await writeTask(routine(), path.normalize('NFD'));
      await editDay(day => day.hiddenRoutines.push({ path: place, instanceId: `${place}_${DAY}_base`, hiddenAt: HIDDEN }));
      expect(await rowsOf()).toEqual([]);

      await box.move(ID, BEFORE, DAY, NOW);
      expect(await rowsOf()).toEqual(['idle']);
    });
  });
});
