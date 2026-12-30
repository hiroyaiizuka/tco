import { ExecutionSandbox, LOG, at, type CommandRun } from './execution-sandbox';
import { pluginBoard } from './plugin-board';

// LEV-754: a routine whose duplicate alone was deleted in Obsidian that day is still to do. The plugin hides the row the mark names, and no other.

const DAY = '2026-02-26';
const NEXT = '2026-02-27';
const STATE = `${LOG}/2026-02-state.json`;
const ROUTINE = 'tc-task-routine-001';
const AI = 'tc-task-ai-754';
const PATHS: Record<string, string> = { [ROUTINE]: 'TaskChute/Task/routine-task.md', [AI]: 'TaskChute/Task/ai-754.md' };
const KINDS: Array<[string, string]> = [['a routine', ROUTINE], ['an AI routine', AI]];
const DELETED = at(DAY, '08:30:00').getTime();
const LATER = at(DAY, '18:00:00');

interface Hidden { path: string; instanceId?: string | null; hiddenAt?: number; restoredAt?: number }
interface Day { deletedInstances: unknown[]; hiddenRoutines: Hidden[]; duplicatedInstances: Array<{ instanceId?: string }>; [key: string]: unknown }

describe('the row of a routine whose duplicate was deleted in Obsidian (LEV-754)', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
    await box.write(PATHS[AI], ['---', `taskId: "${AI}"`, 'isRoutine: true', 'routine_type: "daily"', 'routine_interval: 1', 'routine_start: "2026-01-01"',
      'scheduled_time: "10:00"', 'ai_task: true', 'ai_task_host: claude', 'tags:', '  - task', '---', ''].join('\n'));
  });
  afterEach(() => box.tearDown());

  async function editDay(edit: (day: Day) => void, date = DAY): Promise<void> {
    const state = await box.readJson<{ days: Record<string, Day> }>(STATE);
    state.days[date] ??= { hiddenRoutines: [], deletedInstances: [], duplicatedInstances: [], slotOverrides: {}, orders: {} };
    edit(state.days[date]);
    await box.writeJson(STATE, state);
  }
  const duplicate = async (taskId: string): Promise<string> => String((await box.duplicate(taskId, at(DAY, '08:00:00'))).body.instanceId);
  /** The duplicate deleted on the board (TaskMutationService.deleteRoutineTask, then deleteInstance). */
  const deleteCopy = (taskId: string, instanceId: string, date = DAY): Promise<void> => editDay(day => {
    day.hiddenRoutines.push({ path: PATHS[taskId], instanceId, hiddenAt: DELETED });
    day.deletedInstances.push({ instanceId, path: PATHS[taskId], deletionType: 'temporary', timestamp: DELETED, deletedAt: DELETED, taskId });
    day.duplicatedInstances = day.duplicatedInstances.filter(entry => entry.instanceId !== instanceId);
  }, date);

  const rowsOf = async (taskId: string, date = DAY): Promise<string[]> => (await box.list(date)).filter(row => row.taskId === taskId)
    .map(row => `${row.state as string}${row.isDuplicate === true ? ' copy' : ''}`).sort();
  const boardOf = async (taskId: string): Promise<string[]> => (await pluginBoard(box, DAY))
    .flatMap(row => (row.endsWith(` ${taskId}`) ? [row.split(' ')[0]] : [])).sort();
  const todayRows = (body: Record<string, unknown>): Array<Record<string, unknown>> =>
    (body.groups as Array<{ projects: Array<{ tasks: Array<Record<string, unknown>> }> }>).flatMap(group => group.projects.flatMap(project => project.tasks));
  const failure = ({ exitCode, body }: CommandRun): unknown => [exitCode, body.code];

  it.each([
    [`${PATHS[ROUTINE]}_${DAY}_base`, PATHS[ROUTINE]],
    [`${ROUTINE}::${DAY}`, 'TaskChute/Task/old.md'],
  ])('restore lifts a hide naming the original row %s, leaving its copy hidden', async (instanceId, path) => {
    const copy = await duplicate(ROUTINE);
    await editDay(day => {
      day.hiddenRoutines.push({ path, instanceId, hiddenAt: DELETED }, { path, instanceId: copy, hiddenAt: DELETED });
    });
    expect(await rowsOf(ROUTINE)).toEqual([]);

    expect((await box.restore(ROUTINE, LATER)).body.restored).toEqual({ deletedInstances: 0, hiddenRoutines: 1 });
    expect(await rowsOf(ROUTINE)).toEqual(['idle']);
    expect((await box.start(ROUTINE, LATER)).body.success).toBe(true);
  });

  it('reset refuses the hidden board row even without a deletion', async () => {
    const path = PATHS[ROUTINE];
    await editDay(day => day.hiddenRoutines.push({ path, instanceId: `${path}_${DAY}_base`, hiddenAt: DELETED }));
    expect(await rowsOf(ROUTINE)).toEqual([]);
    expect(failure(await box.reset(ROUTINE, LATER))).toEqual([1, 'conflict']);
  });

  it('restore leaves a deleted copy without a taskId off the list', async () => {
    const instanceId = await duplicate(ROUTINE);
    await editDay(day => day.deletedInstances.push({ path: PATHS[ROUTINE], instanceId, deletionType: 'temporary', deletedAt: DELETED }));
    expect(await rowsOf(ROUTINE)).toEqual(['idle']);
    await box.restore(ROUTINE, LATER);
    expect(await rowsOf(ROUTINE)).toEqual(['idle']);
  });

  it.each(['legacy-random', `TaskChute/Task/old.md_${DAY}_base`])('restores the original %s without a taskId, leaving both kinds of deleted copy alone', async instanceId => {
    const path = PATHS[ROUTINE];
    const registered = await duplicate(ROUTINE);
    const removed = await duplicate(ROUTINE);
    const mark = (id: string) => ({ path, instanceId: id, deletionType: 'temporary', deletedAt: DELETED });
    const copyHide = { path, instanceId: removed, hiddenAt: DELETED };
    await editDay(day => {
      day.duplicatedInstances = day.duplicatedInstances.filter(entry => entry.instanceId !== removed);
      day.deletedInstances.push(mark(instanceId), mark(registered), mark(removed));
      day.hiddenRoutines.push({ path, instanceId: null, hiddenAt: DELETED }, copyHide);
    });
    expect(await rowsOf(ROUTINE)).toEqual([]);
    expect((await box.restore(ROUTINE, LATER)).body.restored).toEqual({ deletedInstances: 1, hiddenRoutines: 1 });
    expect(await rowsOf(ROUTINE)).toEqual(['idle']);
    const day = (await box.readJson<{ days: Record<string, Day> }>(STATE)).days[DAY];
    expect(day.deletedInstances.slice(1)).toEqual([mark(registered), mark(removed)]);
    expect(day.hiddenRoutines[1]).toEqual(copyHide);
  });

  it('a path hide in NFC hides a routine named in NFD', async () => {
    const path = 'TaskChute/Task/ガイド.md'.normalize('NFD');
    await box.write(path, (await box.readText(PATHS[ROUTINE])).replace(ROUTINE, 'tc-task-nfd'));
    await editDay(day => day.hiddenRoutines.push({ path: path.normalize('NFC'), instanceId: null, hiddenAt: DELETED }));

    expect(await rowsOf('tc-task-nfd')).toEqual([]);
  });

  it('move does not bring back a hidden copy still registered on the original day', async () => {
    const copy = await duplicate(ROUTINE);
    await editDay(day => day.hiddenRoutines.push({ path: PATHS[ROUTINE], instanceId: copy, hiddenAt: DELETED }));
    expect(await rowsOf(ROUTINE)).toEqual(['idle']);

    expect((await box.move(ROUTINE, DAY, NEXT, LATER)).body.success).toBe(true);
    expect(await rowsOf(ROUTINE, NEXT)).toEqual(['idle']);
  });

  it.each(KINDS)('is on the list, today and show, as on the board, with no file written: %s', async (_kind, taskId) => {
    await deleteCopy(taskId, await duplicate(taskId));
    const before = await box.files();

    expect(await rowsOf(taskId)).toEqual(['idle']);
    expect(await boardOf(taskId)).toEqual(['idle']);
    const own = expect.objectContaining({ instanceId: `${taskId}::${DAY}`, state: 'idle' }) as unknown;
    expect((await box.show(taskId, LATER)).body.instances).toEqual([own]);
    const { body } = await box.today(LATER);
    expect(todayRows(body).filter(row => row.taskId === taskId)).toEqual([own]);
    expect((body.scheduledAiTasks as Array<Record<string, unknown>>).filter(row => row.taskId === taskId).map(row => row.state)).toEqual(taskId === AI ? ['idle'] : []);
    expect(await box.files()).toEqual(before);
  });

  it('starts and stops, and the duplicate stays deleted', async () => {
    await deleteCopy(ROUTINE, await duplicate(ROUTINE));

    expect((await box.start(ROUTINE, at(DAY, '10:00:00'))).body).toMatchObject({ success: true, alreadyRunning: false, instanceId: `${ROUTINE}::${DAY}` });
    expect(await rowsOf(ROUTINE)).toEqual(['running']);
    expect((await box.stop(ROUTINE, at(DAY, '10:30:00'))).body).toMatchObject({ success: true, instanceId: `${ROUTINE}::${DAY}` });
    expect(await rowsOf(ROUTINE)).toEqual(['done']);
  });

  it('starts from the day before', async () => {
    await deleteCopy(ROUTINE, await duplicate(ROUTINE));

    expect((await box.start(ROUTINE, at(NEXT, '10:00:00'), DAY)).body).toMatchObject({ success: true, alreadyRunning: false, date: NEXT });
    expect(await rowsOf(ROUTINE, NEXT)).toEqual(['running']);
  });

  it('is there beside another duplicate, which is to do or done', async () => {
    const [gone, kept] = [await duplicate(ROUTINE), await duplicate(ROUTINE)];
    await deleteCopy(ROUTINE, gone);

    expect(await rowsOf(ROUTINE)).toEqual(['idle', 'idle copy']);
    expect(await boardOf(ROUTINE)).toEqual(['copy', 'idle']);
    await box.start(ROUTINE, at(DAY, '09:00:00'), undefined, kept);
    await box.stop(ROUTINE, at(DAY, '09:10:00'), undefined, {}, kept);
    expect(await rowsOf(ROUTINE)).toEqual(['done copy', 'idle']);
  });

  it('is scheduled by tco ai schedule, as the plugin starts it', async () => {
    await deleteCopy(AI, await duplicate(AI));

    expect((await box.aiSchedule(AI, at(DAY, '09:00:00'), '10:15')).body).toMatchObject({ success: true, scheduledTime: '10:15' });
  });

  it('comes back when tco restore undoes its own deletion, and the duplicate does not', async () => {
    await deleteCopy(ROUTINE, await duplicate(ROUTINE));

    expect((await box.delete(ROUTINE, DAY)).body).toMatchObject({ success: true });
    expect(await rowsOf(ROUTINE)).toEqual([]);
    expect((await box.restore(ROUTINE, LATER)).body).toMatchObject({ restored: { deletedInstances: 1, hiddenRoutines: 1 } });
    expect(await rowsOf(ROUTINE)).toEqual(['idle']);
    expect(await boardOf(ROUTINE)).toEqual(['idle']);
  });

  it('is off the day tco move took it from, whatever its duplicate was', async () => {
    await deleteCopy(ROUTINE, await duplicate(ROUTINE));

    expect((await box.move(ROUTINE, DAY, NEXT, LATER)).body).toMatchObject({ success: true });
    expect([await rowsOf(ROUTINE), await rowsOf(ROUTINE, NEXT)]).toEqual([[], ['idle']]);
    expect(await boardOf(ROUTINE)).toEqual([]);
  });

  describe('stays off the day', () => {
    const own: Array<[string, (taskId: string) => Partial<Hidden>]> = [
      ['every row of the note', () => ({ instanceId: null })],
      // The plugin does not read it as a hide. tco always has.
      ['the note, from a string of an older plugin that a rename rewrote', () => ({})],
      ['the row the board has', taskId => ({ instanceId: `${PATHS[taskId]}_${DAY}_base` })],
      ['the row tco has', taskId => ({ instanceId: `${taskId}::${DAY}` })],
    ];

    it.each(own)('by a hide of %s', async (_name, hidden) => {
      for (const [, taskId] of KINDS) {
        await editDay(day => {
          day.hiddenRoutines.push({ path: PATHS[taskId], ...hidden(taskId), hiddenAt: DELETED });
        });

        expect(await rowsOf(taskId)).toEqual([]);
        expect((await box.show(taskId, LATER)).body.instances).toEqual([]);
        expect(failure(await box.start(taskId, LATER))).toEqual([1, 'conflict']);
      }
      expect(failure(await box.aiSchedule(AI, at(DAY, '09:00:00'), '10:15'))).toEqual([1, 'conflict']);
    });

    it('by a hide of the row on the board, whose id has the name as Obsidian spells it', async () => {
      const path = 'TaskChute/Task/ガイド.md'.normalize('NFD');
      await box.write(path, (await box.readText(PATHS[ROUTINE])).replace(ROUTINE, 'tc-task-nfd'));
      expect(await rowsOf('tc-task-nfd')).toEqual(['idle']);
      await editDay(day => {
        day.hiddenRoutines.push({ path: path.normalize('NFC'), instanceId: `${path.normalize('NFC')}_${DAY}_base`, hiddenAt: DELETED });
      });

      expect(await rowsOf('tc-task-nfd')).toEqual([]);
    });
  });

  it('is there when the row hidden was of the task whose note was at its place before', async () => {
    await editDay(day => {
      day.hiddenRoutines.push({ path: 'TaskChute/Task/renamed.md', instanceId: `${PATHS[ROUTINE]}_${DAY}_base`, hiddenAt: DELETED });
    });

    expect(await rowsOf(ROUTINE)).toEqual(['idle']);
  });
});
