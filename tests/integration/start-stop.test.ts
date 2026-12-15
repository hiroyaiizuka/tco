import { readFileSync, statSync, writeFileSync, type PathLike, type StatOptions, type Stats } from 'node:fs';
import fsp, { chmod, unlink } from 'node:fs/promises';
import { formatDate } from '../../src/utils/date';
import { ExecutionSandbox, LOG, at } from './execution-sandbox';
import { cli, hiddenInTaskFolder } from './externalHarness';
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

    itUnlessRoot('puts an unquoted YAML target_date back as the same date', async () => {
      await box.write(DAILY_PATH, (await box.readText(DAILY_PATH)).replace('target_date: "2026-02-26"', 'target_date: 2026-02-26'));
      await box.writeJson(RUNNING, []);
      await chmod(box.path(RUNNING), 0o444);

      const run = await box.start(DAILY, at('2026-02-27', '10:00:00'), DAY);

      await chmod(box.path(RUNNING), 0o644);
      expect(run.exitCode).toBe(1);
      expect(await box.readText(DAILY_PATH)).toMatch(/target_date: '?2026-02-26'?\n/);
    });

    itUnlessRoot('puts target_date back when the timer cannot be written', async () => {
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

    describe('a task without target_date, on the day its note was made (LEV-516)', () => {
      const MARKER = ['--source', 'gcal', '--source-id', 'g-start'];
      const dayBefore = (date: string): string => formatDate(new Date(at(date, '12:00:00').getTime() - 24 * 60 * 60 * 1000));
      afterEach(() => jest.restoreAllMocks());

      /**
       * The day the note was made is the day before the one its file was really made on: Obsidian and tco read it from
       * the file's birth time, which no test can set on every OS, so stat gives it for the note's own file (its inode).
       * A new file at the note's path (a rewrite through rename) has a birth time of now, and so a day of today.
       */
      const madeTheDayBefore = async (notePath: string): Promise<string> => {
        const realDay = formatDate(new Date(Math.round(statSync(box.path(notePath)).birthtimeMs)));
        const madeDay = dayBefore(realDay);
        const own = (await fsp.stat(box.path(notePath), { bigint: true })).ino;
        const realStat = fsp.stat;
        jest.spyOn(fsp, 'stat').mockImplementation((async (path: PathLike, options?: StatOptions) => {
          const info = await realStat(path, options);
          if (!options?.bigint && (await realStat(path, { bigint: true })).ino === own) (info as Stats).birthtimeMs = at(madeDay, '10:00:00').getTime();
          return info;
        }) as typeof fsp.stat);
        return madeDay;
      };
      const markedOn = async (date: string): Promise<string[]> =>
        (await box.list(date)).filter(task => task.externalId === 'g-start').map(task => String(task.taskId));

      /** A marked task whose target_date the plugin cleared (Clear destination: processFrontMatter writes in place). */
      const cleared = async (): Promise<{ taskId: string; notePath: string; madeDay: string; today: string }> => {
        const first = await cli(box, 'add', '会議', ...MARKER);
        const notePath = String(first.body.filePath);
        const madeDay = await madeTheDayBefore(notePath);
        await box.write(notePath, (await box.readText(notePath)).replace(/^target_date: .*\n/mu, ''));
        const today = formatDate(new Date(at(madeDay, '12:00:00').getTime() + 24 * 60 * 60 * 1000));
        return { taskId: String(first.body.taskId), notePath, madeDay, today };
      };
      const noteAt = (notePath: string) => ({ text: readFileSync(box.path(notePath), 'utf-8'), birthtimeMs: statSync(box.path(notePath)).birthtimeMs });
      /** cleared(), with a createdMillis on the day before the made one: tco reads it first, the plugin never does. */
      const withCreatedMillis = async (): Promise<Awaited<ReturnType<typeof cleared>> & { tcoDay: string }> => {
        const task = await cleared();
        const tcoDay = dayBefore(task.madeDay);
        const line = `createdMillis: ${at(tcoDay, '09:00:00').getTime()}`;
        await box.write(task.notePath, (await box.readText(task.notePath)).replace(/^---\n/u, `---\n${line}\n`));
        return { ...task, tcoDay };
      };
      const failing = (name: 'link' | 'readFile' | 'writeFile' | 'rename', when: (path: string) => boolean, before: () => void = () => undefined): void => {
        const real = fsp[name] as (...args: unknown[]) => Promise<void>;
        jest.spyOn(fsp, name).mockImplementation((async (path: PathLike, ...rest: unknown[]) => {
          if (!when(String(path))) return real(path, ...rest);
          before();
          throw Object.assign(new Error(`EPERM: operation not permitted, ${name}`), { code: 'EPERM' });
        }) as never);
      };

      itUnlessRoot('stays on that day, with the next day\'s task, when the timer cannot be written', async () => {
        const { taskId, notePath, madeDay, today } = await cleared();
        const first = { body: { taskId } };
        const next = await cli(box, 'add', '会議', ...MARKER, '--date', today);
        expect(await markedOn(madeDay)).toEqual([first.body.taskId]);
        expect(await markedOn(today)).toEqual([next.body.taskId]);
        const note = { text: readFileSync(box.path(notePath), 'utf-8'), birthtimeMs: statSync(box.path(notePath)).birthtimeMs };
        await box.writeJson(RUNNING, []);
        await chmod(box.path(RUNNING), 0o444);

        const run = await box.start(String(first.body.taskId), at(today, '10:00:00'), madeDay);

        await chmod(box.path(RUNNING), 0o644);
        expect(run.exitCode).toBe(1);
        expect(readFileSync(box.path(notePath), 'utf-8')).toBe(note.text);
        expect(statSync(box.path(notePath)).birthtimeMs).toBe(note.birthtimeMs);
        expect(await markedOn(madeDay)).toEqual([first.body.taskId]);
        expect(await markedOn(today)).toEqual([next.body.taskId]);
        expect((await cli(box, 'add', '会議', ...MARKER, '--date', madeDay, '--dry-run')).body)
          .toMatchObject({ alreadyExists: true, taskId: first.body.taskId });
        expect((await cli(box, 'add', '会議', ...MARKER, '--date', today, '--dry-run')).body)
          .toMatchObject({ alreadyExists: true, taskId: next.body.taskId });
        expect(await box.readJson(RUNNING)).toEqual([]);
        expect(hiddenInTaskFolder(box)).toEqual([]);
      });

      itUnlessRoot('keeps the day the plugin reads from the file when tco reads createdMillis first, and the timer cannot be written', async () => {
        const { taskId, notePath, tcoDay, today } = await withCreatedMillis();
        expect(await markedOn(tcoDay)).toEqual([taskId]);
        const note = noteAt(notePath);
        await box.writeJson(RUNNING, []);
        await chmod(box.path(RUNNING), 0o444);

        const run = await box.start(taskId, at(today, '10:00:00'), tcoDay);

        await chmod(box.path(RUNNING), 0o644);
        expect(run.exitCode).toBe(1);
        expect(noteAt(notePath)).toEqual(note);
        expect(await markedOn(tcoDay)).toEqual([taskId]);
        expect(await box.readJson(RUNNING)).toEqual([]);
        expect(hiddenInTaskFolder(box)).toEqual([]);
      });

      it('moves it to today when the start goes through, leaving no second name of the note behind', async () => {
        const { taskId, notePath, madeDay, today } = await cleared();

        const run = await box.start(taskId, at(today, '10:00:00'), madeDay);

        expect(run.body).toMatchObject({ success: true, date: today });
        expect(await box.readText(notePath)).toContain(`target_date: '${today}'`);
        expect(await markedOn(today)).toEqual([taskId]);
        expect(hiddenInTaskFolder(box)).toEqual([]);
      });

      it('writes nothing where the file system cannot keep the note (no hard links), and says how to start it', async () => {
        const { taskId, notePath, madeDay, today } = await cleared();
        await box.writeJson(RUNNING, []);
        const note = noteAt(notePath);
        failing('link', () => true);

        const run = await box.start(taskId, at(today, '10:00:00'), madeDay);

        expect(run.exitCode).toBe(1);
        expect(run.body).toMatchObject({ success: false, code: 'io_error' });
        expect(run.body.error).toBe(`${notePath} has no target_date, so the plugin lists it on the day its file was made; tco could not ` +
          'keep that file (EPERM: operation not permitted, link) to put it back should the start fail, so nothing was written. ' +
          `Where the file system has no hard links, move the task to today first (tco move ${taskId} --from ${madeDay} --date ${today}), ` +
          'then start it.');
        expect(noteAt(notePath)).toEqual(note);
        expect(await box.readJson(RUNNING)).toEqual([]);
        expect(hiddenInTaskFolder(box)).toEqual([]);
      });

      it('starts a task tco lists by createdMillis where there are no hard links, as before the note was kept', async () => {
        const { taskId, notePath, tcoDay, today } = await withCreatedMillis();
        failing('link', () => true);

        const run = await box.start(taskId, at(today, '10:00:00'), tcoDay);

        expect(run.body).toMatchObject({ success: true, date: today });
        expect(await box.readText(notePath)).toContain(`target_date: '${today}'`);
        expect(hiddenInTaskFolder(box)).toEqual([]);
      });

      it.each(['rename', 'readFile'] as const)('keeps the note\'s own file under its second name, and names it, when %s fails as it is put back', async name => {
        const { taskId, notePath, madeDay, today } = await cleared();
        const note = noteAt(notePath);
        let undoing = false;
        failing('writeFile', path => path.includes('running-task.json'), () => {
          undoing = true;
        });
        failing(name, path => undoing && path.includes(String(notePath.split('/').pop())));

        const run = await box.start(taskId, at(today, '10:00:00'), madeDay);

        expect(run.exitCode).toBe(1);
        const [hidden, ...others] = hiddenInTaskFolder(box);
        expect(others).toEqual([]);
        const keptPath = [...notePath.split('/').slice(0, -1), hidden].join('/');
        expect(noteAt(keptPath)).toEqual(note);
        expect(String(run.body.error)).toContain(`target_date of ${notePath} stays ${today}: `);
        expect(String(run.body.error)).toContain(`the note as it was before is kept in ${hidden}, beside it`);
      });

      it('leaves the note as it is when it changed after tco wrote it, and its second name goes', async () => {
        const { taskId, notePath, madeDay, today } = await cleared();
        const changed = '---\ntags: [task]\n---\n\nwritten in Obsidian meanwhile\n';
        failing('writeFile', path => path.includes('running-task.json'), () => writeFileSync(box.path(notePath), changed, 'utf-8'));

        const run = await box.start(taskId, at(today, '10:00:00'), madeDay);

        expect(run.exitCode).toBe(1);
        expect(String(run.body.error)).toContain(`target_date of ${notePath} stays ${today}: the note changed after tco wrote it, so tco left it as it is`);
        expect(readFileSync(box.path(notePath), 'utf-8')).toBe(changed);
        expect(hiddenInTaskFolder(box)).toEqual([]);
      });

      it('leaves the note and no second name of it when the move itself cannot be written', async () => {
        const { taskId, notePath, madeDay, today } = await cleared();
        await box.writeJson(RUNNING, []);
        const note = noteAt(notePath);
        failing('writeFile', path => path.includes(`.${notePath.split('/').pop()}.tmp-`));

        const run = await box.start(taskId, at(today, '10:00:00'), madeDay);

        expect(run.exitCode).toBe(1);
        expect(noteAt(notePath)).toEqual(note);
        expect(await box.readJson(RUNNING)).toEqual([]);
        expect(hiddenInTaskFolder(box)).toEqual([]);
      });

      it('plans the move under --dry-run, keeping nothing on disk', async () => {
        const { taskId, madeDay } = await cleared();
        const before = await box.files();

        const run = await cli(box, 'start', taskId, '--date', madeDay, '--dry-run');

        expect(run.body).toMatchObject({ success: true, dryRun: true });
        expect(await box.files()).toEqual(before);
        expect(hiddenInTaskFolder(box)).toEqual([]);
      });

      it('moves a task with target_date as before, with no second name: it starts where the file system has no hard links', async () => {
        failing('link', () => true);

        const run = await box.start(DAILY, at('2026-02-27', '10:00:00'), DAY);

        expect(run.body).toMatchObject({ success: true, date: '2026-02-27' });
        expect(await box.readText(DAILY_PATH)).toMatch(/target_date: ['"]2026-02-27['"]\n/);
        expect(hiddenInTaskFolder(box)).toEqual([]);
      });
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
      await box.write(inbox, '{"cut":');
      await box.start(DAILY, at(DAY, '09:00:00'));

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

    it.each(['start', 'stop'] as const)('%s changes only metadata.lastUpdated', async action => {
      await box.writeJson(STATE, seededState());
      if (action === 'stop') {
        await box.start(DAILY, at(DAY, '09:00:00'));
        await box.writeJson(STATE, seededState());
      }
      const now = at(DAY, '09:30:00');

      const run = action === 'start' ? await box.start(DAILY, now) : await box.stop(DAILY, now);

      expect(run.body.success).toBe(true);
      const expected = seededState();
      (expected.metadata as Record<string, unknown>).lastUpdated = now.toISOString();
      expect(await box.readJson(STATE)).toEqual(expected);
    });

    // The plugin reloads on the state file's create as on its modify. Without a
    // file, a month the plugin has saved nothing in yet never showed tco's run
    // (seen in the plugin E2E), so tco creates the plugin's empty month.
    it('creates the month\'s state file, empty, when it is not there', async () => {
      await unlink(box.path(STATE));

      const started = await box.start(DAILY, at(DAY, '09:00:00'));
      expect(started.body.success).toBe(true);
      expect(await box.readJson(STATE)).toEqual({ days: {}, metadata: { version: '1.0', lastUpdated: at(DAY, '09:00:00').toISOString() } });

      const stopped = await box.stop(DAILY, at(DAY, '09:10:00'));
      expect(stopped.body.success).toBe(true);
      expect(await box.readJson(STATE)).toEqual({ days: {}, metadata: { version: '1.0', lastUpdated: at(DAY, '09:10:00').toISOString() } });
    });
  });
});
