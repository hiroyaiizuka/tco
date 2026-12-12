import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ExecutionSandbox, LOG, at } from './execution-sandbox';

const DAILY = 'tc-task-daily-001';
const DAY = '2026-02-26';
const NOW = at(DAY, '20:00:00');
const SNAPSHOT = `${LOG}/2026-02-tasks.json`;
const DEVICE = 'tc-dev-test';
const INBOX = `${LOG}/inbox/${DEVICE}/2026-02.jsonl`;
const EXECUTION_KEYS = [
  'instanceId', 'taskId', 'taskTitle', 'taskPath', 'slotKey', 'startTime', 'stopTime', 'durationSec', 'actualMinutes',
  'isCompleted', 'executionComment', 'focusLevel', 'energyLevel',
];

type Row = Record<string, unknown>;
interface DayBody { success: boolean; date: string; executions: Row[]; summary: Row; summarySource: string }
interface MonthBody { success: boolean; month: string; days: Array<{ date: string; summary: Row; executionCount: number }>; total: Row }

/**
 * Four executions whose summary exercises each part of the plugin's
 * LogReconciler.recomputeSummaryForDate: minutes floor per entry, a legacy
 * `duration`, an isCompleted: false, and a key built without an instanceId.
 */
const FOUR_EXECUTIONS = [
  { instanceId: 'i-a', taskId: 'tc-task-a', taskTitle: 'A', taskPath: 'TaskChute/Task/A.md', slotKey: '8:00-12:00',
    startTime: '10:00:00', stopTime: '10:30:30', durationSec: 1830, isCompleted: true,
    executionComment: 'went well', focusLevel: 8, energyLevel: 3 },
  { instanceId: 'i-b', taskId: 'tc-task-b', taskName: 'B', startTime: '09:00:00', stopTime: '09:25:00', durationSec: 1500 },
  { instanceId: 'i-c', taskId: 'tc-task-c', taskPath: 'TaskChute/Task/C.md', startTime: '11:00:00', stopTime: '11:00:59',
    durationSec: 59, isCompleted: false },
  { taskId: 'tc-task-d', taskTitle: 'D', startTime: '12:00:00', stopTime: '12:10:00', duration: 600 },
];

/** 30 + 25 + 0 + 10 minutes; completed a, b, d of 4 executions. */
const FOUR_COMPUTED = { totalMinutes: 65, totalTasks: null, completedTasks: 3, procrastinatedTasks: 1, completionRate: 0.75 };

describe('tco log', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

  async function day(date: string | undefined = DAY): Promise<{ exitCode: number | undefined; body: DayBody }> {
    const run = await box.log(date, NOW);
    return { exitCode: run.exitCode, body: run.body as unknown as DayBody };
  }

  async function month(key: string): Promise<{ exitCode: number | undefined; body: MonthBody }> {
    const run = await box.log(undefined, NOW, key);
    return { exitCode: run.exitCode, body: run.body as unknown as MonthBody };
  }

  function inboxLine(op: 'upsert' | 'delete', dateKey: string, recordedAt: string, payload: Row): string {
    return JSON.stringify({ schemaVersion: 1, op, entryId: `${DEVICE}:${recordedAt}`, deviceId: DEVICE, monthKey: '2026-02', dateKey, recordedAt, payload });
  }

  describe('a day', () => {
    it('returns nothing and zeros on a day without records', async () => {
      const { exitCode, body } = await day();

      expect(exitCode).toBeUndefined();
      expect(body).toEqual({
        success: true,
        date: DAY,
        executions: [],
        summary: { totalMinutes: 0, totalTasks: null, completedTasks: 0, procrastinatedTasks: 0, completionRate: 0 },
        summarySource: 'computed',
      });
      expect(Object.keys(body)).toEqual(['success', 'date', 'executions', 'summary', 'summarySource']);
    });

    it('defaults to the day of the clock', async () => {
      const run = await box.log(undefined, at('2026-03-04', '08:00:00'));

      expect(run.body).toMatchObject({ success: true, date: '2026-03-04' });
    });

    it('reads the snapshot only, sorts by start time, and computes the summary as the plugin does', async () => {
      await box.writeJson(SNAPSHOT, { taskExecutions: { [DAY]: FOUR_EXECUTIONS, '2026-02-25': [FOUR_EXECUTIONS[0]] } });

      const { body } = await day();

      expect(body.executions.map(row => row.startTime)).toEqual(['09:00:00', '10:00:00', '11:00:00', '12:00:00']);
      expect(Object.keys(body.executions[0])).toEqual(EXECUTION_KEYS);
      expect(body.executions).toEqual([
        { instanceId: 'i-b', taskId: 'tc-task-b', taskTitle: 'B', taskPath: null, slotKey: null, startTime: '09:00:00',
          stopTime: '09:25:00', durationSec: 1500, actualMinutes: 25, isCompleted: true, executionComment: null, focusLevel: null, energyLevel: null },
        { instanceId: 'i-a', taskId: 'tc-task-a', taskTitle: 'A', taskPath: 'TaskChute/Task/A.md', slotKey: '8:00-12:00', startTime: '10:00:00',
          stopTime: '10:30:30', durationSec: 1830, actualMinutes: 30, isCompleted: true, executionComment: 'went well', focusLevel: 4, energyLevel: 3 },
        { instanceId: 'i-c', taskId: 'tc-task-c', taskTitle: 'C', taskPath: 'TaskChute/Task/C.md', slotKey: null, startTime: '11:00:00',
          stopTime: '11:00:59', durationSec: 59, actualMinutes: 0, isCompleted: false, executionComment: null, focusLevel: null, energyLevel: null },
        { instanceId: null, taskId: 'tc-task-d', taskTitle: 'D', taskPath: null, slotKey: null, startTime: '12:00:00',
          stopTime: '12:10:00', durationSec: 600, actualMinutes: 10, isCompleted: true, executionComment: null, focusLevel: null, energyLevel: null },
      ]);
      expect(body.summary).toEqual(FOUR_COMPUTED);
      expect(body.summarySource).toBe('computed');
    });

    it('counts an execution key once toward completed, as the plugin does', async () => {
      const twice = { instanceId: 'i-x', startTime: '09:00:00', stopTime: '09:10:00', durationSec: 600 };
      await box.writeJson(SNAPSHOT, { taskExecutions: { [DAY]: [twice, { ...twice, startTime: '10:00:00' }] } });

      const { body } = await day();

      expect(body.summary).toEqual({ totalMinutes: 20, totalTasks: null, completedTasks: 1, procrastinatedTasks: 1, completionRate: 0.5 });
    });

    it('returns the snapshot\'s dailySummary as it is', async () => {
      const summary = { totalMinutes: 99, totalTasks: 6, completedTasks: 3, procrastinatedTasks: 3, completionRate: 0.5, totalTasksRecordedAt: 'x' };
      await box.writeJson(SNAPSHOT, { taskExecutions: { [DAY]: FOUR_EXECUTIONS }, dailySummary: { [DAY]: summary } });

      const { body } = await day();

      expect(body.summary).toEqual({ totalMinutes: 99, totalTasks: 6, completedTasks: 3, procrastinatedTasks: 3, completionRate: 0.5 });
      expect(body.summarySource).toBe('snapshot');
    });

    it('computes the figures a dailySummary lacks, keeping the totalTasks the plugin recorded', async () => {
      await box.writeJson(SNAPSHOT, { taskExecutions: { [DAY]: FOUR_EXECUTIONS }, dailySummary: { [DAY]: { totalTasks: 5 } } });

      const { body } = await day();

      expect(body.summary).toEqual({ totalMinutes: 65, totalTasks: 5, completedTasks: 3, procrastinatedTasks: 2, completionRate: 0.6 });
      expect(body.summarySource).toBe('computed');
    });

    it('reads tco\'s inbox only: a run stopped with a comment', async () => {
      await box.start(DAILY, at(DAY, '09:00:00'));
      await box.stop(DAILY, at(DAY, '09:30:00'), undefined, { comment: 'done', focus: '4', energy: '2' });

      const { body } = await day();

      expect(body.executions).toEqual([{
        instanceId: `${DAILY}::${DAY}`, taskId: DAILY, taskTitle: 'daily-task', taskPath: 'TaskChute/Task/daily-task.md',
        slotKey: '8:00-12:00', startTime: '09:00:00', stopTime: '09:30:00', durationSec: 1800, actualMinutes: 30,
        isCompleted: true, executionComment: 'done', focusLevel: 4, energyLevel: 2,
      }]);
      expect(body.summary).toEqual({ totalMinutes: 30, totalTasks: null, completedTasks: 1, procrastinatedTasks: 0, completionRate: 1 });
      expect(body.summarySource).toBe('computed');
    });

    it('lays unfolded inbox lines over the snapshot: a newer upsert replaces, a delete removes, and the summary is recomputed', async () => {
      await box.writeTcorc({ deviceId: DEVICE });
      const summary = { totalMinutes: 65, totalTasks: 5, completedTasks: 3, procrastinatedTasks: 2, completionRate: 0.6 };
      await box.writeJson(SNAPSHOT, { taskExecutions: { [DAY]: FOUR_EXECUTIONS }, dailySummary: { [DAY]: summary } });
      await box.write(INBOX, [
        inboxLine('upsert', DAY, '2026-02-26T03:00:00.000Z', { instanceId: 'i-b', stopTime: '09:50:00', durationSec: 3000 }),
        inboxLine('delete', DAY, '2026-02-26T03:00:00.000Z', { instanceId: 'i-c' }),
        inboxLine('upsert', '2026-02-25', '2026-02-26T03:00:00.000Z', { instanceId: 'other-day', durationSec: 60 }),
      ].join('\n') + '\n');

      const { body } = await day();

      expect(body.executions.map(row => [row.instanceId, row.durationSec])).toEqual([['i-b', 3000], ['i-a', 1830], [null, 600]]);
      expect(body.summary).toEqual({ totalMinutes: 50 + 30 + 10, totalTasks: 5, completedTasks: 3, procrastinatedTasks: 2, completionRate: 0.6 });
      expect(body.summarySource).toBe('computed');
    });

    it('does not apply inbox lines the plugin has folded, and keeps the snapshot\'s summary', async () => {
      await box.writeTcorc({ deviceId: DEVICE });
      const summary = { totalMinutes: 65, totalTasks: 5, completedTasks: 3, procrastinatedTasks: 2, completionRate: 0.6 };
      await box.writeJson(SNAPSHOT, {
        taskExecutions: { [DAY]: FOUR_EXECUTIONS }, dailySummary: { [DAY]: summary }, meta: { processedCursor: { [DEVICE]: 1 } },
      });
      await box.write(INBOX, `${inboxLine('delete', DAY, '2026-02-26T03:00:00.000Z', { instanceId: 'i-a' })}\n`);

      const { body } = await day();

      expect(body.executions).toHaveLength(4);
      expect(body).toMatchObject({ summary, summarySource: 'snapshot' });
    });

    it('keeps the snapshot\'s summary when the unfolded lines change nothing, as the plugin folds them', async () => {
      await box.writeTcorc({ deviceId: DEVICE });
      const summary = { totalMinutes: 99, totalTasks: 6, completedTasks: 3, procrastinatedTasks: 3, completionRate: 0.5 };
      await box.writeJson(SNAPSHOT, { taskExecutions: { [DAY]: FOUR_EXECUTIONS }, dailySummary: { [DAY]: summary } });
      await box.write(INBOX, [
        inboxLine('delete', DAY, '2026-02-26T03:00:00.000Z', { instanceId: 'no-such-run' }),
        inboxLine('upsert', DAY, '2026-02-26T03:00:00.000Z', { instanceId: '  ', durationSec: 60 }),
      ].join('\n') + '\n');

      const { body } = await day();

      expect(body.executions).toHaveLength(4);
      expect(body).toMatchObject({ summary, summarySource: 'snapshot' });
    });

    it('counts a duration written as a string, as the plugin\'s sum does', async () => {
      await box.writeJson(SNAPSHOT, { taskExecutions: { [DAY]: [{ instanceId: 'i-s', durationSec: '600' }, { instanceId: 'i-t', durationSec: 'n/a' }] } });

      const { body } = await day();

      expect(body.summary.totalMinutes).toBe(10);
    });

    it('gives HH:mm:ss for times the log holds without zero padding or as ISO datetimes', async () => {
      await box.writeJson(SNAPSHOT, { taskExecutions: { [DAY]: [
        { instanceId: 'i-p', taskTitle: 'P', startTime: '9:05', stopTime: '2026-02-26T09:35:00', durationSec: 1800 },
      ] } });

      expect((await day()).body.executions[0]).toMatchObject({ startTime: '09:05:00', stopTime: '09:35:00' });
      expect(await box.logText(DAY, NOW)).toContain('09:05-09:35  30     P');
    });

    it('shows the other executions when one holds times that are not strings', async () => {
      await box.writeJson(SNAPSHOT, { taskExecutions: { [DAY]: [
        { instanceId: 'i-n', taskTitle: 'N', startTime: 900, stopTime: 960 },
        { instanceId: 'i-a', taskTitle: 'A', startTime: '09:00:00', stopTime: '09:10:00' },
      ] } });

      const { exitCode, body } = await day();

      expect(exitCode).toBeUndefined();
      expect(body.executions.map(row => [row.taskTitle, row.startTime, row.durationSec])).toEqual([['A', '09:00:00', 600], ['N', null, null]]);
      expect((await box.list(DAY)).filter(row => row.state === 'done').map(row => row.durationSec)).toEqual([600, null]);
    });

    it('prints a table and a summary line', async () => {
      await box.writeJson(SNAPSHOT, { taskExecutions: { [DAY]: FOUR_EXECUTIONS }, dailySummary: { [DAY]: { totalTasks: 5 } } });

      expect(await box.logText(DAY, NOW)).toBe([
        `Log for ${DAY} (4 executions):`,
        '',
        'Time         Min    Task                            Comment',
        '-----------  ---    ----                            -------',
        '09:00-09:25  25     B',
        '10:00-10:30  30     A                               went well',
        '11:00-11:00  0      C',
        '12:00-12:10  10     D',
        '',
        'Summary: 65m, 3/5 completed (60%), 2 procrastinated (computed)',
      ].join('\n'));
      expect(await box.logText('2026-02-27', NOW)).toBe('No executions on 2026-02-27.\n\nSummary: 0m, 0 completed (computed)');
    });
  });

  describe('a month', () => {
    it('lists each day with records in date order, and the month\'s total', async () => {
      await box.writeTcorc({ deviceId: DEVICE });
      await box.writeJson(SNAPSHOT, {
        taskExecutions: { [DAY]: FOUR_EXECUTIONS, '2026-02-03': [FOUR_EXECUTIONS[1]], 'not-a-day': [FOUR_EXECUTIONS[0]], '2026-03-01': [FOUR_EXECUTIONS[0]] },
        dailySummary: {
          '2026-02-03': { totalMinutes: 25, totalTasks: 2, completedTasks: 1, procrastinatedTasks: 1, completionRate: 0.5 },
          '2026-02-10': { totalMinutes: 0, totalTasks: 4, completedTasks: 0, procrastinatedTasks: 4, completionRate: 0 },
        },
      });
      await box.write(INBOX, `${inboxLine('upsert', '2026-02-27', '2026-02-27T01:00:00.000Z', { instanceId: 'i-z', durationSec: 120 })}\n`);

      const { exitCode, body } = await month('2026-02');

      expect(exitCode).toBeUndefined();
      expect(Object.keys(body)).toEqual(['success', 'month', 'days', 'total']);
      expect(body).toEqual({
        success: true,
        month: '2026-02',
        days: [
          { date: '2026-02-03', summary: { totalMinutes: 25, totalTasks: 2, completedTasks: 1, procrastinatedTasks: 1, completionRate: 0.5 }, executionCount: 1 },
          { date: '2026-02-10', summary: { totalMinutes: 0, totalTasks: 4, completedTasks: 0, procrastinatedTasks: 4, completionRate: 0 }, executionCount: 0 },
          { date: DAY, summary: FOUR_COMPUTED, executionCount: 4 },
          { date: '2026-02-27', summary: { totalMinutes: 2, totalTasks: null, completedTasks: 1, procrastinatedTasks: 0, completionRate: 1 }, executionCount: 1 },
        ],
        total: { totalMinutes: 25 + 0 + 65 + 2, executionCount: 6, completedTasks: 1 + 0 + 3 + 1 },
      });
      expect(await box.logText(undefined, NOW, '2026-02')).toBe([
        'Log for 2026-02 (4 days):',
        '',
        'Date        Min    Runs  Summary',
        '----------  ---    ----  -------',
        '2026-02-03  25     1     1/2 completed (50%), 1 procrastinated',
        '2026-02-10  0      0     0/4 completed (0%), 4 procrastinated',
        '2026-02-26  65     4     3 completed',
        '2026-02-27  2      1     1 completed',
        '',
        'Total: 92m, 6 executions, 5 completed',
      ].join('\n'));
    });

    it('returns no days for a month without a log', async () => {
      const { exitCode, body } = await month('2025-11');

      expect(exitCode).toBeUndefined();
      expect(body).toEqual({ success: true, month: '2025-11', days: [], total: { totalMinutes: 0, executionCount: 0, completedTasks: 0 } });
      expect(await box.logText(undefined, NOW, '2025-11')).toBe('No executions in 2025-11.\n\nTotal: 0m, 0 executions, 0 completed');
    });
  });

  describe('fails with exit 1', () => {
    it.each([
      ['not JSON', '{"taskExecutions": '],
      ['not an object', '[]'],
    ])('names a snapshot that is %s, for a day and for a month', async (_case, content) => {
      await box.write(SNAPSHOT, content);

      const forDay = await day();
      const forMonth = await month('2026-02');

      expect(forDay.exitCode).toBe(1);
      expect(forDay.body).toEqual({ success: false, error: expect.stringContaining(`Execution log snapshot is broken: ${SNAPSHOT}`) as string, code: 'io_error' });
      expect(forMonth.exitCode).toBe(1);
      expect(forMonth.body.success).toBe(false);
      expect((forMonth.body as unknown as { error: string }).error).toContain(SNAPSHOT);
    });

    it('names tco\'s inbox when it cannot be read', async () => {
      await box.writeTcorc({ deviceId: DEVICE });
      await box.write(`${INBOX}/not-a-file`, '');

      const run = await day();

      expect(run.exitCode).toBe(1);
      expect(run.body).toEqual({ success: false, error: expect.stringContaining(`Execution log inbox cannot be read: ${INBOX}`) as string, code: 'io_error' });
    });

    it.each([
      [undefined, '2026-13', 'Invalid month format: "2026-13". Use YYYY-MM.'],
      [undefined, '2026-2', 'Invalid month format: "2026-2". Use YYYY-MM.'],
      [DAY, '2026-02', 'Give either a date or --month, not both.'],
      ['2026-02-30', undefined, 'Invalid date format: "2026-02-30"'],
    ])('refuses date %s with month %s', async (date, monthKey, error) => {
      const run = await box.log(date, NOW, monthKey);

      expect(run.exitCode).toBe(1);
      expect(run.body).toEqual({ success: false, error: expect.stringContaining(error) as string, code: 'invalid_argument' });
    });
  });

  describe('writes nothing', () => {
    it('leaves the vault and HOME as they were, and issues no deviceId', async () => {
      await box.writeJson(SNAPSHOT, { taskExecutions: { [DAY]: FOUR_EXECUTIONS } });
      const before = await box.files();

      await day();
      await day('2026-02-27');
      await month('2026-02');
      await month('2025-11');
      await box.logText(DAY, NOW);
      await box.logText(undefined, NOW, '2026-02');

      expect(await box.files()).toEqual(before);
      expect(existsSync(join(box.home, '.tcorc'))).toBe(false);
    });

    it('leaves running and logged state and tco\'s inbox as they were', async () => {
      await box.start(DAILY, at(DAY, '09:00:00'));
      await box.stop(DAILY, at(DAY, '09:30:00'));
      await box.start('tc-task-weekly-001', at(DAY, '10:00:00'));
      const before = await box.files();

      await day();
      await month('2026-02');

      expect(await box.files()).toEqual(before);
    });
  });
});
