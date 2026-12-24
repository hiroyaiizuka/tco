import { ExecutionSandbox, LOG, at } from './execution-sandbox';

// LEV-711: when tco delete answers success, the task's rows are off tco's list and off the plugin's board. The plugin
// hides a one-off task's row by its instanceId alone (DayStateStoreService.isDeleted), so each row needs a mark with it.

const DAY = '2026-02-26';
const ONE_OFF = 'tc-task-daily-001';
const ROUTINE = 'tc-task-routine-001';
const PATHS = { [ONE_OFF]: 'TaskChute/Task/daily-task.md', [ROUTINE]: 'TaskChute/Task/routine-task.md' };
const STATE = `${LOG}/2026-02-state.json`;
const SNAPSHOT = `${LOG}/2026-02-tasks.json`;
/** The plugin's id of a task's row that has not run that day (TaskLoaderService.baseInstanceId), which its ▶ starts. */
const BASE = `${PATHS[ONE_OFF]}_${DAY}_base`;
/** The ids the plugin gives a run it starts again, or a copy (TaskChuteView.generateInstanceId). */
const AGAIN = `${PATHS[ONE_OFF]}_${DAY}_1772064000000_abc123`;
const COPY = `${PATHS[ONE_OFF]}_${DAY}_1772064900000_def456`;
const NOW = at(DAY, '12:00:00');

interface Mark { instanceId?: string; deletionType?: string; restoredAt?: number; [key: string]: unknown }
type Day = { deletedInstances: Mark[]; duplicatedInstances: unknown[]; [key: string]: unknown };
type Run = Record<string, unknown>;

describe('tco delete takes the task\'s rows off both lists (LEV-711)', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

  const run = (instanceId: string | undefined, hour: string, over: Run = {}): Run => ({
    taskTitle: 'daily-task', taskPath: PATHS[ONE_OFF], taskId: ONE_OFF, instanceId, slotKey: '8:00-12:00',
    startTime: `${hour}:00:00`, stopTime: `${hour}:10:00`, durationSec: 600, ...over,
  });
  const writeRuns = (...runs: Run[]) => box.writeJson(SNAPSHOT, { taskExecutions: { [DAY]: runs }, dailySummary: {} });
  const writeTimer = (instanceId: string, over: Run = {}) => box.writeJson(`${LOG}/running-task.json`, [{
    date: DAY, taskTitle: 'daily-task', taskPath: PATHS[ONE_OFF], taskId: ONE_OFF, instanceId, slotKey: '8:00-12:00',
    startTime: at(DAY, '09:00:00').toISOString(), ...over,
  }]);
  const addCopy = (day = DAY) => editDay(d => {
    d.duplicatedInstances.push({ instanceId: COPY, originalPath: PATHS[ONE_OFF], originalTaskId: ONE_OFF, slotKey: '8:00-12:00', createdMillis: 5 });
  }, day);

  const readDay = async (day = DAY): Promise<Day> => (await box.readJson<{ days: Record<string, Day> }>(STATE)).days[day];
  async function editDay(edit: (day: Day) => void, day = DAY): Promise<void> {
    const state = await box.readJson<{ days: Record<string, Day> }>(STATE);
    state.days[day] ??= { ...state.days[DAY], deletedInstances: [], duplicatedInstances: [] };
    edit(state.days[day]);
    await box.writeJson(STATE, state);
  }
  const rows = async (taskId = ONE_OFF): Promise<string[]> => (await box.list(DAY))
    .filter(row => row.taskId === taskId).map(row => `${row.state as string} ${row.instanceId as string}`);
  /** What the plugin hides a one-off task's rows by. */
  const markedIds = async (): Promise<Array<string | undefined>> => (await readDay()).deletedInstances
    .filter(mark => !mark.restoredAt).map(mark => mark.instanceId);

  it.each<[string, string[], () => Promise<void>]>([
    ['one that has not run', [BASE], async () => {}],
    ['one Obsidian started and that is done', [BASE], () => writeRuns(run(BASE, '09'))],
    ['one Obsidian started again and that is done', [BASE, AGAIN], () => writeRuns(run(AGAIN, '09'))],
    ['one tco started and that is done', [BASE], () => writeRuns(run(`${ONE_OFF}::${DAY}`, '09'))],
    ['one done twice', [BASE, AGAIN], () => writeRuns(run(BASE, '09'), run(AGAIN, '10'))],
  ])('a one-off task, %s: no row is left, and restore brings the same rows back', async (_name, ids, arrange) => {
    await arrange();
    const before = await rows();
    const logged = await box.log(DAY, NOW);
    expect(before).not.toEqual([]);

    expect((await box.delete(ONE_OFF, DAY)).body).toEqual({
      success: true, taskId: ONE_OFF, action: 'delete', deletionType: 'temporary', date: DAY,
    });

    expect(await rows()).toEqual([]);
    expect(await markedIds()).toEqual(expect.arrayContaining([`${ONE_OFF}::${DAY}`, ...ids]));
    expect((await readDay()).deletedInstances.every(mark => mark.deletionType === 'temporary')).toBe(true);
    expect(box.exists(PATHS[ONE_OFF])).toBe(true);
    expect(await box.log(DAY, NOW)).toEqual(logged);

    expect((await box.restore(ONE_OFF, NOW)).body).toMatchObject({ restored: { deletedInstances: 1, hiddenRoutines: 0 } });
    expect(await rows()).toEqual(before);
    expect(await markedIds()).toEqual([]);
  });

  it.each([ONE_OFF, ROUTINE])('deleted twice, each row of %s keeps one mark, and one restore brings the rows back', async taskId => {
    if (taskId === ONE_OFF) await writeRuns(run(BASE, '09'), run(AGAIN, '10'));
    const before = await rows(taskId);
    await box.delete(taskId, DAY);
    const once = await readDay();

    expect((await box.delete(taskId, DAY)).body.success).toBe(true);

    const twice = await readDay();
    expect(twice.deletedInstances.map(mark => mark.instanceId)).toEqual(once.deletedInstances.map(mark => mark.instanceId));
    expect(twice.hiddenRoutines).toEqual(once.hiddenRoutines);
    expect(await rows(taskId)).toEqual([]);
    expect((await box.restore(taskId, NOW)).body).toMatchObject({ restored: { deletedInstances: 1, hiddenRoutines: taskId === ROUTINE ? 1 : 0 } });
    expect(await rows(taskId)).toEqual(before);
    expect(await markedIds()).toEqual([]);
  });

  it('deleted again after a restore, the rows are off again, also once the plugin has merged the marks of a row', async () => {
    await writeRuns(run(BASE, '09'));
    await box.delete(ONE_OFF, DAY);
    // Restored on a device whose clock is ahead. The plugin merges the marks of a row to the latest of each time.
    await box.restore(ONE_OFF, new Date(Date.now() + 3_600_000), DAY);

    await box.delete(ONE_OFF, DAY);

    expect(await rows()).toEqual([]);
    const marks = (await readDay()).deletedInstances.filter(mark => mark.instanceId === BASE);
    const latest = (key: 'deletedAt' | 'restoredAt') => Math.max(...marks.map(mark => Number(mark[key] ?? 0)));
    expect(latest('deletedAt')).toBeGreaterThanOrEqual(latest('restoredAt'));
  });

  it('takes over the plugin\'s mark on the same row, both its times, and no mark of another kind', async () => {
    const ofPlugin = { path: PATHS[ONE_OFF], timestamp: 5, deletedAt: 5, taskId: ONE_OFF };
    const others = [
      { ...ofPlugin, deletionType: 'temporary' },
      { ...ofPlugin, deletionType: 'permanent', instanceId: BASE, restoredAt: 6 },
    ];
    await editDay(day => {
      day.deletedInstances = [{ ...ofPlugin, deletionType: 'temporary', instanceId: BASE }, ...others];
    });

    await box.delete(ONE_OFF, DAY);

    const [taken, ...left] = (await readDay()).deletedInstances;
    expect(left.slice(0, 2)).toEqual(others);
    expect(left.slice(2).map(mark => mark.instanceId)).toEqual([`${ONE_OFF}::${DAY}`]);
    expect(taken.deletedAt).toBeGreaterThan(5);
    expect(taken.timestamp).toBe(taken.deletedAt);
  });

  it('leaves the task\'s duplicate on the list, done or not, and restore leaves one deleted in Obsidian deleted', async () => {
    await addCopy();
    await writeRuns(run(BASE, '09'), run(COPY, '10'));

    await box.delete(ONE_OFF, DAY);
    expect(await rows()).toEqual([`done ${COPY}`]);
    await writeRuns(run(BASE, '09'));
    expect(await rows()).toEqual([`idle ${COPY}`]);

    const ofCopy = { instanceId: COPY, path: PATHS[ONE_OFF], deletionType: 'temporary', timestamp: 5, deletedAt: 5, taskId: ONE_OFF };
    await editDay(day => {
      day.duplicatedInstances = [];
      day.deletedInstances.push(ofCopy);
    });
    await box.restore(ONE_OFF, NOW);
    expect((await readDay()).deletedInstances.at(-1)).toEqual(ofCopy);
    expect(await rows()).toEqual([`done ${BASE}`]);
  });

  it('leaves the timer of a duplicate that tco move registered on another day', async () => {
    await addCopy('2026-02-27');
    await writeTimer(COPY);

    await box.delete(ONE_OFF, DAY);

    expect(await rows()).toEqual([`running ${COPY}`]);
  });

  it('takes off a routine\'s run logged under the name its note had, which hiding the routine leaves', async () => {
    const old = `TaskChute/Task/old name.md_${DAY}_base`;
    await writeRuns(run(old, '09', { taskTitle: 'old name', taskPath: 'TaskChute/Task/old name.md', taskId: ROUTINE }));
    expect(await rows(ROUTINE)).toContain(`done ${old}`);

    await box.delete(ROUTINE, DAY);

    expect(await rows(ROUTINE)).toEqual([]);
  });

  it('takes off every note with the taskId, as tco\'s own mark does on its list', async () => {
    await box.write('TaskChute/Task/daily-task copy.md', await box.readText(PATHS[ONE_OFF]));

    await box.delete(ONE_OFF, DAY);

    expect(await rows()).toEqual([]);
    expect(await markedIds()).toEqual(expect.arrayContaining([BASE, `TaskChute/Task/daily-task copy.md_${DAY}_base`]));
    await box.restore(ONE_OFF, NOW);
    expect(await markedIds()).toEqual([]);
  });

  describe('a run the plugin would go on showing', () => {
    it('refuses a one-off task whose run has no instanceId, and writes nothing', async () => {
      await writeRuns(run(undefined, '09'));
      const before = await box.readText(STATE);

      const answer = await box.delete(ONE_OFF, DAY);

      expect(answer).toMatchObject({ exitCode: 1, body: { success: false, code: 'conflict' } });
      expect(await box.readText(STATE)).toBe(before);
    });

    it('refuses one whose run may be another task\'s, naming both, and writes nothing', async () => {
      await box.write('TaskChute/Task/other.md', '---\ntitle: daily-task\ntaskId: tc-task-other-001\ntarget_date: "2026-02-20"\n---\n');
      await writeRuns(run('run-1', '09', { taskId: undefined, taskPath: undefined }));
      const before = await box.readText(STATE);

      const answer = await box.delete(ONE_OFF, DAY);

      expect(answer).toMatchObject({ exitCode: 1, body: { success: false, code: 'ambiguous' } });
      expect(answer.body.candidates).toHaveLength(2);
      expect(await box.readText(STATE)).toBe(before);
    });

    it('refuses a one-off task while the log cannot be read; a routine is hidden without it', async () => {
      await box.write(SNAPSHOT, '{"taskExecutions":');
      const before = await box.readText(STATE);

      expect(await box.delete(ONE_OFF, DAY)).toMatchObject({ exitCode: 1, body: { success: false, code: 'io_error' } });
      expect(await box.readText(STATE)).toBe(before);
      expect(await box.delete(ROUTINE, DAY)).toMatchObject({ exitCode: undefined, body: { success: true } });
    });

    it('takes a routine off with such a run: the plugin hides it by its path', async () => {
      await writeRuns(run(undefined, '09', { taskTitle: 'routine-task', taskPath: PATHS[ROUTINE], taskId: ROUTINE }));

      expect((await box.delete(ROUTINE, DAY)).body.success).toBe(true);

      expect(await rows(ROUTINE)).toEqual([]);
    });
  });
});
