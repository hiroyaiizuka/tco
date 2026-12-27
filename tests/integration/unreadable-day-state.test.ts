import { chmod, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { runCli } from '../../src/cli';
import { diagnose } from '../../src/services/DoctorService';
import { formatDate } from '../../src/utils/date';
import { itWithPosixPermissions } from '../permissions';
import { ExecutionSandbox, LOG, at } from './execution-sandbox';

const DAILY = 'tc-task-daily-001';
const DAILY_PATH = 'TaskChute/Task/daily-task.md';
const WEEKLY = 'tc-task-weekly-001';
const DAY = '2026-02-26';
const NEXT = '2026-02-27';
const OTHER_MONTH_DAY = '2026-01-15';
const NOW = at(DAY, '12:00:00');
const DEVICE = 'tc-dev-tco-test';
const STATE = `${LOG}/2026-02-state.json`;
const OTHER_STATE = `${LOG}/2026-01-state.json`;
const RUNNING = `${LOG}/running-task.json`;
const DUP_ID = `${DAILY}_${DAY}_dup-abc12345`;
const OBSIDIAN_ID = `${DAILY_PATH}_${DAY}_1772064000000_abc123def`;

describe('a day state file that has the wrong shape or cannot be read (LEV-569)', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
    await box.writeTcorc({ deviceId: DEVICE });
  });
  afterEach(() => box.tearDown());

  async function runCliJson(args: string[]): Promise<{ exitCode: number | undefined; body: Record<string, unknown> }> {
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);
    log.mockClear();
    exit.mockClear();
    await runCli(['node', 'tco', '--vault', box.vault, '--json', ...args]);
    const exitCall = exit.mock.calls[0] as [number] | undefined;
    const printed = log.mock.calls.at(-1)?.[0] as string | undefined;
    return { exitCode: exitCall?.[0], body: printed ? JSON.parse(printed) as Record<string, unknown> : {} };
  }

  describe('wrong-shape and unreadable day state files refuse reads and writes without changing any file', () => {
    const WRONG_SHAPES: Array<[label: string, content: string, expectedWhere: string]> = [
      ['root array', '[{"keep":"me"}]', 'root'],
      ['root null', 'null', 'root'],
      ['root string', '"hello"', 'root'],
      ['root number', '42', 'root'],
      ['root boolean', 'true', 'root'],
      ['days as array', JSON.stringify({ days: [1, 2, 3], metadata: { version: '1.0', lastUpdated: 'x' } }), 'days'],
      ['days as null', JSON.stringify({ days: null }), 'days'],
      ['metadata as array', JSON.stringify({ days: {}, metadata: [] }), 'metadata'],
      ['metadata as null', JSON.stringify({ days: {}, metadata: null }), 'metadata'],
      ['day entry as string', JSON.stringify({ days: { [DAY]: 'not-an-object' } }), `days.${DAY}`],
      ['day entry as array', JSON.stringify({ days: { [DAY]: [] } }), `days.${DAY}`],
      ['day entry as null', JSON.stringify({ days: { [DAY]: null } }), `days.${DAY}`],
      ['another day in the same month as string', JSON.stringify({ days: { [NEXT]: 'bad', [DAY]: {} } }), `days.${NEXT}`],
      ['non-date key in days', JSON.stringify({ days: { notaday: { orders: {} } } }), 'days.notaday'],
      ['hiddenRoutines as object', JSON.stringify({ days: { [DAY]: { hiddenRoutines: {} } } }), `days.${DAY}.hiddenRoutines`],
      ['deletedInstances as string', JSON.stringify({ days: { [DAY]: { deletedInstances: 'nope' } } }), `days.${DAY}.deletedInstances`],
      ['duplicatedInstances as null', JSON.stringify({ days: { [DAY]: { duplicatedInstances: null } } }), `days.${DAY}.duplicatedInstances`],
      ['comments as object', JSON.stringify({ days: { [DAY]: { comments: {} } } }), `days.${DAY}.comments`],
      ['comments as string', JSON.stringify({ days: { [DAY]: { comments: 'nope' } } }), `days.${DAY}.comments`],
      ['slotOverrides as array', JSON.stringify({ days: { [DAY]: { slotOverrides: ['8:00-12:00'] } } }), `days.${DAY}.slotOverrides`],
      ['slotOverridesMeta as array', JSON.stringify({ days: { [DAY]: { slotOverridesMeta: [] } } }), `days.${DAY}.slotOverridesMeta`],
      ['orders as array', JSON.stringify({ days: { [DAY]: { orders: [1, 2] } } }), `days.${DAY}.orders`],
      ['ordersMeta as string', JSON.stringify({ days: { [DAY]: { ordersMeta: 'bad' } } }), `days.${DAY}.ordersMeta`],
      ['recipeProgress as array', JSON.stringify({ days: { [DAY]: { recipeProgress: [] } } }), `days.${DAY}.recipeProgress`],
    ];

    it.each(WRONG_SHAPES)('refuses comment --day and list with io_error for %s and preserves every file', async (_label, content, expectedWhere) => {
      await box.write(STATE, content);
      const before = await box.files();

      const comment = await box.dayComment('hello', NOW, DAY);
      const listed = await runCliJson(['list', DAY]);
      const shown = await box.show(DAILY, NOW, DAY);

      for (const run of [comment, listed, shown]) {
        expect(run).toEqual({
          exitCode: 1,
          body: {
            success: false,
            code: 'io_error',
            error: expect.stringContaining(STATE) as string,
          },
        });
        expect(String(run.body.error)).toContain(expectedWhere);
      }
      expect(await box.files()).toEqual(before);
    });

    it('refuses today, duplicate, move, delete, delete --permanent, restore, reset, review, start, and ai schedule on wrong shape without writing or creating .trash/', async () => {
      await box.write(DAILY_PATH, (await box.readText(DAILY_PATH)).replace('tags:', 'ai_task: true\ntags:'));
      await box.write(STATE, '[{"keep":"me"}]');
      const before = await box.files();

      const runs = [
        await box.today(NOW),
        await box.duplicate(WEEKLY, NOW, { date: DAY }),
        await box.move(WEEKLY, DAY, NEXT, NOW),
        await box.delete(WEEKLY, DAY, false),
        await box.delete(WEEKLY, DAY, true),
        await box.restore(WEEKLY, NOW, DAY),
        await box.reset(WEEKLY, NOW, { date: DAY }),
        await box.review(WEEKLY, NOW, { date: DAY, focus: '3' }),
        await box.start(WEEKLY, NOW, DAY),
        await box.aiSchedule(DAILY, NOW, '14:00'),
      ];

      for (const run of runs) {
        expect(run.exitCode).toBe(1);
        expect(run.body).toMatchObject({ success: false, code: 'io_error' });
        expect(String(run.body.error)).toContain(STATE);
      }
      expect(box.exists('.trash')).toBe(false);
      expect(await box.files()).toEqual(before);
    });

    it('refuses move across months when the destination month state has the wrong shape without changing either month or the note', async () => {
      const nextMonthState = `${LOG}/2026-03-state.json`;
      await box.write(nextMonthState, '[{"keep":"me"}]');
      const before = await box.files();

      const moved = await box.move(WEEKLY, DAY, '2026-03-01', NOW);

      expect(moved.exitCode).toBe(1);
      expect(moved.body).toMatchObject({ success: false, code: 'io_error' });
      expect(String(moved.body.error)).toContain(nextMonthState);
      expect(await box.files()).toEqual(before);
    });

    it('refuses title: selector commands when the day state has the wrong shape', async () => {
      const currentMonthState = `${LOG}/${formatDate(new Date()).slice(0, 7)}-state.json`;
      await box.write(currentMonthState, '[{"keep":"me"}]');
      const before = await box.files();

      const edited = await runCliJson(['edit', 'title:daily-task', '--title', 'renamed']);

      expect(edited.exitCode).toBe(1);
      expect(edited.body).toMatchObject({ success: false, code: 'io_error' });
      expect(String(edited.body.error)).toContain(currentMonthState);
      expect(await box.files()).toEqual(before);
    });

    it('refuses comment on a running task (<taskId>, running, and --instance) when state is unreadable', async () => {
      await box.writeJson(RUNNING, [{
        date: DAY, taskTitle: 'daily-task', taskPath: DAILY_PATH,
        startTime: at(DAY, '10:05:00').toISOString(), slotKey: '8:00-12:00', instanceId: DUP_ID, taskId: DAILY,
      }]);
      await box.write(STATE, '[{"keep":"me"}]');
      const before = await box.files();

      const runs = [
        await box.comment(DAILY, 'note', NOW),
        await box.comment('running', 'note', NOW),
        await box.comment(DAILY, 'note', NOW, undefined, DUP_ID),
      ];

      for (const run of runs) {
        expect(run.exitCode).toBe(1);
        expect(run.body).toMatchObject({ success: false, code: 'io_error' });
        expect(String(run.body.error)).toContain(STATE);
      }
      expect(await box.files()).toEqual(before);
    });

    it('refuses a state path that is a directory', async () => {
      await box.remove(STATE);
      await mkdir(box.path(STATE));
      const before = await box.files();

      const listed = await runCliJson(['list', DAY]);
      const comment = await box.dayComment('hello', NOW, DAY);

      for (const run of [listed, comment]) {
        expect(run.exitCode).toBe(1);
        expect(run.body).toMatchObject({ success: false, code: 'io_error' });
        expect(String(run.body.error)).toContain(STATE);
      }
      expect((await stat(box.path(STATE))).isDirectory()).toBe(true);
      expect(await box.files()).toEqual(before);
    });

    it('refuses a state file containing invalid UTF-8 bytes without modifying it', async () => {
      const invalidUtf8 = Buffer.concat([
        Buffer.from('{"days":{"2026-02-26":{"comments":[{"id":"c1","at":1,"text":"', 'utf-8'),
        Buffer.from([0xff, 0xfe]),
        Buffer.from('","updatedAt":1}]}},"metadata":{"version":"1.0","lastUpdated":"x"}}', 'utf-8'),
      ]);
      await writeFile(box.path(STATE), invalidUtf8);

      const comment = await box.dayComment('hello', NOW, DAY);
      const listed = await runCliJson(['list', DAY]);

      for (const run of [comment, listed]) {
        expect(run.exitCode).toBe(1);
        expect(run.body).toMatchObject({ success: false, code: 'io_error' });
        expect(String(run.body.error)).toContain(STATE);
      }
      expect((await (await box.services()).vault.readFileBytes(STATE)).equals(invalidUtf8)).toBe(true);
    });

    // On Windows, the tests above (wrong shape, a folder, invalid UTF-8) run in place of this one, and those of broken
    // JSON in e2e/unreadable-day-state.test.ts (BAD_SHAPES).
    itWithPosixPermissions('refuses with io_error when the state file or Log folder cannot be read/searched', async () => {
      for (const target of [STATE, LOG]) {
        const abs = box.path(target);
        const { mode } = await stat(abs);
        await chmod(abs, 0);
        try {
          const comment = await box.dayComment('hello', NOW, DAY);
          const listed = await runCliJson(['list', DAY]);

          for (const run of [comment, listed]) {
            expect(run.exitCode).toBe(1);
            expect(run.body).toMatchObject({ success: false, code: 'io_error' });
          }
          expect(String(comment.body.error)).toContain(STATE);
          // tco list reads the execution log too (LEV-532), and of the two, the log is the error told.
          expect(String(listed.body.error)).toContain(target === STATE ? STATE : `${LOG}/2026-02-tasks.json`);
        } finally {
          await chmod(abs, mode);
        }
      }
    });

    it('reports state-json as ok: false in tco doctor when shape is wrong, path is a directory, or UTF-8 is invalid', async () => {
      const cases: Array<() => Promise<void>> = [
        () => box.write(STATE, JSON.stringify({ days: [1, 2, 3], metadata: { version: '1.0', lastUpdated: 'x' } })),
        () => box.write(STATE, JSON.stringify({ days: { [DAY]: 'bad' } })),
        () => writeFile(box.path(STATE), Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d])),
        async () => {
          await rm(box.path(STATE), { recursive: true, force: true });
          await mkdir(box.path(STATE));
        },
      ];
      for (const spoil of cases) {
        await rm(box.path(STATE), { recursive: true, force: true });
        await spoil();
        const report = await diagnose({ vault: box.vault, version: '0.0.0-test', readonlyEnv: undefined, now: NOW });
        const stateCheck = report.checks.find(c => c.id === 'state-json');
        expect(stateCheck).toEqual({
          id: 'state-json',
          ok: false,
          message: expect.stringContaining(STATE) as string,
        });
      }
    });

    itWithPosixPermissions('reports state-json as ok: false in tco doctor when the Log folder cannot be searched', async () => {
      const absLog = box.path(LOG);
      const { mode } = await stat(absLog);
      await chmod(absLog, 0);
      try {
        const report = await diagnose({ vault: box.vault, version: '0.0.0-test', readonlyEnv: undefined, now: NOW });
        expect(report.checks.find(c => c.id === 'state-json')).toEqual({
          id: 'state-json',
          ok: false,
          message: expect.stringContaining(STATE) as string,
        });
      } finally {
        await chmod(absLog, mode);
      }
    });
  });

  describe('tco stop and tco start when the day state file cannot be read (Decision 2)', () => {
    const startAt = at(DAY, '10:05:00');
    const stopAt = at(DAY, '10:35:00');

    async function seedRunning(records: Array<Record<string, unknown>>): Promise<void> {
      await box.writeJson(RUNNING, records);
    }

    it.each([
      ['cut JSON', () => box.write(STATE, '{"days": {"2026-02-26": ')],
      ['wrong shape', () => box.write(STATE, '[{"keep":"me"}]')],
      ['wrong days shape with valid metadata', () => box.write(STATE, JSON.stringify({ days: [1, 2, 3], metadata: { version: '1.0', lastUpdated: 'x' } }))],
      ['a directory', async () => {
        await box.remove(STATE);
        await mkdir(box.path(STATE));
      }],
    ])('refuses tco stop <taskId> and tco start <taskId> on a running duplicate when state is %s, listing title, instanceId, and startTime', async (_label, spoil) => {
      // Give the note a frontmatter title distinct from its filename to confirm display title is shown.
      await box.write(DAILY_PATH, (await box.readText(DAILY_PATH)).replace('taskId:', 'title: "朝のレビュー"\ntaskId:'));
      await seedRunning([{
        date: DAY,
        taskTitle: 'daily-task',
        taskPath: DAILY_PATH,
        startTime: startAt.toISOString(),
        slotKey: '8:00-12:00',
        instanceId: DUP_ID,
        isRoutine: false,
        taskId: DAILY,
      }]);
      await spoil();
      const before = await box.files();

      const stopped = await box.stop(DAILY, stopAt);
      const started = await box.start(DAILY, stopAt);

      expect(stopped.exitCode).toBe(1);
      expect(stopped.body).toMatchObject({ success: false, code: 'io_error' });
      const stopErr = String(stopped.body.error);
      expect(stopErr).toContain(STATE);
      expect(stopErr).toContain('朝のレビュー');
      expect(stopErr).toContain(DUP_ID);
      expect(stopErr).toContain('10:05:00');

      expect(started.exitCode).toBe(1);
      expect(started.body).toMatchObject({ success: false, code: 'io_error' });
      expect(String(started.body.error)).toContain(STATE);

      expect(await box.files()).toEqual(before);
    });

    it('refuses tco stop <taskId> and tco start <taskId> on an Obsidian-started timer (with or without taskId) when state cannot be read', async () => {
      for (const withTaskId of [true, false]) {
        await seedRunning([{
          date: DAY,
          taskTitle: 'daily-task',
          taskPath: DAILY_PATH,
          startTime: startAt.toISOString(),
          slotKey: '8:00-12:00',
          instanceId: OBSIDIAN_ID,
          isRoutine: false,
          ...(withTaskId ? { taskId: DAILY } : {}),
        }]);
        await box.write(STATE, '{"days":');
        const before = await box.files();

        const stopped = await box.stop(DAILY, stopAt);
        const started = await box.start(DAILY, stopAt);

        expect(stopped.exitCode).toBe(1);
        expect(stopped.body).toMatchObject({ success: false, code: 'io_error' });
        expect(String(stopped.body.error)).toContain(OBSIDIAN_ID);
        expect(String(stopped.body.error)).toContain('daily-task');
        expect(String(stopped.body.error)).toContain('10:05:00');

        expect(started.exitCode).toBe(1);
        expect(started.body).toMatchObject({ success: false, code: 'io_error' });

        expect(await box.files()).toEqual(before);
      }
    });

    it('lists every candidate timer when multiple non-base timers of the task are running', async () => {
      await seedRunning([
        {
          date: DAY, taskTitle: 'daily-task', taskPath: DAILY_PATH,
          startTime: at(DAY, '09:00:00').toISOString(), slotKey: '8:00-12:00', instanceId: OBSIDIAN_ID, taskId: DAILY,
        },
        {
          date: DAY, taskTitle: 'daily-task', taskPath: DAILY_PATH,
          startTime: at(DAY, '10:15:00').toISOString(), slotKey: '8:00-12:00', instanceId: DUP_ID, taskId: DAILY,
        },
      ]);
      await box.write(STATE, '{"days":');

      const stopped = await box.stop(DAILY, stopAt);

      expect(stopped.exitCode).toBe(1);
      expect(stopped.body).toMatchObject({ success: false, code: 'io_error' });
      const err = String(stopped.body.error);
      expect(err).toContain(OBSIDIAN_ID);
      expect(err).toContain('09:00:00');
      expect(err).toContain(DUP_ID);
      expect(err).toContain('10:15:00');
    });

    it('lists both a taskId duplicate and a path-matched timer without taskId when state cannot be read', async () => {
      await box.write(DAILY_PATH, (await box.readText(DAILY_PATH)).replace('taskId:', 'title: "朝のレビュー"\ntaskId:'));
      await seedRunning([
        {
          date: DAY, taskTitle: 'daily-task', taskPath: DAILY_PATH,
          startTime: at(DAY, '09:00:00').toISOString(), slotKey: '8:00-12:00', instanceId: OBSIDIAN_ID,
        },
        {
          date: DAY, taskTitle: 'daily-task', taskPath: DAILY_PATH,
          startTime: at(DAY, '10:15:00').toISOString(), slotKey: '8:00-12:00', instanceId: DUP_ID, taskId: DAILY,
        },
      ]);
      await box.write(STATE, '{"days":');
      const before = await box.files();

      const stopped = await box.stop(DAILY, stopAt);

      expect(stopped.exitCode).toBe(1);
      expect(stopped.body).toMatchObject({ success: false, code: 'io_error' });
      const err = String(stopped.body.error);
      expect(err).toContain('朝のレビュー');
      expect(err).toContain(DUP_ID);
      expect(err).toContain('10:15:00');
      expect(err).toContain(OBSIDIAN_ID);
      expect(err).toContain('09:00:00');
      expect(await box.files()).toEqual(before);
    });

    it('does not stop another taskId timer at the same path when state is readable', async () => {
      await seedRunning([{
        date: DAY, taskTitle: 'daily-task', taskPath: DAILY_PATH,
        startTime: startAt.toISOString(), slotKey: '8:00-12:00',
        instanceId: OBSIDIAN_ID, taskId: 'tc-task-other-999',
      }]);
      const before = await box.files();

      const stopped = await box.stop(DAILY, stopAt);

      expect(stopped.exitCode).toBe(1);
      expect(stopped.body).toMatchObject({ success: false, code: 'conflict' });
      expect(await box.files()).toEqual(before);
    });

    it('still stops a tco-started own timer (<taskId>::<date>) and leaves the broken state file untouched', async () => {
      const broken = JSON.stringify({ days: [1, 2, 3], metadata: { version: '1.0', lastUpdated: 'x' } });
      await box.start(DAILY, startAt);
      await box.write(STATE, broken);

      const already = await box.start(DAILY, stopAt);
      expect(already.exitCode).toBeUndefined();
      expect(already.body).toMatchObject({ success: true, alreadyRunning: true, instanceId: `${DAILY}::${DAY}` });

      const stopped = await box.stop(DAILY, stopAt);
      expect(stopped.exitCode).toBeUndefined();
      expect(stopped.body).toMatchObject({ success: true, instanceId: `${DAILY}::${DAY}` });
      expect(await box.readJson(RUNNING)).toEqual([]);
      expect(await box.readText(STATE)).toBe(broken);
    });

    it.each([
      ['--instance', () => box.stop(DAILY, stopAt, undefined, {}, DUP_ID)],
      ['running', () => box.stop('running', stopAt)],
      ['running --instance', () => box.stop('running', stopAt, undefined, {}, DUP_ID)],
    ])('still stops a duplicate via tco stop %s when state is broken and leaves the state file untouched', async (_how, runStop) => {
      const broken = JSON.stringify({ days: [1, 2, 3], metadata: { version: '1.0', lastUpdated: 'x' } });
      await seedRunning([{
        date: DAY,
        taskTitle: 'daily-task',
        taskPath: DAILY_PATH,
        startTime: startAt.toISOString(),
        slotKey: '8:00-12:00',
        instanceId: DUP_ID,
        isRoutine: false,
        taskId: DAILY,
      }]);
      await box.write(STATE, broken);

      const stopped = await runStop();

      expect(stopped.exitCode).toBeUndefined();
      expect(stopped.body).toMatchObject({ success: true, instanceId: DUP_ID });
      expect(await box.readJson(RUNNING)).toEqual([]);
      expect(await box.readText(STATE)).toBe(broken);
    });

    it('does not fail start or stop because an unrelated task in another month has a broken state file', async () => {
      await box.write(OTHER_STATE, '[{"keep":"me"}]');
      await seedRunning([
        {
          date: OTHER_MONTH_DAY, taskTitle: 'weekly-task', taskPath: 'TaskChute/Task/weekly-task.md',
          startTime: at(OTHER_MONTH_DAY, '09:00:00').toISOString(), slotKey: '8:00-12:00',
          instanceId: `${WEEKLY}_${OTHER_MONTH_DAY}_dup-other`, taskId: WEEKLY,
        },
        {
          date: DAY, taskTitle: 'daily-task', taskPath: DAILY_PATH,
          startTime: startAt.toISOString(), slotKey: '8:00-12:00',
          instanceId: OBSIDIAN_ID, taskId: DAILY,
        },
      ]);

      const already = await box.start(DAILY, stopAt);
      expect(already.exitCode).toBeUndefined();
      expect(already.body).toMatchObject({ success: true, alreadyRunning: true, instanceId: OBSIDIAN_ID });

      const stopped = await box.stop(DAILY, stopAt);
      expect(stopped.exitCode).toBeUndefined();
      expect(stopped.body).toMatchObject({ success: true, instanceId: OBSIDIAN_ID });
      expect(await box.readText(OTHER_STATE)).toBe('[{"keep":"me"}]');
    });
  });
});
