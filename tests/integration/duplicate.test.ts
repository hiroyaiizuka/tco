import { ExecutionSandbox, LOG, at } from './execution-sandbox';

const DAILY = 'tc-task-daily-001';
const DAILY_PATH = 'TaskChute/Task/daily-task.md';
const REMINDER = 'tc-task-reminder-001';
const DAY = '2026-02-26';
const SLOT = '8:00-12:00';
const RUNNING = `${LOG}/running-task.json`;
const STATE = `${LOG}/2026-02-state.json`;
const DUP_ID = new RegExp(`^${DAILY}_${DAY}_dup-[0-9a-z]+-[0-9a-f]{8}$`);

type Day = Record<string, unknown> & {
  duplicatedInstances: Array<Record<string, unknown>>;
  orders: Record<string, number>;
  ordersMeta?: Record<string, { order: number; updatedAt: number }>;
};
type Month = { days: Record<string, Day> } & Record<string, unknown>;

describe('tco duplicate', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

  const day = async (): Promise<Day> => (await box.readJson<Month>(STATE)).days[DAY];
  const editDay = async (edit: (day: Day, month: Month) => void): Promise<void> => {
    const month = await box.readJson<Month>(STATE);
    edit(month.days[DAY], month);
    await box.writeJson(STATE, month);
  };
  const rowsOf = async (taskId: string) => (await box.list(DAY)).filter(row => row.taskId === taskId);

  it('adds one duplicatedInstances entry with the keys the plugin writes', async () => {
    const now = at(DAY, '10:00:00');

    const run = await box.duplicate(DAILY, now);

    expect(run.exitCode).toBeUndefined();
    const instanceId = run.body.instanceId as string;
    expect(instanceId).toMatch(DUP_ID);
    expect(run.body).toEqual({
      success: true,
      action: 'duplicate',
      taskId: DAILY,
      title: 'daily-task',
      instanceId,
      sourceInstanceId: `${DAILY}::${DAY}`,
      date: DAY,
      slotKey: SLOT,
      scheduledTime: '09:00',
    });
    const [entry] = (await day()).duplicatedInstances;
    expect(entry).toEqual({
      instanceId,
      originalPath: DAILY_PATH,
      slotKey: SLOT,
      originalSlotKey: SLOT,
      timestamp: now.getTime(),
      createdMillis: now.getTime(),
      originalTaskId: DAILY,
    });
    // TaskMutationService.duplicateInstance pushes the keys in this order.
    expect(Object.keys(entry)).toEqual(
      ['instanceId', 'originalPath', 'slotKey', 'originalSlotKey', 'timestamp', 'createdMillis', 'originalTaskId'],
    );
  });

  it('gives every duplicate its own instanceId', async () => {
    const first = await box.duplicate(DAILY, at(DAY, '10:00:00'));
    const second = await box.duplicate(DAILY, at(DAY, '10:00:00'));

    expect(first.body.instanceId).not.toEqual(second.body.instanceId);
    expect((await day()).duplicatedInstances).toHaveLength(2);
  });

  it('orders the duplicate right after its source, as assignDuplicateOrder does', async () => {
    await editDay(d => {
      (d.slotOverrides as Record<string, string>)[REMINDER] = SLOT;
      d.orders[`${REMINDER}::${SLOT}`] = 10;
    });
    const now = at(DAY, '10:00:00');

    const run = await box.duplicate(DAILY, now);

    const key = `${String(run.body.instanceId)}::${SLOT}`;
    const state = await day();
    // calculateSimpleOrder between the source (2) and the next idle row of the slot (10).
    expect(state.orders[key]).toBe(6);
    expect(state.ordersMeta).toEqual({ [key]: { order: 6, updatedAt: now.getTime() } });
    expect(state.orders[`${DAILY}::${SLOT}`]).toBe(2);
    const slotRows = (await box.list(DAY)).filter(row => row.slotKey === SLOT);
    expect(slotRows.map(row => [row.taskId, row.isDuplicate])).toEqual([
      [DAILY, false], [DAILY, true], [REMINDER, false], ['tc-task-routine-001', false],
    ]);
  });

  it('saves the source\'s order too when it has none, so the pair stays together', async () => {
    await editDay(d => {
      d.orders = {};
    });

    const run = await box.duplicate(DAILY, at(DAY, '10:00:00'));

    // ensureOrdersForSlot numbers the scheduled idle rows of the slot by time (routine 08:00, daily 09:00); the duplicate follows daily.
    expect((await day()).orders).toEqual({
      [`${DAILY}::${SLOT}`]: 200,
      [`${String(run.body.instanceId)}::${SLOT}`]: 300,
    });
  });

  it('places a duplicate of a done task after the done rows of its slot', async () => {
    await box.start(DAILY, at(DAY, '09:00:00'));
    await box.stop(DAILY, at(DAY, '09:30:00'));

    const run = await box.duplicate(DAILY, at(DAY, '10:00:00'));

    expect(run.body.sourceInstanceId).toBe(`${DAILY}::${DAY}`);
    // Done rows are always renumbered 100, 200, ... by start; the source is the only one.
    expect((await day()).orders[`${String(run.body.instanceId)}::${SLOT}`]).toBe(200);
  });

  it('keeps the other entries and the keys tco does not know', async () => {
    const other = { instanceId: 'plugin-dup', originalPath: 'TaskChute/Task/reminder-task.md', slotKey: '12:00-16:00', note: 'kept' };
    await editDay((d, month) => {
      d.duplicatedInstances.push(other);
      d.recipeProgress = { r: 1 };
      d.futureKey = { nested: true };
      month.futureTopLevel = 'kept';
    });

    await box.duplicate(DAILY, at(DAY, '10:00:00'));

    const month = await box.readJson<Month>(STATE);
    const state = month.days[DAY];
    expect(state.duplicatedInstances[0]).toEqual(other);
    expect(state.duplicatedInstances).toHaveLength(2);
    expect(state.recipeProgress).toEqual({ r: 1 });
    expect(state.futureKey).toEqual({ nested: true });
    expect(month.futureTopLevel).toBe('kept');
    expect(state.orders).toMatchObject({ [`${DAILY}::${SLOT}`]: 2, 'tc-task-reminder-001::12:00-16:00': 4 });
  });

  it('gives the duplicate its own time with --time, and the slot of that time', async () => {
    const run = await box.duplicate(DAILY, at(DAY, '10:00:00'), { time: '13:30' });

    expect(run.body).toMatchObject({ slotKey: '12:00-16:00', scheduledTime: '13:30' });
    expect((await day()).duplicatedInstances[0]).toMatchObject({
      slotKey: '12:00-16:00', originalSlotKey: SLOT, scheduledTime: '13:30',
    });
    const rows = await rowsOf(DAILY);
    expect(rows.map(row => [row.scheduledTime, row.slotKey, row.isDuplicate])).toEqual(
      expect.arrayContaining([['09:00', SLOT, false], ['13:30', '12:00-16:00', true]]),
    );
  });

  it('puts the duplicate in --slot, over the slot of --time', async () => {
    const run = await box.duplicate(DAILY, at(DAY, '10:00:00'), { time: '13:30', slot: '16:00-0:00' });

    expect(run.body.slotKey).toBe('16:00-0:00');
    expect((await day()).duplicatedInstances[0].slotKey).toBe('16:00-0:00');
  });

  it.each([
    [{ slot: 'morning' }, 'Invalid slot key'],
    [{ time: '25:00' }, 'Invalid time'],
  ])('refuses %j and writes nothing', async (options, message) => {
    const before = await box.readText(STATE);

    const run = await box.duplicate(DAILY, at(DAY, '10:00:00'), options);

    expect(run.exitCode).toBe(1);
    expect(String(run.body.error)).toContain(message);
    expect(await box.readText(STATE)).toBe(before);
  });

  it('exits 1 when the task is not on the list that day', async () => {
    const before = await box.readText(STATE);

    const notListed = await box.duplicate('tc-task-morning-9', at(DAY, '10:00:00'));
    const missing = await box.duplicate('tc-task-nope', at(DAY, '10:00:00'));

    expect(notListed).toMatchObject({ exitCode: 1, body: { success: false } });
    expect(String(notListed.body.error)).toContain(`is not on the list for ${DAY}`);
    expect(String(missing.body.error)).toBe('Task not found: tc-task-nope');
    expect(await box.readText(STATE)).toBe(before);
  });

  it('copies a duplicate\'s note, task and times when only duplicates are listed', async () => {
    await editDay(d => {
      d.duplicatedInstances.push({
        instanceId: 'plugin-dup', originalPath: DAILY_PATH, originalTaskId: DAILY, slotKey: '12:00-16:00',
        originalSlotKey: SLOT, scheduledTime: '13:00', reminderTime: '12:55', createdMillis: 1, timestamp: 1,
      });
    });
    await box.start(DAILY, at(DAY, '13:00:00'), undefined, 'plugin-dup');
    await box.stop(DAILY, at(DAY, '13:20:00'), undefined, {}, 'plugin-dup');
    // The task's own row stays to do beside the run of a duplicate (LEV-747), until it is deleted for the day.
    await box.delete(DAILY, DAY);

    const run = await box.duplicate(DAILY, at(DAY, '14:00:00'));

    expect(run.body.sourceInstanceId).toBe('plugin-dup');
    expect((await day()).duplicatedInstances[1]).toMatchObject({
      originalPath: DAILY_PATH, originalTaskId: DAILY, slotKey: '12:00-16:00', originalSlotKey: '12:00-16:00',
      scheduledTime: '13:00', reminderTime: '12:55',
    });
  });

  describe('list and show', () => {
    it('lists the duplicate with isDuplicate, next to its source', async () => {
      const run = await box.duplicate(DAILY, at(DAY, '10:00:00'));

      const rows = await rowsOf(DAILY);
      expect(rows.map(row => [row.instanceId, row.state, row.isDuplicate])).toEqual([
        [`${DAILY}::${DAY}`, 'idle', false],
        [run.body.instanceId, 'idle', true],
      ]);
      const shown = await box.show(DAILY, at(DAY, '10:00:00'), DAY);
      expect((shown.body.instances as Array<Record<string, unknown>>).map(row => row.isDuplicate)).toEqual([false, true]);
    });

    it('keeps the duplicate right after its source when another slot has smaller orders', async () => {
      await editDay(d => {
        d.orders = { [`${DAILY}::${SLOT}`]: 500, [`${REMINDER}::12:00-16:00`]: 520 };
      });

      const dupId = (await box.duplicate(DAILY, at(DAY, '10:00:00'))).body.instanceId as string;

      const ids = (await box.list(DAY)).map(row => row.instanceId);
      expect(ids.indexOf(dupId)).toBe(ids.indexOf(`${DAILY}::${DAY}`) + 1);
    });

    it('keeps the task and its other duplicates when Obsidian deletes one duplicate', async () => {
      const first = (await box.duplicate(DAILY, at(DAY, '10:00:00'))).body.instanceId as string;
      const second = (await box.duplicate(DAILY, at(DAY, '10:01:00'))).body.instanceId as string;
      // TaskMutationService.deleteInstance: a temporary entry naming the duplicate, and its record removed.
      await editDay(d => {
        d.deletedInstances = [{ instanceId: first, path: DAILY_PATH, deletionType: 'temporary', timestamp: 5, deletedAt: 5, taskId: DAILY }];
        d.duplicatedInstances = d.duplicatedInstances.filter(entry => entry.instanceId !== first);
      });

      expect((await rowsOf(DAILY)).map(row => [row.instanceId, row.isDuplicate])).toEqual([
        [`${DAILY}::${DAY}`, false], [second, true],
      ]);
    });

    it('leaves a duplicate Obsidian deleted alone when the task is restored', async () => {
      const dupId = (await box.duplicate(DAILY, at(DAY, '10:00:00'))).body.instanceId as string;
      await editDay(d => {
        d.deletedInstances = [{ instanceId: dupId, path: DAILY_PATH, deletionType: 'temporary', deletedAt: 5, taskId: DAILY }];
      });

      const run = await box.restore(DAILY, at(DAY, '11:00:00'));

      expect(run.body).toMatchObject({ success: true, restored: { deletedInstances: 0 } });
      expect(((await day()).deletedInstances as Array<{ restoredAt?: number }>)[0].restoredAt).toBeUndefined();
      expect((await rowsOf(DAILY)).map(row => row.isDuplicate)).toEqual([false]);
    });

    it('says a deleted duplicate is not brought back by restore, and move leaves its deletion alone', async () => {
      const dupId = (await box.duplicate(DAILY, at(DAY, '10:00:00'))).body.instanceId as string;
      const tombstone = { instanceId: dupId, path: DAILY_PATH, deletionType: 'temporary', deletedAt: 5, taskId: DAILY };
      await editDay(d => {
        d.deletedInstances = [tombstone];
      });

      const reset = await box.reset(DAILY, at(DAY, '11:00:00'), { instance: dupId });
      const services = await box.services();
      await services.taskMutationService.moveToDate(DAILY, '2026-02-25', DAY);

      expect(String(reset.body.error)).toBe(`${dupId} of ${DAILY} is deleted on ${DAY}; nothing there to reset. tco restore brings back only the task's own row.`);
      expect((await day()).deletedInstances).toEqual([tombstone]);
    });

    it('refuses to reset a task Obsidian deleted for the day', async () => {
      await editDay(d => {
        d.deletedInstances = [{ instanceId: `${DAILY_PATH}_${DAY}_base`, path: DAILY_PATH, deletionType: 'temporary', deletedAt: 5, taskId: DAILY }];
      });

      const run = await box.reset(DAILY, at(DAY, '11:00:00'));

      expect(String(run.body.error)).toContain(`Task ${DAILY} is deleted on ${DAY}`);
    });

    it('hides a routine row Obsidian deleted for the day under its own instanceId', async () => {
      await editDay(d => {
        d.deletedInstances = [{
          instanceId: `TaskChute/Task/routine-task.md_${DAY}_base`, path: 'TaskChute/Task/routine-task.md',
          deletionType: 'temporary', deletedAt: 5, taskId: 'tc-task-routine-001',
        }];
      });

      expect(await rowsOf('tc-task-routine-001')).toEqual([]);
    });

    it('writes an order key whose part after the first "::" is the slot, which the plugin keeps', async () => {
      await box.duplicate(DAILY, at(DAY, '10:00:00'));

      // migrateDayStateSlotKeys / isOrderKeyCompatibleWithSections take the slot after the first "::".
      for (const key of Object.keys((await day()).orders)) {
        expect(['none', '0:00-8:00', '8:00-12:00', '12:00-16:00', '16:00-0:00']).toContain(key.slice(key.indexOf('::') + 2));
      }
    });

    it('lists a duplicate that ran as done even when its routine is hidden for the day', async () => {
      const ROUTINE = 'tc-task-routine-001';
      const dupId = (await box.duplicate(ROUTINE, at(DAY, '10:00:00'))).body.instanceId as string;
      await box.start(ROUTINE, at(DAY, '10:05:00'), undefined, dupId);
      await box.stop(ROUTINE, at(DAY, '10:25:00'), undefined, {}, dupId);
      await editDay(d => {
        d.hiddenRoutines = [{ path: 'TaskChute/Task/routine-task.md', instanceId: null, hiddenAt: at(DAY, '11:00:00').getTime() }];
      });

      // addDuplicatedInstances: the run's row comes back as done (ignorePathHidden), not as a new idle row.
      expect((await rowsOf(ROUTINE)).map(row => [row.instanceId, row.state, row.isDuplicate, row.startTime])).toEqual([
        [dupId, 'done', true, '10:05:00'],
      ]);
      const again = await box.start(ROUTINE, at(DAY, '11:30:00'), undefined, dupId);
      expect(String(again.body.error)).toContain('is already done');
    });
  });

  describe('--instance', () => {
    it('starts, comments on and stops the duplicate under its own instanceId', async () => {
      const dupId = (await box.duplicate(DAILY, at(DAY, '10:00:00'))).body.instanceId as string;

      const started = await box.start(DAILY, at(DAY, '10:05:00'), undefined, dupId);
      expect(started.body).toMatchObject({ success: true, instanceId: dupId, alreadyRunning: false });
      expect(await box.readJson(RUNNING)).toEqual([expect.objectContaining({
        instanceId: dupId, taskId: DAILY, taskPath: DAILY_PATH, taskTitle: 'daily-task',
      })]);
      expect((await rowsOf(DAILY)).map(row => [row.isDuplicate, row.state])).toEqual(
        expect.arrayContaining([[false, 'idle'], [true, 'running']]),
      );

      const commented = await box.comment(DAILY, 'second run', at(DAY, '10:10:00'), undefined, dupId);
      expect(commented.body).toMatchObject({ success: true, instanceId: dupId });
      expect((await day()).comments).toEqual([expect.objectContaining({ instanceId: dupId, text: 'second run' })]);

      const stopped = await box.stop(DAILY, at(DAY, '10:35:00'), undefined, {}, dupId);
      expect(stopped.body).toMatchObject({ success: true, instanceId: dupId, durationSec: 1800 });
      expect(await box.readJson(RUNNING)).toEqual([]);
      const deviceId = (await box.readTcorc()).deviceId as string;
      const [line] = (await box.readText(`${LOG}/inbox/${deviceId}/2026-02.jsonl`)).trimEnd().split('\n');
      expect(JSON.parse(line).payload).toMatchObject({ instanceId: dupId, taskId: DAILY, taskPath: DAILY_PATH });

      // The run is the duplicate's: the task's own row stays to do, as on the plugin's board (LEV-747).
      expect((await rowsOf(DAILY)).map(row => [row.instanceId, row.state, row.isDuplicate])).toEqual([
        [`${DAILY}::${DAY}`, 'idle', false],
        [dupId, 'done', true],
      ]);
    });

    it('starts the task\'s own row without --instance, even while its duplicate runs', async () => {
      const dupId = (await box.duplicate(DAILY, at(DAY, '10:00:00'))).body.instanceId as string;

      const duplicate = await box.start(DAILY, at(DAY, '10:05:00'), undefined, dupId);
      const own = await box.start(DAILY, at(DAY, '10:06:00'));
      const again = await box.start(DAILY, at(DAY, '10:07:00'));
      const duplicateAgain = await box.start(DAILY, at(DAY, '10:08:00'), undefined, dupId);

      expect(duplicate.body).toMatchObject({ instanceId: dupId, alreadyRunning: false });
      expect(own.body).toMatchObject({ instanceId: `${DAILY}::${DAY}`, alreadyRunning: false });
      expect(again.body).toMatchObject({ instanceId: `${DAILY}::${DAY}`, alreadyRunning: true });
      expect(duplicateAgain.body).toMatchObject({ instanceId: dupId, alreadyRunning: true });
      expect((await box.readJson<Array<{ instanceId: string }>>(RUNNING)).map(r => r.instanceId)).toEqual([dupId, `${DAILY}::${DAY}`]);
    });

    it('stops the task\'s own timer without --instance, and names the duplicate when only it runs', async () => {
      const dupId = (await box.duplicate(DAILY, at(DAY, '10:00:00'))).body.instanceId as string;
      await box.start(DAILY, at(DAY, '10:05:00'));
      await box.start(DAILY, at(DAY, '10:06:00'), undefined, dupId);

      const own = await box.stop(DAILY, at(DAY, '10:30:00'));
      const onlyDuplicate = await box.stop(DAILY, at(DAY, '10:31:00'));

      expect(own.body).toMatchObject({ success: true, instanceId: `${DAILY}::${DAY}` });
      expect(onlyDuplicate.exitCode).toBe(1);
      expect(String(onlyDuplicate.body.error)).toBe(`Only a duplicate of ${DAILY} is running on ${DAY}; pass --instance ${dupId}.`);
    });

    it('refuses a duplicate that is done, unknown, or of a past day', async () => {
      const dupId = (await box.duplicate(DAILY, at(DAY, '10:00:00'))).body.instanceId as string;
      await box.start(DAILY, at(DAY, '10:05:00'), undefined, dupId);
      await box.stop(DAILY, at(DAY, '10:35:00'), undefined, {}, dupId);

      const done = await box.start(DAILY, at(DAY, '11:00:00'), undefined, dupId);
      const unknown = await box.start(DAILY, at(DAY, '11:00:00'), undefined, `${DAILY}::${DAY}::dup-nope`);
      const notRunning = await box.stop(DAILY, at(DAY, '11:00:00'), undefined, {}, dupId);
      const later = (await box.duplicate(DAILY, at(DAY, '11:00:00'))).body.instanceId as string;
      const pastDay = await box.start(DAILY, at('2026-02-27', '09:00:00'), DAY, later);

      expect(String(done.body.error)).toContain(`${dupId} of ${DAILY} is already done on ${DAY}.`);
      expect(String(unknown.body.error)).toContain(`has no row ${DAILY}::${DAY}::dup-nope on ${DAY}`);
      expect(String(notRunning.body.error)).toBe(`${dupId} of ${DAILY} is not running on ${DAY}.`);
      expect(String(pastDay.body.error)).toContain('a duplicate starts on its own day only');
      expect([done, unknown, notRunning, pastDay].map(run => run.exitCode)).toEqual([1, 1, 1, 1]);
    });

    it('resets the task\'s own run without --instance, and asks for it when only a duplicate ran', async () => {
      const dupId = (await box.duplicate(DAILY, at(DAY, '10:00:00'))).body.instanceId as string;
      await box.start(DAILY, at(DAY, '10:05:00'), undefined, dupId);
      await box.stop(DAILY, at(DAY, '10:35:00'), undefined, {}, dupId);

      const own = await box.reset(DAILY, at(DAY, '11:00:00'));
      const named = await box.reset(DAILY, at(DAY, '11:01:00'), { instance: dupId });

      expect(own.exitCode).toBe(1);
      expect(String(own.body.error)).toContain(`Only duplicates of ${DAILY} ran on ${DAY}; pass --instance`);
      expect(named.body).toMatchObject({ success: true });
      expect((await rowsOf(DAILY)).map(row => [row.state, row.isDuplicate])).toEqual([['idle', false], ['idle', true]]);
    });

    it('refuses to reset a task deleted for the day even while its duplicate is listed', async () => {
      await box.duplicate(DAILY, at(DAY, '10:00:00'));
      await editDay(d => {
        d.deletedInstances = [{ instanceId: `${DAILY}::${DAY}`, path: DAILY_PATH, deletionType: 'temporary', deletedAt: 5, taskId: DAILY }];
      });

      const run = await box.reset(DAILY, at(DAY, '11:00:00'));

      expect(run.exitCode).toBe(1);
      expect(String(run.body.error)).toContain(`Task ${DAILY} is deleted on ${DAY}`);
    });

    it('names the day a duplicate\'s timer runs on when it started before midnight', async () => {
      const dupId = (await box.duplicate(DAILY, at(DAY, '10:00:00'))).body.instanceId as string;
      await box.start(DAILY, at(DAY, '23:50:00'), undefined, dupId);

      const run = await box.stop(DAILY, at('2026-02-27', '00:10:00'), undefined, {}, dupId);

      expect(String(run.body.error)).toBe(`${dupId} of ${DAILY} is not running on 2026-02-27; it is running on ${DAY}. Pass --date ${DAY}.`);
    });

    it('points a start of a done task at the duplicate already waiting', async () => {
      await box.start(DAILY, at(DAY, '09:00:00'));
      await box.stop(DAILY, at(DAY, '09:30:00'));
      const dupId = (await box.duplicate(DAILY, at(DAY, '10:00:00'))).body.instanceId as string;

      const run = await box.start(DAILY, at(DAY, '10:05:00'));

      expect(String(run.body.error)).toBe(
        `Task ${DAILY} is already done on ${DAY}. Start the duplicate waiting there: tco start ${DAILY} --instance ${dupId}`,
      );
    });

    it('still starts a task when another month\'s state file cannot be read', async () => {
      await box.writeJson(RUNNING, [{
        date: '2026-01-31', taskTitle: 'routine-task', taskPath: 'TaskChute/Task/routine-task.md',
        startTime: at('2026-01-31', '23:00:00').toISOString(), instanceId: 'tc-task-routine-001::2026-01-31', taskId: 'tc-task-routine-001',
      }]);
      await box.write(`${LOG}/2026-01-state.json`, '{ broken');

      const run = await box.start(DAILY, at(DAY, '10:00:00'));

      expect(run.body).toMatchObject({ success: true, instanceId: `${DAILY}::${DAY}`, alreadyRunning: false });
    });

    it('never acts on another task\'s timer named by --instance', async () => {
      await box.start(REMINDER, at(DAY, '10:00:00'));
      const reminderId = `${REMINDER}::${DAY}`;
      const before = await box.readText(RUNNING);

      const started = await box.start(DAILY, at(DAY, '10:05:00'), undefined, reminderId);
      const stopped = await box.stop(DAILY, at(DAY, '10:06:00'), undefined, {}, reminderId);
      const commented = await box.comment(DAILY, 'wrong task', at(DAY, '10:07:00'), undefined, reminderId);

      expect(String(started.body.error)).toContain(`has no row ${reminderId}`);
      expect(String(stopped.body.error)).toBe(`${reminderId} is not a timer of ${DAILY}.`);
      expect(String(commented.body.error)).toBe(`${reminderId} is not a timer of ${DAILY}.`);
      expect(await box.readText(RUNNING)).toBe(before);
      expect((await day()).comments).toBeUndefined();
    });

    it('starts a task left on a past day although its duplicate already ran today', async () => {
      const today = '2026-02-27';
      const dupId = (await box.duplicate(DAILY, at(DAY, '10:00:00'))).body.instanceId as string;
      // The duplicate is on the past day; move its entry to today, where it runs.
      await editDay((d, month) => {
        month.days[today] = { ...d, duplicatedInstances: d.duplicatedInstances.map(e => ({ ...e })), orders: {} };
        d.duplicatedInstances = [];
      });
      await box.start(DAILY, at(today, '09:00:00'), today, dupId);
      await box.stop(DAILY, at(today, '09:30:00'), today, {}, dupId);

      const run = await box.start(DAILY, at(today, '10:00:00'), DAY);

      expect(run.body).toMatchObject({ success: true, instanceId: `${DAILY}::${today}`, date: today });
    });
  });
});
