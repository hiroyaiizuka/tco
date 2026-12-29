import fsp from 'node:fs/promises';
import { basename } from 'node:path';
import { ExecutionSandbox, LOG, at, type CommandRun } from './execution-sandbox';
import { RUNNING } from './pastDayStart';

const T = 'tc-task-daily-001';
const OTHER = 'tc-task-weekly-001';
const YESTERDAY = '2026-02-26';
const TODAY = '2026-02-27';

type Registered = Record<string, { duplicatedInstances?: Array<{ originalTaskId?: string }> }>;

/**
 * tco move as it was before LEV-721: it registered a duplicate that ran on the day moved to too, while its timer and its
 * run kept their day. It moved a running task too (LEV-750), so the timers are out of its sight. A vault such a tco wrote is still so.
 */
async function moveWithAll(box: ExecutionSandbox, taskId: string, from: string, to: string, now: Date): Promise<CommandRun> {
  const timers = await box.readText(RUNNING);
  await box.writeJson(RUNNING, []);
  const moved = await box.move(taskId, from, to, now);
  await box.write(RUNNING, timers);
  const pathOf = (date: string): string => `${LOG}/${date.slice(0, 7)}-state.json`;
  const daysOf = async (date: string): Promise<{ days: Registered }> => box.readJson<{ days: Registered }>(pathOf(date));
  const source = await daysOf(from);
  const all = source.days[from].duplicatedInstances ?? [];
  const left = all.filter(entry => entry.originalTaskId === taskId);
  source.days[from].duplicatedInstances = all.filter(entry => entry.originalTaskId !== taskId);
  await box.writeJson(pathOf(from), source);
  const target = await daysOf(to);
  target.days[to].duplicatedInstances = [...target.days[to].duplicatedInstances ?? [], ...left];
  await box.writeJson(pathOf(to), target);
  return moved;
}

describe('a duplicate that still runs since yesterday, of a task moved to today (LEV-569)', () => {
  const box = new ExecutionSandbox();
  let moved: string;

  beforeEach(async () => {
    await box.setUp();
    moved = String((await box.duplicate(T, at(YESTERDAY, '21:00:00'))).body.instanceId);
    await box.start(T, at(YESTERDAY, '22:00:00'), undefined, moved);
    await moveWithAll(box, T, YESTERDAY, TODAY, at(TODAY, '09:00:00'));
  });
  afterEach(() => box.tearDown());

  it('is not taken for the own timer of the task by tco start while another duplicate runs today', async () => {
    const second = String((await box.duplicate(T, at(TODAY, '09:10:00'))).body.instanceId);
    await box.start(T, at(TODAY, '09:20:00'), undefined, second);

    const started = await box.start(T, at(TODAY, '09:30:00'));

    expect(started.body).toMatchObject({ success: true, alreadyRunning: false, instanceId: `${T}::${TODAY}` });
    const timers = await box.readJson<Array<{ instanceId: string }>>(RUNNING);
    expect(timers.map(timer => timer.instanceId)).toEqual([moved, second, `${T}::${TODAY}`]);
  });

  it('is not named by tco stop as the task running yesterday while another task runs today', async () => {
    await box.start(OTHER, at(TODAY, '09:20:00'), YESTERDAY);

    const stopped = await box.stop(T, at(TODAY, '09:30:00'));

    expect(stopped).toEqual({ exitCode: 1, body: { success: false, code: 'conflict', error: `Task ${T} is not running on ${TODAY}.` } });
  });
});

/** The only timer is the moved duplicate's, so no other timer leads tco to the day the duplicate is registered on. */
describe('a duplicate that runs while its task is moved, with no other timer (LEV-594)', () => {
  const JANUARY = `${LOG}/2026-01-state.json`;
  const FEBRUARY = `${LOG}/2026-02-state.json`;
  const MARCH = `${LOG}/2026-03-state.json`;
  const LAST_OF_FEBRUARY = '2026-02-28';
  const FIRST_OF_MARCH = '2026-03-01';
  const EMPTY_MONTH = { days: {}, metadata: { version: '1.0', lastUpdated: '2026-01-01T00:00:00.000Z' } };
  const BROKEN = '[{"keep":"me"}]';
  const OBSIDIAN_ID = `TaskChute/Task/daily-task.md_${YESTERDAY}_1772064000000_abc123def`;
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

  /** Start a duplicate of T on `from` and, while it runs, move T to `to`. */
  async function movedWhileRunning(from: string, to: string): Promise<string> {
    if (from !== YESTERDAY) await box.move(T, YESTERDAY, from, at(from, '08:00:00'));
    const id = String((await box.duplicate(T, at(from, '08:10:00'))).body.instanceId);
    expect((await box.start(T, at(from, '08:20:00'), undefined, id)).body).toMatchObject({ success: true, alreadyRunning: false });
    expect((await moveWithAll(box, T, from, to, at(from, '08:30:00'))).body).toMatchObject({ success: true });
    return id;
  }

  const timerIds = async (): Promise<string[]> => (await box.readJson<Array<{ instanceId: string }>>(RUNNING)).map(timer => timer.instanceId);
  const onlyDuplicate = (day: string, id: string): unknown => ({
    exitCode: 1,
    body: { success: false, code: 'ambiguous', error: `Only a duplicate of ${T} is running on ${day}; pass --instance ${id}.` },
  });
  const started = (day: string): unknown => ({ success: true, alreadyRunning: false, instanceId: `${T}::${day}`, date: day });

  /** The months other than February whose state file a command reads, each as often as it reads it. */
  async function otherMonthsRead(run: () => Promise<unknown>): Promise<string[]> {
    const spy = jest.spyOn(fsp, 'readFile');
    spy.mockClear();
    await run();
    const files = spy.mock.calls.map(([path]) => basename(String(path)));
    spy.mockRestore();
    return files.filter(name => name.endsWith('-state.json') && name !== basename(FEBRUARY));
  }

  it.each([
    ['the next day', YESTERDAY, TODAY],
    ['the next month', LAST_OF_FEBRUARY, FIRST_OF_MARCH],
  ])('moved to %s, does not keep tco start from starting the task there', async (_label, from, to) => {
    const id = await movedWhileRunning(from, to);

    expect((await box.start(T, at(to, '09:00:00'))).body).toMatchObject(started(to) as object);

    expect(await timerIds()).toEqual([id, `${T}::${to}`]);
  });

  it.each([
    ['yesterday, moved to today', YESTERDAY, TODAY, TODAY],
    ['today, moved to tomorrow', TODAY, LAST_OF_FEBRUARY, TODAY],
    ['today, moved to yesterday', TODAY, YESTERDAY, TODAY],
    ['the last of a month, moved to the next one', LAST_OF_FEBRUARY, FIRST_OF_MARCH, FIRST_OF_MARCH],
  ])('started %s, is named by tco stop and tco comment, and stopped only by its instanceId', async (_label, from, to, now) => {
    const id = await movedWhileRunning(from, to);
    const timers = await box.readText(RUNNING);

    expect(await box.stop(T, at(now, '09:00:00'), from)).toEqual(onlyDuplicate(from, id));
    expect(await box.comment(T, 'half way', at(now, '09:00:00'), from)).toEqual(onlyDuplicate(from, id));
    expect(await box.readText(RUNNING)).toBe(timers);

    expect((await box.stop(T, at(now, '09:10:00'), from, {}, id)).body).toMatchObject({ success: true, instanceId: id, date: from });
    expect(await timerIds()).toEqual([]);
  });

  it('is told from the task when it was moved twice', async () => {
    const id = await movedWhileRunning(YESTERDAY, TODAY);
    await moveWithAll(box, T, TODAY, FIRST_OF_MARCH, at(TODAY, '08:40:00'));

    expect(await box.stop(T, at(TODAY, '09:00:00'), YESTERDAY)).toEqual(onlyDuplicate(YESTERDAY, id));
  });

  it('is told from the task all the same when more than one month registers it, and when a month that does not is broken', async () => {
    const id = await movedWhileRunning(LAST_OF_FEBRUARY, FIRST_OF_MARCH);
    const march = await box.readJson<{ days: Record<string, unknown> }>(MARCH);
    await box.writeJson(`${LOG}/2026-04-state.json`, { ...march, days: { '2026-04-01': march.days[FIRST_OF_MARCH] } });
    await box.write(JANUARY, BROKEN);

    expect(await box.stop(T, at(FIRST_OF_MARCH, '09:00:00'), LAST_OF_FEBRUARY)).toEqual(onlyDuplicate(LAST_OF_FEBRUARY, id));
    expect((await box.start(T, at(FIRST_OF_MARCH, '09:00:00'))).body).toMatchObject(started(FIRST_OF_MARCH) as object);

    expect(await box.readText(JANUARY)).toBe(BROKEN);
  });

  it('is registered on its own day again once its task is moved back there', async () => {
    const id = await movedWhileRunning(LAST_OF_FEBRUARY, FIRST_OF_MARCH);

    await box.move(T, FIRST_OF_MARCH, LAST_OF_FEBRUARY, at(FIRST_OF_MARCH, '09:00:00'));

    expect((await box.list(LAST_OF_FEBRUARY)).filter(row => row.instanceId === id)).toMatchObject([{ state: 'running', isDuplicate: true }]);
    expect((await box.list(FIRST_OF_MARCH)).filter(row => row.instanceId === id)).toEqual([]);
  });

  describe('tco reset', () => {
    const NOW = at(FIRST_OF_MARCH, '09:00:00');
    const contents = async (): Promise<unknown> => [...await box.files()].map(([path, { content }]) => [path, content]);
    const reset = (date: string, instance?: string): Promise<CommandRun> => box.reset(T, NOW, { date, instance });
    /** T's own timer as Obsidian starts one more run of a task: its instanceId looks like a duplicate's. */
    const startInObsidian = async (instanceId: string | number): Promise<void> => box.writeJson(RUNNING, [...box.exists(RUNNING) ? await box.readJson<unknown[]>(RUNNING) : [], {
      date: YESTERDAY, taskTitle: 'daily-task', taskPath: 'TaskChute/Task/daily-task.md',
      startTime: at(YESTERDAY, '22:00:00').toISOString(), slotKey: '16:00-0:00', instanceId, taskId: T,
    }]);

    it.each([
      ['the next day', YESTERDAY, TODAY],
      ['the next month', LAST_OF_FEBRUARY, FIRST_OF_MARCH],
    ])('asks for --instance when only a duplicate runs, its task moved to %s', async (_label, from, to) => {
      const id = await movedWhileRunning(from, to);
      const before = await contents();

      const refused = await reset(from);

      expect(refused).toMatchObject({ exitCode: 1, body: { code: 'ambiguous' } });
      expect(String(refused.body.error)).toBe(`Only duplicates of ${T} ran on ${from}; pass --instance with one of them. Instances: ${id} (running since 08:20:00).`);
      expect(await contents()).toEqual(before);
      expect((await reset(from, id)).body).toMatchObject({ success: true, was: 'running', instanceId: id });
    });

    it('asks for --instance when only a duplicate is done, and keeps its run', async () => {
      const id = await movedWhileRunning(YESTERDAY, TODAY);
      await box.stop(T, at(YESTERDAY, '09:00:00'), YESTERDAY, {}, id);

      expect(await reset(YESTERDAY)).toMatchObject({ exitCode: 1, body: { code: 'ambiguous' } });

      expect((await box.log(YESTERDAY, NOW)).body.executions).toMatchObject([{ instanceId: id }]);
    });

    it('puts back the task\'s own run started in Obsidian, and not the duplicate\'s', async () => {
      const id = await movedWhileRunning(YESTERDAY, TODAY);
      await startInObsidian(OBSIDIAN_ID);

      expect((await reset(YESTERDAY)).body).toMatchObject({ success: true, resetInstances: [{ instanceId: OBSIDIAN_ID, was: 'running' }] });

      expect(await timerIds()).toEqual([id]);
    });

    it.each([
      ['is not a state file', BROKEN],
      ['is cut off', '{ "days": '],
    ])('writes nothing while a month that may register the duplicate %s', async (_label, broken) => {
      const id = await movedWhileRunning(LAST_OF_FEBRUARY, FIRST_OF_MARCH);
      await box.write(MARCH, broken);
      const before = await contents();

      const refused = await reset(LAST_OF_FEBRUARY);

      expect(refused).toMatchObject({ exitCode: 1, body: { code: 'io_error' } });
      expect(String(refused.body.error)).toContain(MARCH);
      expect(String(refused.body.error)).toMatch(/[^.]\. Pass --instance with the one to reset\./u);
      expect(String(refused.body.error)).toContain(`Instances: ${id} (running since 08:20:00).`);
      expect(await contents()).toEqual(before);
      expect((await reset(LAST_OF_FEBRUARY, id)).body).toMatchObject({ success: true, was: 'running' });
    });

    it.each([
      ['by tco', () => box.start(T, at(YESTERDAY, '22:00:00'))],
      ['in Obsidian, on the row it had', () => startInObsidian(`TaskChute/Task/daily-task.md_${YESTERDAY}_base`)],
      ['in Obsidian, on the row of the day before', () => startInObsidian('TaskChute/Task/daily-task.md_2026-02-25_base')],
      ['with a number for an instanceId, which --instance cannot name', () => startInObsidian(5)],
    ])('reads no other month for the task\'s own run started %s', async (_label, start) => {
      await box.write(JANUARY, BROKEN);
      await start();

      expect(await otherMonthsRead(async () => {
        expect((await reset(YESTERDAY)).body).toMatchObject({ success: true, was: 'running' });
      })).toEqual([]);
    });

    it.each([
      ['of a time and a random part', OBSIDIAN_ID],
      ['that ends in _base with no day', 'TaskChute/Task/daily-task.md_base'],
      ['of the task with no day', `${T}::someday`],
    ])('is refused for a run with an instanceId %s, which may be a duplicate\'s, while a month cannot be read', async (_label, id) => {
      await box.write(JANUARY, BROKEN);
      await startInObsidian(id);

      expect(await reset(YESTERDAY)).toMatchObject({ exitCode: 1, body: { code: 'io_error' } });

      expect(await timerIds()).toEqual([id]);
    });

    const PATH = 'TaskChute/Task/daily-task.md';
    describe.each([
      { whose: 'the task\'s, by tco', idOf: (day: string) => `${T}::${day}`, kind: 'own' },
      { whose: 'the task\'s, by Obsidian', idOf: (day: string) => `${PATH}_${day}_base`, kind: 'own' },
      { whose: 'the task\'s, by Obsidian while a run has that id', idOf: (day: string) => `${PATH}_${day}_base2`, kind: 'own' },
      { whose: 'the same, while two have', idOf: (day: string) => `${PATH}_${day}_base22`, kind: 'own' },
      { whose: 'a duplicate\'s, by tco', idOf: (day: string) => `${T}_${day}_dup-mm2n0bk0-4c15d13b`, kind: 'duplicate' },
      { whose: 'a duplicate\'s, by Obsidian', idOf: (day: string) => `${PATH}_${day}_1772064000000_abc123def`, kind: 'duplicate' },
      { whose: 'a reused note\'s duplicate\'s, by Obsidian', idOf: () => '3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b', kind: 'duplicate' },
      { whose: 'the same, where there is no randomUUID', idOf: (day: string) => `reuse-daily-task-${day}-abc12345`, kind: 'duplicate' },
      { whose: 'another task\'s that is not on the list, by tco', idOf: (day: string) => `tc-task-gone-001::${day}`, kind: 'unknown' },
    ] as const)('a timer with an id like $whose', ({ idOf, kind }) => {
      it.each([
        ['that day', YESTERDAY, true],
        ['the day before', '2026-02-25', true],
        ['that day', YESTERDAY, false],
        ['the day before', '2026-02-25', false],
      ])('of %s (%s), with every month readable: %s', async (_label, day, isReadable) => {
        const id = idOf(day);
        const duplicatedInstances = kind === 'duplicate' ? [{ instanceId: id, originalPath: PATH, originalTaskId: T, slotKey: 'none' }] : [];
        await box.writeJson(MARCH, { ...EMPTY_MONTH, days: { [FIRST_OF_MARCH]: { duplicatedInstances } } });
        if (!isReadable) await box.write(MARCH, BROKEN);
        await startInObsidian(id);

        const { body } = await reset(YESTERDAY);

        const refused = isReadable ? { own: undefined, duplicate: 'ambiguous', unknown: undefined } : { own: undefined, duplicate: 'io_error', unknown: 'io_error' };
        expect([body.success, body.code]).toEqual([refused[kind] === undefined, refused[kind]]);
        expect(await timerIds()).toEqual(refused[kind] === undefined ? [] : [id]);
      });
    });
  });

  describe('what stays as it was', () => {
    /** T's own timer as Obsidian starts it. */
    const startInObsidian = (taskId: string | undefined): Promise<void> => box.writeJson(RUNNING, [{
      date: YESTERDAY, taskTitle: 'daily-task', taskPath: 'TaskChute/Task/daily-task.md',
      startTime: at(YESTERDAY, '22:00:00').toISOString(), slotKey: '16:00-0:00', instanceId: OBSIDIAN_ID, taskId,
    }]);

    it('a duplicate that was not moved', async () => {
      const id = String((await box.duplicate(T, at(YESTERDAY, '08:10:00'))).body.instanceId);
      await box.start(T, at(YESTERDAY, '08:20:00'), undefined, id);

      expect(await box.stop(T, at(YESTERDAY, '09:00:00'))).toEqual(onlyDuplicate(YESTERDAY, id));
      expect((await box.start(T, at(YESTERDAY, '09:00:00'))).body).toMatchObject(started(YESTERDAY) as object);
    });

    it('a duplicate moved before it ran', async () => {
      await box.duplicate(T, at(YESTERDAY, '08:10:00'));
      await box.move(T, YESTERDAY, TODAY, at(YESTERDAY, '08:30:00'));

      expect(await box.stop(T, at(TODAY, '09:00:00'), YESTERDAY))
        .toEqual({ exitCode: 1, body: { success: false, code: 'conflict', error: `Task ${T} is not running on ${YESTERDAY}.` } });
      expect((await box.start(T, at(TODAY, '09:00:00'))).body).toMatchObject(started(TODAY) as object);
    });

    it('the task\'s own timer, moved while it and a duplicate run', async () => {
      const id = String((await box.duplicate(T, at(YESTERDAY, '08:10:00'))).body.instanceId);
      await box.start(T, at(YESTERDAY, '08:20:00'), undefined, id);
      await box.start(T, at(YESTERDAY, '08:25:00'));
      await moveWithAll(box, T, YESTERDAY, TODAY, at(YESTERDAY, '08:30:00'));

      expect((await box.start(T, at(TODAY, '09:00:00'))).body)
        .toMatchObject({ success: true, alreadyRunning: true, instanceId: `${T}::${YESTERDAY}` });
      expect((await box.stop(T, at(TODAY, '09:00:00'), YESTERDAY)).body).toMatchObject({ success: true, instanceId: `${T}::${YESTERDAY}` });
      expect(await timerIds()).toEqual([id]);
    });

    it.each([
      ['with a taskId', T, EMPTY_MONTH],
      ['without a taskId', undefined, EMPTY_MONTH],
      ['with a taskId, and another month broken', T, [{ keep: 'me' }]],
    ])('the task\'s own timer started in Obsidian, %s', async (_label, taskId, january) => {
      await startInObsidian(taskId);
      await box.writeJson(JANUARY, january);

      expect((await box.start(T, at(YESTERDAY, '23:00:00'))).body).toMatchObject(taskId
        ? { success: true, alreadyRunning: true, instanceId: OBSIDIAN_ID }
        : { success: false, code: 'conflict' });
      expect((await box.stop(T, at(YESTERDAY, '23:10:00'))).body).toMatchObject({ success: true, instanceId: OBSIDIAN_ID });
    });

    it('a month of the timer\'s own day that cannot be read stops tco start and tco stop', async () => {
      await movedWhileRunning(LAST_OF_FEBRUARY, FIRST_OF_MARCH);
      await box.write(FEBRUARY, BROKEN);
      const before = await box.files();

      for (const run of [await box.start(T, at(FIRST_OF_MARCH, '09:00:00')), await box.stop(T, at(FIRST_OF_MARCH, '09:00:00'), LAST_OF_FEBRUARY)]) {
        expect(run).toMatchObject({ exitCode: 1, body: { success: false, code: 'io_error' } });
        expect(String(run.body.error)).toContain(FEBRUARY);
      }
      expect(await box.files()).toEqual(before);
    });

    it('the other months\' state files are read for a timer only its registration tells from a duplicate\'s, and once', async () => {
      await box.writeJson(JANUARY, EMPTY_MONTH);
      await box.writeJson(MARCH, EMPTY_MONTH);
      const id = String((await box.duplicate(T, at(YESTERDAY, '08:10:00'))).body.instanceId);

      expect(await otherMonthsRead(() => box.start(T, at(YESTERDAY, '08:20:00'), undefined, id))).toEqual([]);
      expect(await otherMonthsRead(() => box.stop(T, at(YESTERDAY, '08:21:00')))).toEqual([]);
      expect(await otherMonthsRead(() => box.start(T, at(YESTERDAY, '08:22:00')))).toEqual([]);
      expect(await otherMonthsRead(() => box.start(T, at(YESTERDAY, '08:23:00')))).toEqual([]);
      expect(await otherMonthsRead(() => box.stop(T, at(YESTERDAY, '08:24:00')))).toEqual([]);

      await startInObsidian(T);
      const months = await otherMonthsRead(() => box.stop(T, at(YESTERDAY, '23:00:00')));
      expect(months.sort()).toEqual([basename(JANUARY), basename(MARCH)]);
    });
  });
});
