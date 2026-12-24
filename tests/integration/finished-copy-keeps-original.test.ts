import { rename } from 'node:fs/promises';
import { ExecutionSandbox, LOG, at, type CommandRun } from './execution-sandbox';
import { pluginBoard } from './plugin-board';

// LEV-747: a task whose duplicates alone are done that day is still to do. The plugin keeps its row since 3.1.11 (LEV-665).

const DAY = '2026-02-26';
const NEXT = '2026-02-27';
const STATE = `${LOG}/2026-02-state.json`;
const SNAPSHOT = `${LOG}/2026-02-tasks.json`;
const ONE_OFF = 'tc-task-daily-001';
const ROUTINE = 'tc-task-routine-001';
const AI = 'tc-task-ai-747';
const PATHS: Record<string, string> = {
  [ONE_OFF]: 'TaskChute/Task/daily-task.md',
  [ROUTINE]: 'TaskChute/Task/routine-task.md',
  [AI]: 'TaskChute/Task/ai-747.md',
};
const NAMES: Record<string, string> = { [ONE_OFF]: 'daily-task', [ROUTINE]: 'routine-task', [AI]: 'ai-747' };
const KINDS: Array<[string, string]> = [['a one-off task', ONE_OFF], ['a routine', ROUTINE], ['an AI task', AI]];
const LATER = at(DAY, '18:00:00');

interface Copy { instanceId?: string; originalPath?: string; originalTaskId?: string; [key: string]: unknown }
interface Mark { instanceId: string; path: string; taskId: string; deletionType: string; deletedAt: number }
interface Day { deletedInstances: Mark[]; hiddenRoutines: unknown[]; duplicatedInstances: Copy[]; [key: string]: unknown }
interface Run { instanceId?: string; taskId?: string; [key: string]: unknown }

describe('the row of a task whose duplicates alone are done (LEV-747)', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
    await box.write(PATHS[AI], `---\ntarget_date: "${DAY}"\ntaskId: "${AI}"\nai_task: true\nai_task_host: claude\nscheduled_time: "10:00"\ntags:\n  - task\n---\n\n# AI\n`);
  });
  afterEach(() => box.tearDown());

  async function editDay(edit: (day: Day) => void): Promise<void> {
    const state = await box.readJson<{ days: Record<string, Day> }>(STATE);
    edit(state.days[DAY]);
    await box.writeJson(STATE, state);
  }
  async function addRun(run: Run): Promise<void> {
    const log = box.exists(SNAPSHOT) ? await box.readJson<{ taskExecutions: Record<string, Run[]> }>(SNAPSHOT) : { taskExecutions: {} };
    await box.writeJson(SNAPSHOT, { dailySummary: {}, taskExecutions: { ...log.taskExecutions, [DAY]: [...log.taskExecutions[DAY] ?? [], run] } });
  }
  const runOf = (taskId: string, instanceId: string | undefined, hour: string): Run => ({
    taskId, taskTitle: NAMES[taskId], taskPath: PATHS[taskId], ...(instanceId ? { instanceId } : {}),
    slotKey: '8:00-12:00', startTime: `${hour}:00:00`, stopTime: `${hour}:10:00`, durationSec: 600,
  });
  const duplicate = async (taskId: string): Promise<string> => String((await box.duplicate(taskId, at(DAY, '08:00:00'))).body.instanceId);
  /** A duplicate of the task that is done, as the log has it. */
  async function doneCopy(taskId: string): Promise<string> {
    const id = await duplicate(taskId);
    await addRun(runOf(taskId, id, '09'));
    return id;
  }

  const rowsOf = async (taskId: string): Promise<string[]> => (await box.list(DAY)).filter(row => row.taskId === taskId)
    .map(row => `${row.state as string}${row.isDuplicate === true ? ' copy' : ''}`).sort();
  /** The board's rows: `copy` is a duplicate to do; a done row does not say whose it is. */
  const boardOf = async (taskId: string): Promise<string[]> => (await pluginBoard(box, DAY))
    .flatMap(row => (row.endsWith(` ${taskId}`) ? [row.split(' ')[0]] : [])).sort();
  const failure = ({ exitCode, body }: CommandRun): unknown => [exitCode, body.code, body.error];
  const todayRows = (body: Record<string, unknown>): Array<Record<string, unknown>> =>
    (body.groups as Array<{ projects: Array<{ tasks: Array<Record<string, unknown>> }> }>).flatMap(group => group.projects.flatMap(project => project.tasks));

  it.each(KINDS)('stays to do on the list, as on the board: %s', async (_kind, taskId) => {
    const id = await doneCopy(taskId);

    expect(await rowsOf(taskId)).toEqual(['done copy', 'idle']);
    expect(await boardOf(taskId)).toEqual(['done', 'idle']);
    const own = expect.objectContaining({ instanceId: `${taskId}::${DAY}`, state: 'idle' }) as unknown;
    const copy = expect.objectContaining({ instanceId: id, state: 'done' }) as unknown;
    const shown = (await box.show(taskId, LATER)).body.instances as unknown[];
    expect(shown).toHaveLength(2);
    expect(shown).toEqual(expect.arrayContaining([own, copy]));
    const { body } = await box.today(LATER);
    const today = todayRows(body).filter(row => row.taskId === taskId);
    expect(today).toHaveLength(2);
    expect(today).toEqual(expect.arrayContaining([own, copy]));
    // The plugin starts no scheduled AI task by itself once a row at its place, a duplicate's too, has run that day.
    expect((body.scheduledAiTasks as Array<Record<string, unknown>>).filter(row => row.taskId === taskId).map(row => row.state)).toEqual(taskId === AI ? ['done'] : []);
  });

  it('is listed without a file written', async () => {
    await doneCopy(ONE_OFF);
    const before = await box.files();

    await box.list(DAY);
    await box.show(ONE_OFF, LATER);
    await box.today(LATER);

    expect(await box.files()).toEqual(before);
  });

  it.each(KINDS.slice(0, 2))('starts and stops beside the run of the duplicate: %s', async (_kind, taskId) => {
    const id = await duplicate(taskId);
    await box.start(taskId, at(DAY, '09:00:00'), undefined, id);
    await box.stop(taskId, at(DAY, '09:10:00'), undefined, {}, id);

    const started = await box.start(taskId, at(DAY, '10:00:00'));

    expect(started).toMatchObject({ exitCode: undefined, body: { success: true, alreadyRunning: false, instanceId: `${taskId}::${DAY}` } });
    expect(await rowsOf(taskId)).toEqual(['done copy', 'running']);
    expect((await box.stop(taskId, at(DAY, '10:30:00'))).body).toMatchObject({ success: true, instanceId: `${taskId}::${DAY}` });
    expect(await rowsOf(taskId)).toEqual(['done', 'done copy']);
    expect(failure(await box.start(taskId, at(DAY, '11:00:00')))).toEqual([1, 'conflict', expect.stringContaining(`already done on ${DAY}`)]);
  });

  it('stays beside a duplicate that is to do and one that is done', async () => {
    await doneCopy(ONE_OFF);
    await duplicate(ONE_OFF);

    expect(await rowsOf(ONE_OFF)).toEqual(['done copy', 'idle', 'idle copy']);
    expect(await boardOf(ONE_OFF)).toEqual(['copy', 'done', 'idle']);
  });

  it('stays without a taskId, beside a run of another task that is logged without one', async () => {
    const path = 'TaskChute/Task/no-id.md';
    await box.write(path, `---\ntarget_date: "${DAY}"\ntags:\n  - task\n---\n`);
    await editDay(day => {
      day.duplicatedInstances.push({ instanceId: 'copy-1', originalPath: path });
    });
    await addRun({ ...runOf(ONE_OFF, 'copy-1', '09'), taskId: undefined, taskPath: path, taskTitle: 'no-id' });
    await addRun({ ...runOf(ONE_OFF, 'gone-1', '10'), taskId: undefined, taskPath: 'TaskChute/Task/gone.md', taskTitle: 'gone' });

    expect((await box.list(DAY)).filter(row => row.filePath === path).map(row => row.state).sort()).toEqual(['done', 'idle']);
  });

  it('runs under its own timer, which leaves the other duplicate to do', async () => {
    await doneCopy(ONE_OFF);
    const second = await duplicate(ONE_OFF);
    await box.writeJson(`${LOG}/running-task.json`, [{
      date: DAY, taskTitle: NAMES[ONE_OFF], taskPath: PATHS[ONE_OFF], startTime: at(DAY, '10:00:00').toISOString(),
      slotKey: '8:00-12:00', instanceId: `${PATHS[ONE_OFF]}_${DAY}_base`, taskId: ONE_OFF,
    }]);

    expect(await rowsOf(ONE_OFF)).toEqual(['done copy', 'idle copy', 'running']);
    expect((await box.start(ONE_OFF, at(DAY, '10:10:00'), undefined, second)).body).toMatchObject({ success: true, instanceId: second });
  });

  it('is the row tco duplicate copies', async () => {
    await doneCopy(ONE_OFF);

    expect((await box.duplicate(ONE_OFF, at(DAY, '10:00:00'))).body).toMatchObject({ success: true, sourceInstanceId: `${ONE_OFF}::${DAY}` });
  });

  describe('is not back', () => {
    const own: Array<[string, (taskId: string) => string | undefined]> = [
      ['the id tco gives', taskId => `${taskId}::${DAY}`],
      ['the id the board gives', taskId => `${PATHS[taskId]}_${DAY}_base`],
      ['the id an older board gave', taskId => `${PATHS[taskId]}_${DAY}_1772064000000_abc123def`],
      ['no id', () => undefined],
    ];

    it.each(own)('once it is done too, with %s', async (_label, idOf) => {
      for (const [, taskId] of KINDS) {
        await doneCopy(taskId);
        await addRun(runOf(taskId, idOf(taskId), '11'));

        expect(await rowsOf(taskId)).toEqual(['done', 'done copy']);
        expect(await boardOf(taskId)).toEqual(['done', 'done']);
        expect((await box.start(taskId, LATER)).body).toMatchObject({ code: 'conflict' });
      }
    });

    it('once it is done too, logged without a taskId', async () => {
      await doneCopy(ONE_OFF);
      await addRun({ ...runOf(ONE_OFF, `${PATHS[ONE_OFF]}_${DAY}_base`, '11'), taskId: undefined });

      expect(await rowsOf(ONE_OFF)).toEqual(['done', 'done copy']);
    });

    it.each(own.slice(0, 2))('when it is saved among its duplicates and done, with %s', async (_label, idOf) => {
      await editDay(day => {
        day.duplicatedInstances.push({ instanceId: idOf(ONE_OFF), originalPath: PATHS[ONE_OFF], originalTaskId: ONE_OFF });
      });
      await addRun(runOf(ONE_OFF, idOf(ONE_OFF), '11'));

      expect(await rowsOf(ONE_OFF)).toEqual(['done copy']);
    });

    it('beside its done run without an id and a duplicate saved without one', async () => {
      await editDay(day => {
        day.duplicatedInstances.push({ originalPath: PATHS[ONE_OFF], originalTaskId: ONE_OFF });
      });
      await addRun(runOf(ONE_OFF, undefined, '11'));

      expect(await rowsOf(ONE_OFF)).toEqual(['done']);
      expect(await boardOf(ONE_OFF)).toEqual(['done']);
    });

    // Not so on the board, whose rules go by the path in the log and not by the taskId.
    describe('when its note is renamed outside Obsidian after its run', () => {
      const RENAMED = 'TaskChute/Task/renamed.md';
      const SECOND = 'TaskChute/Task/second.md';
      const runAt = (path: string, instanceId: string, hour: string): Run =>
        ({ ...runOf(ONE_OFF, instanceId, hour), taskPath: path, taskTitle: path.slice('TaskChute/Task/'.length, -'.md'.length) });
      const idleNotes = async (): Promise<unknown[]> => (await box.list(DAY)).filter(row => row.taskId === ONE_OFF && row.state === 'idle').map(row => row.filePath);

      it.each(own.slice(0, 2))('and a duplicate made since is done, with %s', async (_label, idOf) => {
        await addRun(runOf(ONE_OFF, idOf(ONE_OFF), '08'));
        await rename(box.path(PATHS[ONE_OFF]), box.path(RENAMED));
        expect(await rowsOf(ONE_OFF)).toEqual(['done', 'idle']);
        const copy = await duplicate(ONE_OFF);
        await addRun(runAt(RENAMED, copy, '09'));

        expect(await rowsOf(ONE_OFF)).toEqual(['done', 'done copy']);
        expect((await box.start(ONE_OFF, LATER)).body).toMatchObject({ code: 'conflict' });
      });

      // Which of two notes with one taskId the run is of is not told: the one with a run of a duplicate stays off, as before LEV-747.
      it.each([
        ['the run is at neither, the duplicate at the first', PATHS[ONE_OFF], RENAMED, [SECOND]],
        ['the run is at neither, the duplicate at the second', PATHS[ONE_OFF], SECOND, [RENAMED]],
        ['the run is at the first, the duplicate at the second', RENAMED, SECOND, []],
      ])('and two notes have its taskId: %s', async (_label, ranAt, copiedAt, idle) => {
        await rename(box.path(PATHS[ONE_OFF]), box.path(RENAMED));
        await box.write(SECOND, await box.readText(RENAMED));
        await editDay(day => {
          day.duplicatedInstances.push({ instanceId: 'copy-1', originalPath: copiedAt, originalTaskId: ONE_OFF });
        });
        await addRun(runAt(ranAt, `${ONE_OFF}::${DAY}`, '08'));
        await addRun(runAt(copiedAt, 'copy-1', '09'));

        expect(await idleNotes()).toEqual(idle);
      });
    });

    it.each(KINDS)('when it is deleted: %s', async (_kind, taskId) => {
      await doneCopy(taskId);
      expect((await box.delete(taskId, DAY)).body).toMatchObject({ success: true });

      expect(await rowsOf(taskId)).toEqual(['done copy']);
    });

    it('when it was done and that run is deleted', async () => {
      const id = `${PATHS[ONE_OFF]}_${DAY}_1772064000000_abc123def`;
      await doneCopy(ONE_OFF);
      await addRun(runOf(ONE_OFF, id, '11'));
      await editDay(day => {
        day.deletedInstances.push({ instanceId: id, path: PATHS[ONE_OFF], taskId: ONE_OFF, deletionType: 'temporary', deletedAt: 5 });
      });

      expect(await rowsOf(ONE_OFF)).toEqual(['done copy']);
      expect(await boardOf(ONE_OFF)).toEqual(['done']);
    });

    it('when its routine is hidden that day', async () => {
      await doneCopy(ROUTINE);
      await editDay(day => {
        day.hiddenRoutines.push({ path: PATHS[ROUTINE], instanceId: null, hiddenAt: 5 });
      });

      expect(await rowsOf(ROUTINE)).toEqual(['done copy']);
    });

    it('when it is moved to another day', async () => {
      await doneCopy(ONE_OFF);
      expect((await box.move(ONE_OFF, DAY, NEXT, LATER)).body).toMatchObject({ success: true });

      expect(await rowsOf(ONE_OFF)).toEqual(['done copy']);
      expect((await box.list(NEXT)).filter(row => row.taskId === ONE_OFF).map(row => row.state)).toEqual(['idle']);
    });

    it('when the duplicate is registered on another day, as an older tco move left it', async () => {
      await doneCopy(ONE_OFF);
      const state = await box.readJson<{ days: Record<string, Day> }>(STATE);
      const registered = state.days[DAY].duplicatedInstances.splice(0);
      state.days['2026-02-25'] = { ...structuredClone(state.days[DAY]), duplicatedInstances: registered };
      await box.writeJson(STATE, state);

      expect(await rowsOf(ONE_OFF)).toEqual(['done']);
      expect(await boardOf(ONE_OFF)).toEqual(['done']);
    });
  });
});
