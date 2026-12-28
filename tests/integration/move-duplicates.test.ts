import { ExecutionSandbox, LOG, at, type CommandRun } from './execution-sandbox';
import { cli } from './externalHarness';
import { RUNNING } from './pastDayStart';

const DAY = '2026-02-26';
const TODAY = at(DAY, '12:00:00');
const TASK = 'tc-task-daily-001';
const ROUTINE = 'tc-task-routine-001';

type Row = Record<string, unknown>;
interface Day { duplicatedInstances?: Row[]; deletedInstances?: Row[] }

/** LEV-721: a timer and a run stay on their day when the task moves, and so does what tells them from the task's own. */
describe('tco move of a task whose duplicates ran', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

  const duplicate = async (taskId: string): Promise<string> => String((await box.duplicate(taskId, at(DAY, '08:00:00'))).body.instanceId);
  async function ran(taskId: string, state: 'running' | 'done', id?: string): Promise<string> {
    const instanceId = id ?? await duplicate(taskId);
    expect((await box.start(taskId, at(DAY, '10:00:00'), undefined, instanceId)).body).toMatchObject({ success: true });
    if (state === 'done') expect((await box.stop(taskId, at(DAY, '10:30:00'), undefined, {}, instanceId)).body).toMatchObject({ success: true });
    return instanceId;
  }
  async function move(taskId: string, from: string, to: string): Promise<void> {
    expect((await box.move(taskId, from, to, TODAY)).body).toMatchObject({ success: true, movedDate: { from, to } });
  }
  const dayOf = async (date: string): Promise<Day> => (await box.readJson<{ days: Record<string, Day> }>(`${LOG}/${date.slice(0, 7)}-state.json`)).days[date];
  const registered = async (date: string): Promise<unknown[]> => ((await dayOf(date)).duplicatedInstances ?? []).map(entry => entry.instanceId);
  const listed = async (date: string, taskId: string): Promise<unknown[]> =>
    (await box.list(date)).filter(row => row.taskId === taskId && row.isDuplicate === true).map(row => `${String(row.instanceId)} ${String(row.state)}`);
  const timers = async (): Promise<unknown[]> => (await box.readJson<Row[]>(RUNNING)).map(timer => timer.instanceId);

  describe.each([['a task', TASK], ['a routine', ROUTINE]])('%s', (_kind, taskId) => {
    it.each([
      ['tomorrow', '2026-02-27'],
      ['yesterday', '2026-02-25'],
      ['the next month', '2026-03-02'],
    ])('to %s leaves a running and a done duplicate on their day, and takes along one that has not run', async (_to, to) => {
      const running = await ran(taskId, 'running');
      const done = await ran(taskId, 'done');
      const idle = await duplicate(taskId);

      await move(taskId, DAY, to);

      expect((await listed(DAY, taskId)).sort()).toEqual([`${running} running`, `${done} done`].sort());
      expect(await listed(to, taskId)).toEqual([`${idle} idle`]);
      expect([await registered(DAY), await registered(to)]).toEqual([[running, done], [idle]]);
    });

    it('and back again has each duplicate once on the day it started from', async () => {
      const ids = [await ran(taskId, 'running'), await ran(taskId, 'done'), await duplicate(taskId)];

      await move(taskId, DAY, '2026-02-27');
      await move(taskId, '2026-02-27', DAY);

      expect((await registered(DAY)).sort()).toEqual(ids.sort());
      expect(await registered('2026-02-27')).toEqual([]);
    });

    it('does not let tco reset take the duplicate\'s time for the task\'s', async () => {
      const running = await ran(taskId, 'running');
      await move(taskId, DAY, '2026-02-27');

      const reset = await box.reset(taskId, TODAY, { date: DAY });

      expect(reset).toMatchObject({ exitCode: 1, body: { code: 'ambiguous' } });
      expect(String(reset.body.error)).toContain(running);
      expect(await timers()).toEqual([running]);
      const stopped = await box.stop(taskId, TODAY, DAY, {}, running);
      expect(stopped.body).toMatchObject({ success: true, instanceId: running, date: DAY, durationSec: 7200 });
      expect((await box.log(DAY, TODAY)).body.executions).toMatchObject([{ instanceId: running, startTime: '10:00:00', stopTime: '12:00:00' }]);
    });
  });

  it.each(['running', 'done'] as const)('to yesterday lets the task start from there, though its duplicate is %s today', async state => {
    const id = await ran(TASK, state);
    await move(TASK, DAY, '2026-02-25');

    expect((await box.start(TASK, TODAY, '2026-02-25')).body).toMatchObject({ success: true, alreadyRunning: false, instanceId: `${TASK}::${DAY}` });

    expect(await timers()).toEqual(state === 'running' ? [id, `${TASK}::${DAY}`] : [`${TASK}::${DAY}`]);
  });

  describe('while the task runs too, which leaves it no row of its own that day', () => {
    const OWN = `${TASK}::${DAY}`;
    const rows = async (): Promise<unknown[]> => (await box.list(DAY)).filter(row => row.taskId === TASK)
      .map(row => [row.instanceId, row.state, row.isDuplicate, row.startTime]).sort();
    const startOwn = async (): Promise<void> => {
      expect((await box.start(TASK, at(DAY, '09:00:00'))).body).toMatchObject({ success: true, instanceId: OWN });
    };
    /** As the note is left by a tco move before LEV-750, which refuses to move it while it runs. */
    const planForTomorrow = async (): Promise<void> => {
      await box.write('TaskChute/Task/daily-task.md', (await box.readText('TaskChute/Task/daily-task.md')).replace(DAY, '2026-02-27'));
    };

    it('tells the task\'s timer from those of its two duplicates', async () => {
      await startOwn();
      const ids = [await ran(TASK, 'running'), await ran(TASK, 'running')];

      await planForTomorrow();

      expect(await rows()).toEqual([[OWN, 'running', false, '09:00:00'], ...ids.map(id => [id, 'running', true, '10:00:00'])].sort());
      expect((await box.reset(TASK, TODAY, { date: DAY })).body).toMatchObject({ success: true, resetInstances: [{ instanceId: OWN, was: 'running' }] });
      expect(await timers()).toEqual(ids);
    });

    it('keeps a timer without an instanceId off the row of the duplicate, whose reset would take both', async () => {
      await startOwn();
      const id = await ran(TASK, 'running');
      await box.writeJson(RUNNING, (await box.readJson<Row[]>(RUNNING)).map(({ instanceId, ...timer }) => (instanceId === OWN ? timer : { ...timer, instanceId })));
      await planForTomorrow();

      expect((await box.reset(TASK, TODAY, { date: DAY, instance: id })).body).toMatchObject({ success: true, was: 'running' });

      expect((await box.readJson<Row[]>(RUNNING)).map(timer => timer.startTime)).toEqual([at(DAY, '09:00:00').toISOString()]);
    });

    it('shows its timer on the row of a duplicate that does not run, as the plugin does', async () => {
      const id = await duplicate(TASK);
      await startOwn();
      await planForTomorrow();

      expect(await rows()).toEqual([[OWN, 'running', true, '09:00:00']]);
      expect(await registered(DAY)).toEqual([id]);
    });
  });

  it('takes along a duplicate that was put back to idle', async () => {
    const id = await ran(TASK, 'done');
    expect((await box.reset(TASK, at(DAY, '11:00:00'), { instance: id })).body).toMatchObject({ success: true, was: 'done' });

    await move(TASK, DAY, '2026-02-27');

    expect(await listed('2026-02-27', TASK)).toEqual([`${id} idle`]);
  });

  it('leaves the deletion of a duplicate that ran with it, and takes along that of one that did not', async () => {
    const done = await ran(TASK, 'done');
    const idle = await duplicate(TASK);
    const mark = (instanceId: string): Row => ({ instanceId, path: 'TaskChute/Task/daily-task.md', deletionType: 'temporary', deletedAt: 5, taskId: TASK });
    const state = await box.readJson<{ days: Record<string, Day> }>(`${LOG}/2026-02-state.json`);
    state.days[DAY].deletedInstances = [mark(done), mark(idle)];
    await box.writeJson(`${LOG}/2026-02-state.json`, state);

    await move(TASK, DAY, '2026-02-27');

    expect((await dayOf(DAY)).deletedInstances).toEqual([mark(done)]);
    expect((await dayOf('2026-02-27')).deletedInstances).toEqual([mark(idle)]);
  });

  it('leaves the duplicate of another task on its day when neither entry has an instanceId', async () => {
    const entry = (originalTaskId: string, name: string): Row => ({ originalTaskId, originalPath: `TaskChute/Task/${name}.md`, slotKey: 'none', timestamp: 1 });
    const [own, another] = [entry(TASK, 'daily-task'), entry(ROUTINE, 'routine-task')];
    await box.writeJson(`${LOG}/2026-02-state.json`, { days: { [DAY]: { duplicatedInstances: [own, another] } }, metadata: { version: '1.0' } });

    await move(TASK, DAY, '2026-02-27');

    expect((await dayOf(DAY)).duplicatedInstances).toEqual([another]);
    expect((await dayOf('2026-02-27')).duplicatedInstances).toEqual([own]);
  });

  describe('when tco cannot read whether a duplicate ran', () => {
    const SNAPSHOT = `${LOG}/2026-02-tasks.json`;
    const contents = async (): Promise<unknown> => [...await box.files()].map(([path, { content }]) => [path, content]);
    const moveToTomorrow = (...more: string[]): Promise<CommandRun> => cli(box, 'move', TASK, '--from', DAY, '--date', '2026-02-27', ...more);

    it.each([
      ['the execution log', SNAPSHOT, 'Execution log snapshot is broken', []],
      ['the timers', RUNNING, RUNNING, []],
      ['the execution log, under --dry-run', SNAPSHOT, 'Execution log snapshot is broken', ['--dry-run']],
      ['the timers, under --dry-run', RUNNING, RUNNING, ['--dry-run']],
    ])('writes neither a day nor the note: %s', async (_what, file, reason, more) => {
      await duplicate(TASK);
      await box.write(file, '{ "taskExecutions": ');
      const before = await contents();

      const moved = await moveToTomorrow(...more);

      expect(moved).toMatchObject({ exitCode: 1, body: { success: false, code: 'io_error' } });
      expect(String(moved.body.error)).toContain(reason);
      expect(await contents()).toEqual(before);
    });

    it('moves a task without duplicates as before', async () => {
      await box.write(SNAPSHOT, '{ "taskExecutions": ');

      expect((await moveToTomorrow()).body).toMatchObject({ success: true });
    });
  });
});
