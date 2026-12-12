import { rename } from 'node:fs/promises';
import { DayStateService } from '../../src/services/DayStateService';
import { ExecutionSandbox, LOG, at } from './execution-sandbox';

const DAILY = 'tc-task-daily-001';
const DAILY_PATH = 'TaskChute/Task/daily-task.md';
const ROUTINE = 'tc-task-routine-001';
const ROUTINE_PATH = 'TaskChute/Task/routine-task.md';
const DAY = '2026-02-26';
const STATE = `${LOG}/2026-02-state.json`;

interface Tombstone { taskId?: string; path?: string; instanceId?: string | null; deletionType?: string; deletedAt?: number; hiddenAt?: number; restoredAt?: number; [key: string]: unknown }
interface StateFile {
  days: Record<string, { deletedInstances: Tombstone[]; hiddenRoutines: Tombstone[]; [key: string]: unknown }>;
  metadata: Record<string, unknown>;
  [key: string]: unknown;
}

describe('tco restore', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

  const listed = async (taskId: string) => (await box.list(DAY)).some(row => row.taskId === taskId);

  it('a temporary deletion: stamps restoredAt on its tombstone (kept for sync) and the task lists again', async () => {
    await box.delete(DAILY, DAY);
    expect(await listed(DAILY)).toBe(false);
    const now = at(DAY, '12:00:00');

    const run = await box.restore(DAILY, now);

    expect(run.exitCode).toBeUndefined();
    expect(run.body).toEqual({
      success: true, action: 'restore', taskId: DAILY, date: DAY, restored: { deletedInstances: 1, hiddenRoutines: 0 },
    });
    const [entry] = (await box.readJson<StateFile>(STATE)).days[DAY].deletedInstances;
    expect(entry).toMatchObject({ taskId: DAILY, path: DAILY_PATH, deletionType: 'temporary', instanceId: `${DAILY}::${DAY}` });
    expect(entry.restoredAt).toBe(Math.max(now.getTime(), entry.deletedAt! + 1));
    expect(await listed(DAILY)).toBe(true);
  });

  it('a routine deleted for the day: restores its deletion and its path-level hidden entry', async () => {
    await box.delete(ROUTINE, DAY);
    expect(await listed(ROUTINE)).toBe(false);

    const run = await box.restore(ROUTINE, at(DAY, '12:00:00'));

    expect(run.body).toMatchObject({ restored: { deletedInstances: 1, hiddenRoutines: 1 } });
    const day = (await box.readJson<StateFile>(STATE)).days[DAY];
    expect(day.hiddenRoutines).toEqual([expect.objectContaining({ path: ROUTINE_PATH, instanceId: null, restoredAt: expect.any(Number) })]);
    expect(await listed(ROUTINE)).toBe(true);
  });

  it('leaves a hidden entry of one instance alone', async () => {
    await box.delete(ROUTINE, DAY);
    const state = await box.readJson<StateFile>(STATE);
    const ofInstance = { path: ROUTINE_PATH, instanceId: 'dup-1', hiddenAt: 5 };
    state.days[DAY].hiddenRoutines.push(ofInstance);
    await box.writeJson(STATE, state);

    const run = await box.restore(ROUTINE, at(DAY, '12:00:00'));

    expect(run.body).toMatchObject({ restored: { deletedInstances: 1, hiddenRoutines: 1 } });
    expect((await box.readJson<StateFile>(STATE)).days[DAY].hiddenRoutines[1]).toEqual(ofInstance);
  });

  it('a routine moved off the day (a path-level hide with no deletion) is not brought back', async () => {
    const state = await box.readJson<StateFile>(STATE);
    state.days[DAY].hiddenRoutines.push({ path: ROUTINE_PATH, instanceId: null, hiddenAt: 5 });
    await box.writeJson(STATE, state);
    const before = await box.readText(STATE);

    const run = await box.restore(ROUTINE, at(DAY, '12:00:00'));

    expect(run.exitCode).toBeUndefined();
    expect(run.body).toMatchObject({ restored: { deletedInstances: 0, hiddenRoutines: 0 } });
    expect(await box.readText(STATE)).toBe(before);
    expect(await listed(ROUTINE)).toBe(false);
  });

  it('a deletion that names no path brings back no hide: a routine moved off the day stays off', async () => {
    const state = await box.readJson<StateFile>(STATE);
    state.days[DAY].deletedInstances.push({ taskId: ROUTINE, instanceId: `${ROUTINE}::${DAY}`, deletionType: 'temporary', deletedAt: 5 });
    state.days[DAY].hiddenRoutines.push({ path: ROUTINE_PATH, instanceId: null, hiddenAt: 6 });
    await box.writeJson(STATE, state);

    const run = await box.restore(ROUTINE, at(DAY, '12:00:00'));

    expect(run.body).toMatchObject({ restored: { deletedInstances: 1, hiddenRoutines: 0 } });
    expect((await box.readJson<StateFile>(STATE)).days[DAY].hiddenRoutines).toEqual([{ path: ROUTINE_PATH, instanceId: null, hiddenAt: 6 }]);
  });

  it('a permanent deletion from an older plugin with no time at all is restored once the note is there', async () => {
    const state = await box.readJson<StateFile>(STATE);
    state.days[DAY].deletedInstances.push({ taskId: DAILY, path: DAILY_PATH, deletionType: 'permanent' });
    await box.writeJson(STATE, state);
    const now = at(DAY, '12:00:00');

    const run = await box.restore(DAILY, now);

    expect(run.body).toMatchObject({ restored: { deletedInstances: 1, hiddenRoutines: 0 } });
    expect((await box.readJson<StateFile>(STATE)).days[DAY].deletedInstances[0].restoredAt).toBe(now.getTime());
  });

  it('a temporary deletion from an older plugin with no time at all is restored', async () => {
    const state = await box.readJson<StateFile>(STATE);
    state.days[DAY].deletedInstances.push({ taskId: DAILY, path: DAILY_PATH, instanceId: `${DAILY}::${DAY}`, deletionType: 'temporary' });
    await box.writeJson(STATE, state);

    const run = await box.restore(DAILY, at(DAY, '12:00:00'));

    expect(run.body).toMatchObject({ restored: { deletedInstances: 1, hiddenRoutines: 0 } });
    expect((await box.readJson<StateFile>(STATE)).days[DAY].deletedInstances[0].restoredAt).toBe(at(DAY, '12:00:00').getTime());
  });

  it('tco move onto a day stamps a deletion the same way (past a `timestamp` ahead of this clock), so the task shows there', async () => {
    const state = await box.readJson<StateFile>(STATE);
    const ahead = Date.now() + 60 * 60 * 1000;
    state.days['2026-02-27'] = { ...state.days[DAY], deletedInstances: [{ taskId: DAILY, path: DAILY_PATH, deletionType: 'temporary', timestamp: ahead }], hiddenRoutines: [], orders: {} };
    await box.writeJson(STATE, state);

    await (await box.services()).taskMutationService.moveToDate(DAILY, DAY, '2026-02-27');

    expect((await box.readJson<StateFile>(STATE)).days['2026-02-27'].deletedInstances[0].restoredAt).toBe(ahead + 1);
    expect((await box.list('2026-02-27')).some(row => row.taskId === DAILY)).toBe(true);
  });

  it('a tombstone from an older plugin, with only `timestamp`, counts as a deletion and is restored past it', async () => {
    const state = await box.readJson<StateFile>(STATE);
    const timestamp = at(DAY, '23:00:00').getTime();
    state.days[DAY].deletedInstances.push({ taskId: DAILY, path: DAILY_PATH, instanceId: `${DAILY}::${DAY}`, deletionType: 'temporary', timestamp });
    await box.writeJson(STATE, state);
    expect(await listed(DAILY)).toBe(false);

    const run = await box.restore(DAILY, at(DAY, '12:00:00'));

    expect(run.body).toMatchObject({ restored: { deletedInstances: 1, hiddenRoutines: 0 } });
    expect((await box.readJson<StateFile>(STATE)).days[DAY].deletedInstances[0].restoredAt).toBe(timestamp + 1);
    expect(await listed(DAILY)).toBe(true);
  });

  it('restoredAt is past now, the previous restore, and the deletion (deletedAt + 1)', () => {
    expect(DayStateService.restoredAtFor(10, undefined, 100)).toBe(100);
    expect(DayStateService.restoredAtFor(500, undefined, 100)).toBe(501);
    expect(DayStateService.restoredAtFor(500, 400, 100)).toBe(501);
    expect(DayStateService.restoredAtFor(undefined, undefined, 100)).toBe(100);
  });

  it('a deletion stamped after this clock still comes back (deletedAt + 1)', async () => {
    const state = await box.readJson<StateFile>(STATE);
    const deletedAt = at(DAY, '23:00:00').getTime();
    state.days[DAY].deletedInstances.push({ taskId: DAILY, path: DAILY_PATH, deletionType: 'temporary', deletedAt, restoredAt: deletedAt - 10 });
    await box.writeJson(STATE, state);

    await box.restore(DAILY, at(DAY, '12:00:00'));

    expect((await box.readJson<StateFile>(STATE)).days[DAY].deletedInstances[0].restoredAt).toBe(deletedAt + 1);
    expect(await listed(DAILY)).toBe(true);
  });

  it('matches a tombstone without a taskId by its path', async () => {
    const state = await box.readJson<StateFile>(STATE);
    state.days[DAY].deletedInstances.push({ path: DAILY_PATH, deletionType: 'temporary', deletedAt: 5 });
    await box.writeJson(STATE, state);

    const run = await box.restore(DAILY, at(DAY, '12:00:00'));

    expect(run.body).toMatchObject({ restored: { deletedInstances: 1, hiddenRoutines: 0 } });
  });

  it('matches a tombstone without a taskId by the task\'s instance that day, even after the note was renamed', async () => {
    const state = await box.readJson<StateFile>(STATE);
    state.days[DAY].deletedInstances.push({ instanceId: `${DAILY}::${DAY}`, path: 'TaskChute/Task/old name.md', deletionType: 'temporary', deletedAt: 5 });
    await box.writeJson(STATE, state);
    expect(await listed(DAILY)).toBe(false);

    const run = await box.restore(DAILY, at(DAY, '12:00:00'));

    expect(run.body).toMatchObject({ restored: { deletedInstances: 1, hiddenRoutines: 0 } });
    expect(await listed(DAILY)).toBe(true);
  });

  it('a permanent deletion of the note\'s path under an older taskId is one restore brings back (it hides the note)', async () => {
    const state = await box.readJson<StateFile>(STATE);
    state.days[DAY].deletedInstances.push({ taskId: 'tc-task-old', path: DAILY_PATH, deletionType: 'permanent', deletedAt: 5 });
    await box.writeJson(STATE, state);
    expect(await listed(DAILY)).toBe(false);

    const run = await box.restore(DAILY, at(DAY, '12:00:00'));

    expect(run.body).toMatchObject({ restored: { deletedInstances: 1, hiddenRoutines: 0 } });
    expect(await listed(DAILY)).toBe(true);
  });

  it('a timeless deletion from an older plugin hides the row in tco list too, as in the plugin', async () => {
    const state = await box.readJson<StateFile>(STATE);
    state.days[DAY].deletedInstances.push({ instanceId: `${DAILY}::${DAY}`, path: DAILY_PATH, deletionType: 'temporary' });
    await box.writeJson(STATE, state);

    expect(await listed(DAILY)).toBe(false);
    await box.restore(DAILY, at(DAY, '12:00:00'));
    expect(await listed(DAILY)).toBe(true);
  });

  it('keeps every other entry and every field tco does not know, changing only restoredAt and lastUpdated', async () => {
    const state = await box.readJson<StateFile>(STATE);
    state.pluginMonthKey = { keep: true };
    state.metadata.pluginMeta = 'kept';
    const day = state.days[DAY];
    day.comments = [{ id: 'c1', at: 1, text: 'hi', updatedAt: 1 }];
    day.recipeProgress = { r: 1 };
    day.deletedInstances.push(
      { taskId: 'tc-task-other', path: 'TaskChute/Task/other.md', deletionType: 'temporary', deletedAt: 7, extra: 'x' },
      { taskId: DAILY, path: DAILY_PATH, deletionType: 'temporary', deletedAt: 8, instanceId: `${DAILY}::${DAY}`, unknownField: [1, 2] },
      { taskId: DAILY, path: DAILY_PATH, deletionType: 'temporary', deletedAt: 3, restoredAt: 4, note: 'already restored' },
    );
    day.hiddenRoutines.push({ path: 'TaskChute/Task/other.md', instanceId: null, hiddenAt: 9 });
    await box.writeJson(STATE, state);
    const now = at(DAY, '12:00:00');

    await box.restore(DAILY, now);

    const expected = JSON.parse(JSON.stringify(state)) as StateFile;
    expected.days[DAY].deletedInstances[1].restoredAt = now.getTime();
    expected.metadata.lastUpdated = expect.any(String);
    expect(await box.readJson(STATE)).toEqual(expected);
  });

  it('is idempotent: the second restore has nothing to restore, exits 0 and writes nothing', async () => {
    await box.delete(DAILY, DAY);
    await box.restore(DAILY, at(DAY, '12:00:00'));
    const after = await box.readText(STATE);

    const again = await box.restore(DAILY, at(DAY, '12:01:00'));

    expect(again.exitCode).toBeUndefined();
    expect(again.body).toEqual({
      success: true, action: 'restore', taskId: DAILY, date: DAY, restored: { deletedInstances: 0, hiddenRoutines: 0 },
    });
    expect(await box.readText(STATE)).toBe(after);
  });

  it('a permanent deletion is left to a person: exit 1 naming the note in .trash, nothing written', async () => {
    await box.delete(DAILY, DAY, true);
    const before = await box.readText(STATE);

    const run = await box.restore(DAILY, at(DAY, '12:00:00'));

    expect(run.exitCode).toBe(1);
    expect(run.body.success).toBe(false);
    expect(run.body.error).toContain('"daily-task.md" went to the trash (.trash/');
    expect(run.body.error).toContain(`Move it back to ${DAILY_PATH}`);
    expect(await box.readText(STATE)).toBe(before);
    expect(box.exists('.trash/daily-task.md')).toBe(true);
  });

  it('once the person moved the note back from .trash, restore brings the task back on the day', async () => {
    await box.delete(DAILY, DAY, true);
    await rename(box.path('.trash/daily-task.md'), box.path(DAILY_PATH));
    expect(await listed(DAILY)).toBe(false);

    const run = await box.restore(DAILY, at(DAY, '12:00:00'));

    expect(run.body).toMatchObject({ restored: { deletedInstances: 1, hiddenRoutines: 0 } });
    expect(await listed(DAILY)).toBe(true);
  });

  it('a temporary deletion of a task whose note is gone is not reported as restored', async () => {
    const state = await box.readJson<StateFile>(STATE);
    state.days[DAY].deletedInstances.push({ taskId: 'tc-task-gone', path: 'TaskChute/Task/gone.md', deletionType: 'temporary', deletedAt: 5 });
    await box.writeJson(STATE, state);
    const before = await box.readText(STATE);

    const run = await box.restore('tc-task-gone', at(DAY, '12:00:00'));

    expect(run.exitCode).toBe(1);
    expect(run.body).toEqual({ success: false, error: 'Task not found: tc-task-gone', code: 'not_found' });
    expect(await box.readText(STATE)).toBe(before);
  });

  it('an unknown task is exit 1', async () => {
    const run = await box.restore('tc-task-nope', at(DAY, '12:00:00'));

    expect(run.exitCode).toBe(1);
    expect(run.body).toEqual({ success: false, error: 'Task not found: tc-task-nope', code: 'not_found' });
  });
});
