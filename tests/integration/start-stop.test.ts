import { chmod, unlink } from 'node:fs/promises';
import { ExecutionSandbox, LOG, at } from './execution-sandbox';
import { itUnlessRoot } from '../permissions';

const DAILY = 'tc-task-daily-001';
const DAILY_PATH = 'TaskChute/Task/daily-task.md';
const DAY = '2026-02-26';
const RUNNING = `${LOG}/running-task.json`;
const STATE = `${LOG}/2026-02-state.json`;

describe('tco start / stop', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

  describe('start', () => {
    it('adds a running-task.json record with exactly the plugin keys', async () => {
      const now = at(DAY, '09:05:07');

      const run = await box.start(DAILY, now);

      expect(run.exitCode).toBeUndefined();
      expect(run.body).toEqual({
        success: true,
        action: 'start',
        taskId: DAILY,
        title: 'daily-task',
        instanceId: `${DAILY}::${DAY}`,
        date: DAY,
        startTime: '09:05:07',
        slotKey: '8:00-12:00',
        alreadyRunning: false,
      });
      const records = await box.readJson<Array<Record<string, unknown>>>(RUNNING);
      expect(records).toEqual([{
        date: DAY,
        taskTitle: 'daily-task',
        taskPath: DAILY_PATH,
        startTime: now.toISOString(),
        slotKey: '8:00-12:00',
        instanceId: `${DAILY}::${DAY}`,
        isRoutine: false,
        taskId: DAILY,
      }]);
      expect(Object.keys(records[0])).toEqual(
        ['date', 'taskTitle', 'taskPath', 'startTime', 'slotKey', 'instanceId', 'isRoutine', 'taskId'],
      );
    });

    it('puts the timer in the current slot and keeps the planned one as originalSlotKey', async () => {
      await box.start(DAILY, at(DAY, '13:00:00'));

      const [record] = await box.readJson<Array<Record<string, unknown>>>(RUNNING);
      expect(record).toMatchObject({ slotKey: '12:00-16:00', originalSlotKey: '8:00-12:00' });
      expect(Object.keys(record)).toEqual(
        ['date', 'taskTitle', 'taskPath', 'startTime', 'slotKey', 'originalSlotKey', 'instanceId', 'isRoutine', 'taskId'],
      );
    });

    it('uses the DayState slot override as the planned slot', async () => {
      const state = await box.readJson<{ days: Record<string, { slotOverrides: Record<string, string> }> }>(STATE);
      state.days[DAY].slotOverrides[DAILY] = '16:00-0:00';
      await box.writeJson(STATE, state);

      await box.start(DAILY, at(DAY, '09:00:00'));

      const [record] = await box.readJson<Array<Record<string, unknown>>>(RUNNING);
      expect(record).toMatchObject({ slotKey: '8:00-12:00', originalSlotKey: '16:00-0:00' });
    });

    it('is idempotent: a second start reports alreadyRunning and adds nothing', async () => {
      const first = at(DAY, '09:05:07');
      await box.start(DAILY, first);

      const again = await box.start(DAILY, at(DAY, '09:10:00'));

      expect(again.exitCode).toBeUndefined();
      expect(again.body).toMatchObject({ success: true, alreadyRunning: true, startTime: '09:05:07' });
      expect(await box.readJson<unknown[]>(RUNNING)).toHaveLength(1);
      expect(first.getSeconds()).toBe(7);
    });

    it('a timer still running from before midnight counts as already running', async () => {
      await box.start(DAILY, at(DAY, '23:50:00'));
      await box.write(DAILY_PATH, (await box.readText(DAILY_PATH)).replace('2026-02-26', '2026-02-27'));

      const again = await box.start(DAILY, at('2026-02-27', '00:10:00'));

      expect(again.body).toMatchObject({ success: true, alreadyRunning: true, date: DAY, startTime: '23:50:00' });
      expect(await box.readJson<unknown[]>(RUNNING)).toHaveLength(1);
    });

    it('keeps records it does not own', async () => {
      const foreign = { date: '2026-02-25', taskTitle: 'other', taskPath: 'x.md', startTime: 'x', futureField: 1 };
      await box.writeJson(RUNNING, [foreign, { not: 'a record' }]);

      await box.start(DAILY, at(DAY, '09:00:00'));

      const records = await box.readJson<unknown[]>(RUNNING);
      expect(records.slice(0, 2)).toEqual([foreign, { not: 'a record' }]);
      expect(records).toHaveLength(3);
    });

    it('refuses a future date with exit 1 and writes nothing', async () => {
      const run = await box.start(DAILY, at(DAY, '09:00:00'), '2026-02-27');

      expect(run.exitCode).toBe(1);
      expect(run.body).toMatchObject({ success: false });
      expect(String(run.body.error)).toContain('future');
      expect(box.exists(RUNNING)).toBe(false);
    });

    it('starting a past day moves the task to today, as the plugin does', async () => {
      const now = at('2026-02-27', '10:00:00');

      const run = await box.start(DAILY, now, DAY);

      expect(run.body).toMatchObject({ success: true, date: '2026-02-27', instanceId: `${DAILY}::2026-02-27` });
      expect(await box.readText(DAILY_PATH)).toContain('target_date: \'2026-02-27\'');
      const [record] = await box.readJson<Array<Record<string, unknown>>>(RUNNING);
      expect(record).toMatchObject({ date: '2026-02-27', instanceId: `${DAILY}::2026-02-27` });
      expect((await box.list('2026-02-27')).find(task => task.taskId === DAILY)).toMatchObject({ state: 'running' });
      expect((await box.list(DAY)).find(task => task.taskId === DAILY)).toBeUndefined();
    });

    it('a past-day start does not add a second timer when today already has one from Obsidian', async () => {
      await box.write(DAILY_PATH, (await box.readText(DAILY_PATH)).replace('target_date: "2026-02-26"', 'isRoutine: true\nroutine_type: daily\nroutine_start: "2026-01-01"'));
      await box.writeJson(RUNNING, [{
        date: '2026-02-27', taskTitle: 'daily-task', taskPath: DAILY_PATH,
        startTime: at('2026-02-27', '09:00:00').toISOString(), slotKey: '8:00-12:00', instanceId: 'plugin-random-id',
      }]);

      const run = await box.start(DAILY, at('2026-02-27', '10:00:00'), DAY);

      expect(run.exitCode).toBeUndefined();
      expect(run.body).toMatchObject({ success: true, alreadyRunning: true, date: '2026-02-27', instanceId: 'plugin-random-id' });
      expect(await box.readJson<unknown[]>(RUNNING)).toHaveLength(1);
    });

    it('an Obsidian timer without taskId from before midnight counts as already running', async () => {
      await box.writeJson(RUNNING, [{
        date: DAY, taskTitle: 'daily-task', taskPath: DAILY_PATH,
        startTime: at(DAY, '23:50:00').toISOString(), slotKey: '16:00-0:00', instanceId: 'plugin-random-id',
      }]);
      await box.write(DAILY_PATH, (await box.readText(DAILY_PATH)).replace('2026-02-26', '2026-02-27'));

      const run = await box.start(DAILY, at('2026-02-27', '00:10:00'));

      expect(run.body).toMatchObject({ success: true, alreadyRunning: true, date: DAY, instanceId: 'plugin-random-id' });
      expect(await box.readJson<unknown[]>(RUNNING)).toHaveLength(1);
    });

    itUnlessRoot('leaves an unquoted YAML target_date as the same date when the timer cannot be written', async () => {
      await box.write(DAILY_PATH, (await box.readText(DAILY_PATH)).replace('target_date: "2026-02-26"', 'target_date: 2026-02-26'));
      await box.writeJson(RUNNING, []);
      await chmod(box.path(RUNNING), 0o444);

      const run = await box.start(DAILY, at('2026-02-27', '10:00:00'), DAY);

      await chmod(box.path(RUNNING), 0o644);
      expect(run.exitCode).toBe(1);
      expect(await box.readText(DAILY_PATH)).toMatch(/target_date: '?2026-02-26'?\n/);
    });

    itUnlessRoot('leaves target_date as it was when the timer cannot be written', async () => {
      const before = await box.readText(DAILY_PATH);
      await box.writeJson(RUNNING, []);
      await chmod(box.path(RUNNING), 0o444);

      const run = await box.start(DAILY, at('2026-02-27', '10:00:00'), DAY);

      await chmod(box.path(RUNNING), 0o644);
      expect(run.exitCode).toBe(1);
      expect(await box.readText(DAILY_PATH)).toContain('2026-02-26');
      expect(await box.readText(DAILY_PATH)).not.toContain('2026-02-27');
      expect(before).toContain('2026-02-26');
    });

    it('refuses a task that is not listed on that day', async () => {
      const run = await box.start(DAILY, at('2026-02-27', '09:00:00'));

      expect(run.exitCode).toBe(1);
      expect(String(run.body.error)).toContain('not on the list for 2026-02-27');
    });

    it('refuses a task that is already done that day', async () => {
      await box.start(DAILY, at(DAY, '09:00:00'));
      await box.stop(DAILY, at(DAY, '09:30:00'));

      const run = await box.start(DAILY, at(DAY, '10:00:00'));

      expect(run.exitCode).toBe(1);
      expect(String(run.body.error)).toContain('already done');
      expect(String(run.body.error)).toContain(`tco duplicate ${DAILY}\n  tco start ${DAILY} --instance <instanceId printed by duplicate>`);
    });
  });

  describe('stop', () => {
    it('removes the record and appends one delta line with exactly the plugin keys', async () => {
      await box.writeTcorc({ vaultPath: '/somewhere/else' });
      await box.start(DAILY, at(DAY, '09:05:07'));
      const now = at(DAY, '09:35:10');

      const run = await box.stop(DAILY, now);

      expect(run.exitCode).toBeUndefined();
      expect(run.body).toEqual({
        success: true,
        action: 'stop',
        taskId: DAILY,
        title: 'daily-task',
        instanceId: `${DAILY}::${DAY}`,
        date: DAY,
        startTime: '09:05:07',
        stopTime: '09:35:10',
        durationSec: 1803,
        actualMinutes: 30,
        executionComment: null,
        focusLevel: null,
        energyLevel: null,
      });
      expect(await box.readJson(RUNNING)).toEqual([]);

      const tcorc = await box.readTcorc();
      expect(tcorc.vaultPath).toBe('/somewhere/else');
      const deviceId = tcorc.deviceId as string;
      expect(deviceId).toMatch(/^tc-dev-tco-[0-9a-f-]{36}$/);

      const lines = (await box.readText(`${LOG}/inbox/${deviceId}/2026-02.jsonl`)).split('\n');
      expect(lines).toHaveLength(2);
      expect(lines[1]).toBe('');
      const delta = JSON.parse(lines[0]) as Record<string, unknown>;
      expect(Object.keys(delta)).toEqual(
        ['schemaVersion', 'op', 'entryId', 'deviceId', 'monthKey', 'dateKey', 'recordedAt', 'payload'],
      );
      expect(delta).toEqual({
        schemaVersion: 1,
        op: 'upsert',
        entryId: expect.stringMatching(new RegExp(`^${deviceId}:${now.getTime().toString(36)}:[0-9a-z]{8}$`)),
        deviceId,
        monthKey: '2026-02',
        dateKey: DAY,
        recordedAt: now.toISOString(),
        payload: {
          taskTitle: 'daily-task',
          taskPath: DAILY_PATH,
          taskId: DAILY,
          instanceId: `${DAILY}::${DAY}`,
          slotKey: '8:00-12:00',
          startTime: '09:05:07',
          stopTime: '09:35:10',
          durationSec: 1803,
          deviceId,
        },
      });
      expect(Object.keys(delta.payload as object)).toEqual(
        ['taskTitle', 'taskPath', 'taskId', 'instanceId', 'slotKey', 'startTime', 'stopTime', 'durationSec', 'deviceId'],
      );
      expect(box.exists(`${LOG}/2026-02-tasks.json`)).toBe(false);
    });

    it('reuses the deviceId in ~/.tcorc and appends after lines already there', async () => {
      await box.writeTcorc({ vaultPath: '/v', deviceId: 'tc-dev-tco-fixed' });
      const inbox = `${LOG}/inbox/tc-dev-tco-fixed/2026-02.jsonl`;
      await box.write(inbox, '{"existing":true}\n');
      await box.start(DAILY, at(DAY, '09:00:00'));

      await box.stop(DAILY, at(DAY, '09:01:00'));

      const lines = (await box.readText(inbox)).trimEnd().split('\n');
      expect(lines[0]).toBe('{"existing":true}');
      expect(JSON.parse(lines[1])).toMatchObject({ deviceId: 'tc-dev-tco-fixed', payload: { durationSec: 60 } });
    });

    it('starts a fresh line when the last inbox line was cut short', async () => {
      await box.writeTcorc({ vaultPath: '/v', deviceId: 'tc-dev-tco-fixed' });
      const inbox = `${LOG}/inbox/tc-dev-tco-fixed/2026-02.jsonl`;
      await box.start(DAILY, at(DAY, '09:00:00'));
      await box.write(inbox, '{"cut":');

      await box.stop(DAILY, at(DAY, '09:01:00'));

      const lines = (await box.readText(inbox)).split('\n');
      expect(lines[0]).toBe('{"cut":');
      expect(JSON.parse(lines[1])).toMatchObject({ op: 'upsert', payload: { durationSec: 60 } });
    });

    it('names the day of an Obsidian timer (no taskId) found by path', async () => {
      await box.writeJson(RUNNING, [{
        date: DAY, taskTitle: 'daily-task', taskPath: DAILY_PATH,
        startTime: at(DAY, '23:30:00').toISOString(), slotKey: '16:00-0:00', instanceId: 'plugin-random-id',
      }]);

      const run = await box.stop(DAILY, at('2026-02-27', '00:10:00'));

      expect(String(run.body.error)).toContain(`Pass --date ${DAY}`);
    });

    it('a second stop exits 1 with "not running"', async () => {
      await box.start(DAILY, at(DAY, '09:00:00'));
      await box.stop(DAILY, at(DAY, '09:10:00'));

      const again = await box.stop(DAILY, at(DAY, '09:11:00'));

      expect(again.exitCode).toBe(1);
      expect(String(again.body.error)).toContain('not running');
    });

    it('without --date after midnight, says which day the timer runs on', async () => {
      await box.start(DAILY, at(DAY, '23:50:00'));

      const run = await box.stop(DAILY, at('2026-02-27', '00:10:00'));

      expect(run.exitCode).toBe(1);
      expect(String(run.body.error)).toContain(`it is running on ${DAY}. Pass --date ${DAY}`);
    });

    it('counts a timer across midnight and logs it on the start day', async () => {
      await box.start(DAILY, at(DAY, '23:50:00'));

      const run = await box.stop(DAILY, at('2026-02-27', '00:10:30'), DAY);

      expect(run.body).toMatchObject({ date: DAY, startTime: '23:50:00', stopTime: '00:10:30', durationSec: 1230, actualMinutes: 20 });
      const { deviceId } = await box.readTcorc();
      const delta = JSON.parse(await box.readText(`${LOG}/inbox/${String(deviceId)}/2026-02.jsonl`)) as Record<string, unknown>;
      expect(delta).toMatchObject({ monthKey: '2026-02', dateKey: DAY });
    });

    // docs/commands.md, tco show: the timer goes on without a row on the list, and this is what stops it (LEV-708).
    it.each([`TaskChute/Task/routine-task.md_${DAY}_base`, `tc-task-routine-001::${DAY}`])('running stops the timer of a routine hidden while it runs, and logs the run: %s', async instanceId => {
      const [taskId, taskPath] = ['tc-task-routine-001', 'TaskChute/Task/routine-task.md'];
      await box.writeJson(RUNNING, [{ date: DAY, taskTitle: 'routine-task', taskPath, startTime: at(DAY, '09:00:00').toISOString(), slotKey: '8:00-12:00', instanceId, isRoutine: true, taskId }]);
      const state = await box.readJson<{ days: Record<string, Record<string, unknown>> }>(STATE);
      state.days[DAY].hiddenRoutines = [{ path: taskPath, instanceId: null, hiddenAt: 5 }];
      await box.writeJson(STATE, state);
      expect((await box.list(DAY)).filter(row => row.taskId === taskId)).toEqual([]);

      expect((await box.stop('running', at(DAY, '09:20:00'))).body).toMatchObject({ success: true, taskId, instanceId });

      expect(await box.readJson(RUNNING)).toEqual([]);
      expect((await box.log(DAY, at(DAY, '09:21:00'))).body.executions).toMatchObject([{ taskId, instanceId, startTime: '09:00:00', durationSec: 1200 }]);
    });

    it('stops a timer the plugin started (random instanceId) by taskId', async () => {
      await box.writeJson(RUNNING, [{
        date: DAY,
        taskTitle: 'daily-task',
        taskPath: DAILY_PATH,
        startTime: at(DAY, '09:00:00').toISOString(),
        slotKey: '8:00-12:00',
        instanceId: `${DAILY_PATH}_${DAY}_1772064000000_abc123def`,
        isRoutine: false,
        taskId: DAILY,
      }]);

      const run = await box.stop(DAILY, at(DAY, '09:20:00'));

      expect(run.body).toMatchObject({ success: true, instanceId: `${DAILY_PATH}_${DAY}_1772064000000_abc123def`, durationSec: 1200 });
      expect(await box.readJson(RUNNING)).toEqual([]);
    });
  });

  describe('poke (state.json)', () => {
    function seededState(): Record<string, unknown> {
      return {
        days: {
          [DAY]: {
            hiddenRoutines: [],
            deletedInstances: [],
            duplicatedInstances: [],
            slotOverrides: {},
            orders: { 'tc-task-daily-001::8:00-12:00': 2 },
            comments: [{ id: 'c1', at: 1, text: 'メモ', instanceId: `${DAILY}::${DAY}`, updatedAt: 2 }],
            recipeProgress: { k: { checkedStepIds: ['a'] } },
            futureDayField: { nested: [1, 'two'] },
          },
        },
        metadata: { version: '1.0', lastUpdated: '2026-02-26T00:00:00.000Z', pluginMeta: 'kept' },
        futureTopLevel: true,
      };
    }

    it.each(['start', 'stop'] as const)('%s appends one LF and keeps all month values', async action => {
      await box.writeJson(STATE, seededState());
      if (action === 'stop') {
        await box.start(DAILY, at(DAY, '09:00:00'));
        await box.writeJson(STATE, seededState());
      }
      const now = at(DAY, '09:30:00');
      const before = await box.readText(STATE);

      const run = action === 'start' ? await box.start(DAILY, now) : await box.stop(DAILY, now);

      expect(run.body.success).toBe(true);
      expect(await box.readText(STATE)).toBe(before + '\n');
      expect(await box.readJson(STATE)).toEqual(seededState());
    });

    // The plugin reloads on the state file's create as on its modify. Without a
    // file, a month the plugin has saved nothing in yet never showed tco's run
    // (seen in the plugin E2E), so tco creates the plugin's empty month.
    it('creates the month\'s state file, empty, when it is not there', async () => {
      await unlink(box.path(STATE));

      const started = await box.start(DAILY, at(DAY, '09:00:00'));
      expect(started.body.success).toBe(true);
      expect(await box.readJson(STATE)).toEqual({ days: {}, metadata: { version: '1.0', lastUpdated: at(DAY, '09:00:00').toISOString() } });
      const created = await box.readText(STATE);

      const stopped = await box.stop(DAILY, at(DAY, '09:10:00'));
      expect(stopped.body.success).toBe(true);
      expect(await box.readText(STATE)).toBe(created + '\n');
    });
  });
});
