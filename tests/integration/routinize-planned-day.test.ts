import { readFileSync, writeFileSync } from 'node:fs';
import { runCli } from '../../src/cli';
import { ExecutionSandbox, at } from './execution-sandbox';
import { cli, diskTree, TASKS } from './externalHarness';

// March 2027: the 9th is a Tuesday; the 3rd, 10th, 17th and 24th are Wednesdays.
const PLANNED = '2027-03-09';
const TODAY = '2027-02-20';
const NOTE = `${TASKS}/資料.md`;
const WEDNESDAYS = ['--type', 'weekly', '--weekday', '3'];

/** Only the clock: file locks and the like still run on real timers. */
function setToday(date: string): void {
  jest.useFakeTimers({
    now: at(date, '12:00:00'),
    doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
  });
}

describe('tco routinize on a task with a planned day (target_date)', () => {
  const box = new ExecutionSandbox();
  let taskId: string;

  beforeEach(async () => {
    setToday(TODAY);
    await box.setUp();
    taskId = (await cli(box, 'add', '資料', '--date', PLANNED, '--time', '07:00')).body.taskId as string;
  });
  afterEach(async () => {
    jest.useRealTimers();
    await box.tearDown();
  });

  const routinize = (...args: string[]) => cli(box, 'routinize', taskId, ...args);
  const note = () => readFileSync(box.path(NOTE), 'utf-8');
  const setLines = (lines: string) => writeFileSync(box.path(NOTE), note().replace(/^target_date:.*\n/m, lines));
  const warningCodes = (body: Record<string, unknown>) => ((body.warnings ?? []) as Array<{ code: string }>).map(({ code }) => code);

  const isListed = async (date: string) => (await box.list(date)).some(row => row.taskId === taskId);
  const messageOf = (body: Record<string, unknown>, code: string) =>
    (body.warnings as Array<{ code: string; message: string }>).find(warning => warning.code === code)?.message;

  /** No warning may name a day tco move hid, or a --start: that cuts off a routine that ends, or shifts one with an interval. */
  function expectFactsOnly(body: Record<string, unknown>): void {
    const message = messageOf(body, 'earlier-days-due');
    expect(message).toContain('the days of the rule before 2027-');
    expect(message).toContain('tco list <YYYY-MM-DD>');
    expect(new Set(message?.match(/\d{4}-\d{2}-\d{2}/g)).size).toBe(1);
    for (const warning of body.warnings as Array<{ message: string }>) expect(warning.message).not.toContain('--start');
  }

  /** The days of March 2027 from `from` to `to` that `tco list` shows the task on. */
  async function listedOn(from: number, to: number): Promise<number[]> {
    const days: number[] = [];
    for (let day = from; day <= to; day += 1) {
      if (await isListed(`2027-03-${String(day).padStart(2, '0')}`)) days.push(day);
    }
    return days;
  }

  describe('a task that was not a routine starts on its planned day', () => {
    it.each([
      ['daily', ['--type', 'daily'], [9, 10, 11, 12, 13, 14, 15, 16, 17, 18], []],
      ['weekly', WEDNESDAYS, [10, 17], ['planned-day-not-due']],
      ['monthly', ['--type', 'monthly', '--week', '2', '--weekday', '3'], [10], ['planned-day-not-due']],
      ['monthly_date', ['--type', 'monthly_date', '--monthday', '15'], [15], ['planned-day-not-due']],
    ])('%s: on the days of the rule from then on, and no other', async (_type, rule, days, warnings) => {
      const run = await routinize(...rule);

      expect(run.exitCode).toBeUndefined();
      expect(await listedOn(1, 18)).toEqual(days);
      expect(warningCodes(run.body)).toEqual(warnings);
      expect((await cli(box, 'show', taskId)).body).toMatchObject({ targetDate: null, routine: { start: PLANNED } });
    });

    it('names the day it no longer comes up on, for people too, and in a dry run that writes nothing', async () => {
      const before = diskTree(box);
      const dry = await routinize(...WEDNESDAYS, '--dry-run');
      expect(diskTree(box)).toEqual(before);

      const expected = [{ code: 'planned-day-not-due', path: NOTE, message: expect.stringContaining(PLANNED) as string }];
      expect(dry.body.warnings).toEqual(expected);

      jest.mocked(console.log).mockClear();
      await runCli(['node', 'tco', 'routinize', taskId, ...WEDNESDAYS, '--vault', box.vault]);
      const lines = jest.mocked(console.log).mock.calls.map(call => String(call[0]));
      expect(lines.at(-1)).toMatch(new RegExp(`^Warning: .*${PLANNED}`));
    });

    it('takes the planned day over an earlier routine_start left from when it was a routine', async () => {
      setLines(`target_date: ${PLANNED}\nisRoutine: false\nroutine_start: 2027-01-06\n`);
      await routinize('--type', 'daily');
      expect(await listedOn(5, 11)).toEqual([9, 10, 11]);
    });

    it('keeps a later routine_start left from when it was a routine', async () => {
      setLines(`target_date: ${PLANNED}\nisRoutine: false\nroutine_start: 2027-03-11\n`);
      const run = await routinize('--type', 'daily');
      expect(await listedOn(5, 13)).toEqual([11, 12, 13]);
      expect(warningCodes(run.body)).toEqual(['planned-day-not-due']);
    });
  });

  describe('an end date', () => {
    it('before the planned day writes nothing, and what the error says to run works', async () => {
      const before = diskTree(box);

      const refused = await routinize('--type', 'daily', '--end', '2027-03-07');

      expect(refused).toMatchObject({ exitCode: 1, body: { success: false, code: 'invalid_argument' } });
      expect(refused.body.error).toContain(`--end ${PLANNED} or later`);
      expect(refused.body.error).toContain('--start 2027-03-07 or earlier');
      expect(diskTree(box)).toEqual(before);

      const text = note();
      expect((await routinize('--type', 'daily', '--end', PLANNED)).body.success).toBe(true);
      expect(await listedOn(5, 11)).toEqual([9]);
      writeFileSync(box.path(NOTE), text);
      expect((await routinize('--type', 'daily', '--end', '2027-03-07', '--start', '2027-03-07')).body.success).toBe(true);
      expect(await listedOn(5, 11)).toEqual([7]);
    });

    it('is no error for a task without a planned day', async () => {
      setLines('');
      const run = await routinize('--type', 'daily', '--end', '2027-03-07');
      expect(run.body.success).toBe(true);
      expect(run.body).not.toHaveProperty('warnings');
    });

    it('left from when the task was a routine goes, and the routine runs on', async () => {
      setLines(`target_date: ${PLANNED}\nisRoutine: false\nroutine_end: 2027-03-02\n`);
      await routinize('--type', 'daily');
      expect(await listedOn(7, 12)).toEqual([9, 10, 11, 12]);
    });

    it('of a routine stays', async () => {
      await routinize('--type', 'daily', '--end', '2027-03-11');
      await routinize('--type', 'daily');
      expect(await listedOn(7, 13)).toEqual([9, 10, 11]);
    });
  });

  describe('a note that is a routine already', () => {
    it.each([
      ['with a routine_start', 'routine_start: 2027-03-01\n', '2027-03-01'],
      ['without one', '', undefined],
    ])('%s: keeps it, and the days between when one run was moved, and says so', async (_name, startLine, start) => {
      setLines(`isRoutine: true\nroutine_type: daily\nroutine_interval: 1\nroutine_enabled: true\n${startLine}`);
      await cli(box, 'move', taskId, '--from', '2027-03-05', '--date', '2027-03-08');
      expect(await listedOn(4, 9)).toEqual([8, 9]);

      const run = await routinize('--type', 'daily');

      expect(await listedOn(4, 9)).toEqual([4, 6, 7, 8, 9]);
      expect(warningCodes(run.body)).toEqual(['earlier-days-due']);
      expectFactsOnly(run.body);
      const { body } = await cli(box, 'show', taskId);
      expect(body.targetDate).toBeNull();
      expect((body.routine as { start?: string }).start).toBe(start);
    });

    it('says which day a moved run no longer comes up on', async () => {
      await routinize(...WEDNESDAYS, '--start', '2027-03-01');
      await cli(box, 'move', taskId, '--from', '2027-03-10', '--date', '2027-03-11');

      const run = await routinize('--type', 'weekly', '--weekday', '5');

      expect(await listedOn(1, 19)).toEqual([5, 12, 19]);
      expect(run.body.warnings).toEqual([
        { code: 'planned-day-not-due', path: NOTE, message: expect.stringContaining('2027-03-11') as string },
        { code: 'earlier-days-due', path: NOTE, message: expect.stringContaining('before 2027-03-11') as string },
      ]);
      expectFactsOnly(run.body);
    });

    it('gets no start date when it has none, and says so', async () => {
      // What tco wrote without --start before LEV-701: a routine that kept its target_date.
      setLines(`target_date: '${PLANNED}'\nisRoutine: true\nroutine_type: weekly\nroutine_interval: 1\nroutine_enabled: true\nroutine_weekday: 3\nweekday: 3\n`);
      expect(await listedOn(1, 18)).toEqual([9, 10, 17]);

      const run = await routinize(...WEDNESDAYS);

      expect(await listedOn(1, 18)).toEqual([3, 10, 17]);
      expect(warningCodes(run.body)).toEqual(['planned-day-not-due', 'earlier-days-due']);
      expectFactsOnly(run.body);
      expect((await cli(box, 'show', taskId)).body).toHaveProperty('targetDate', null);

      const started = await routinize(...WEDNESDAYS, '--start', PLANNED);
      expect(await listedOn(1, 18)).toEqual([10, 17]);
      expect(started.body).not.toHaveProperty('warnings');
    });

    it('comes up again from today when the days between begin today', async () => {
      setToday('2026-12-24');
      setLines('isRoutine: true\nroutine_type: daily\nroutine_interval: 1\nroutine_enabled: true\nroutine_start: 2026-12-14\n');
      await cli(box, 'move', taskId, '--from', '2026-12-25', '--date', '2027-01-13');
      expect(await isListed('2026-12-24')).toBe(false);

      const run = await routinize('--type', 'daily');

      expect(warningCodes(run.body)).toEqual(['earlier-days-due']);
      expectFactsOnly(run.body);
      expect(await isListed('2026-12-24')).toBe(true);
      expect(await isListed('2026-12-25')).toBe(false);
      expect(await isListed('2027-01-12')).toBe(true);
    });

    // Each was thrown off by a rerun with --start <moved to>, which the warning once told people to do.
    it.each([
      ['that ends before the day a run was moved to', ['--type', 'daily', '--start', '2027-03-01', '--end', '2027-03-07'], '2027-03-07', '2027-03-08',
        ['--type', 'daily'], [1, 2, 3, 4, 5, 6], ['planned-day-not-due', 'earlier-days-due']],
      ['every 2 weeks', [...WEDNESDAYS, '--interval', '2', '--start', '2027-03-03'], '2027-03-17', '2027-03-25',
        [...WEDNESDAYS, '--interval', '2', '--start', '2027-03-03'], [3, 31], ['planned-day-not-due', 'earlier-days-due']],
    ])('%s: a rerun as the warnings say leaves it on the days of its rule', async (_name, first, from, to, again, days, codes) => {
      await routinize(...first);
      await cli(box, 'move', taskId, '--from', from, '--date', to);

      const run = await routinize(...again);

      expect(warningCodes(run.body)).toEqual(codes);
      expectFactsOnly(run.body);
      expect(await listedOn(1, 31)).toEqual(days);
      expect((await routinize(...again)).body).not.toHaveProperty('warnings');
      expect(await listedOn(1, 31)).toEqual(days);
    });

    it('every 2 months: keeps its months', async () => {
      const rule = ['--type', 'monthly_date', '--monthday', '15', '--interval', '2', '--start', '2027-03-01'];
      await routinize(...rule);
      await cli(box, 'move', taskId, '--from', '2027-05-15', '--date', '2027-06-02');

      const run = await routinize(...rule);

      expectFactsOnly(run.body);
      const listed = await Promise.all(['2027-05-15', '2027-06-15', '2027-07-15', '2027-08-15', '2027-09-15'].map(isListed));
      expect(listed).toEqual([false, false, true, false, true]);
    });
  });

  it.each([
    ['a task that becomes a routine before its planned day', '', '2027-03-01'],
    ['a routine that starts on its planned day', 'isRoutine: true\nroutine_type: daily\n', PLANNED],
    ['a routine whose run was not moved, to start earlier', `isRoutine: true\nroutine_type: daily\nroutine_start: ${PLANNED}\n`, '2027-03-01'],
  ])('%s, as --start says: no warning', async (_name, lines, start) => {
    setLines(`target_date: ${PLANNED}\n${lines}`);
    const run = await routinize('--type', 'daily', '--start', start);
    expect(run.body.success).toBe(true);
    expect(run.body).not.toHaveProperty('warnings');
  });

  describe('no day left to come up on', () => {
    it.each([
      ['a task with a later routine_start left', 'isRoutine: false\nroutine_start: 2027-03-11\n', ['--type', 'daily', '--end', '2027-03-10'], '2027-03-11', '2027-03-11'],
      ['a run moved before the routine_start', 'isRoutine: true\nroutine_type: daily\nroutine_start: 2027-03-11\n', ['--type', 'daily', '--end', '2027-03-10'], '2027-03-11', '2027-03-11'],
      ['no day of the rule before the end', '', [...WEDNESDAYS, '--end', PLANNED], PLANNED, '2027-03-10'],
      ['a rule whose next day is weeks on', '', ['--type', 'monthly_date', '--monthday', '20', '--end', PLANNED], PLANNED, '2027-03-20'],
      ['every 2 weeks', '', [...WEDNESDAYS, '--interval', '2', '--start', '2027-03-04', '--end', '2027-03-10'], '2027-03-04', '2027-03-17'],
    ])('%s: says so with both dates, and a rerun with the --end it gives is enough', async (_name, lines, args, start, next) => {
      setLines(`target_date: ${PLANNED}\n${lines}`);

      const run = await routinize(...args);

      expect(await listedOn(1, 24)).toEqual([]);
      expect(run.body.success).toBe(true);
      expect(warningCodes(run.body)).toEqual(['planned-day-not-due', 'no-due-day']);
      expect(messageOf(run.body, 'no-due-day')).toContain(`from its start date ${start} to its end date ${args.at(-1)}`);

      expect(messageOf(run.body, 'no-due-day')).toContain(`--end ${next} or later`);
      expect(messageOf(run.body, 'no-due-day')).not.toContain('--start');

      await routinize(...args.slice(0, -1), next);
      expect(await listedOn(1, 24)).toEqual([Number(next.slice(-2))]);
    });

    it('says a hidden day stays off, for tco move may have hidden the next day it gives', async () => {
      await routinize(...WEDNESDAYS, '--start', '2027-03-04');
      await cli(box, 'move', taskId, '--from', '2027-03-10', '--date', '2027-03-08');

      const message = messageOf((await routinize(...WEDNESDAYS, '--end', '2027-03-09')).body, 'no-due-day');
      expect(message).toContain('--end 2027-03-10 or later');
      expect(message).toContain('stays off days it is hidden on, such as the day tco move took it from');

      await routinize(...WEDNESDAYS, '--end', '2027-03-10');
      expect(await listedOn(1, 24)).toEqual([]);
      await routinize(...WEDNESDAYS, '--end', '2027-03-17');
      expect(await listedOn(1, 24)).toEqual([17]);
    });

    it('gives a next day that is not over when the end date is', async () => {
      setLines(`target_date: ${PLANNED}\nisRoutine: true\nroutine_type: monthly_date\nroutine_monthday: 20\nroutine_start: 2027-01-21\n`);
      setToday('2027-03-05');
      const run = await routinize('--type', 'monthly_date', '--monthday', '20', '--end', '2027-02-15');
      expect(messageOf(run.body, 'no-due-day')).toContain('--end 2027-03-20 or later');
    });

    it('gives no day when there is none within a year', async () => {
      const run = await routinize('--type', 'monthly_date', '--monthday', '31', '--interval', '12', '--start', '2027-02-21', '--end', PLANNED);
      expect(messageOf(run.body, 'no-due-day')).toMatch(/to its end date 2027-03-09\.$/);
    });

    it.each([
      ['every 2 weeks', ['--type', 'weekly', '--weekday', '3', '--interval', '2', '--start', '2027-03-11'], '2027-03-24', '2027-03-23'],
      ['every 2 months', ['--type', 'monthly_date', '--monthday', '15', '--interval', '2', '--start', '2027-03-16'], '2027-05-15', '2027-05-14'],
      ['every 12 months', ['--type', 'monthly_date', '--monthday', '15', '--interval', '12', '--start', '2027-03-16'], '2028-03-15', '2028-03-14'],
    ])('%s: says so only when the end is before the first day', async (_name, args, firstDay, dayBefore) => {
      const before = note();
      const reached = await routinize(...args, '--end', firstDay);
      expect(await isListed(firstDay)).toBe(true);
      expect(warningCodes(reached.body)).not.toContain('no-due-day');

      writeFileSync(box.path(NOTE), before);
      const missed = await routinize(...args, '--end', dayBefore);
      expect(messageOf(missed.body, 'no-due-day')).toContain(`--end ${firstDay} or later`);
    });

    it('says nothing when the first day is more than a year on, where tco stops looking', async () => {
      const run = await routinize('--type', 'monthly_date', '--monthday', '15', '--interval', '24', '--start', '2027-03-16', '--end', '2029-03-15');
      expect(await isListed('2029-03-15')).toBe(true);
      expect(warningCodes(run.body)).toEqual(['planned-day-not-due']);
    });

    it('says nothing for a task without a planned day', async () => {
      setLines('');
      const run = await routinize(...WEDNESDAYS, '--start', PLANNED, '--end', PLANNED);
      expect(await listedOn(1, 18)).toEqual([]);
      expect(run.body).not.toHaveProperty('warnings');
    });
  });

  describe('a planned day that is over', () => {
    it.each([
      ['a task that was not a routine', ''],
      ['a routine', 'isRoutine: true\nroutine_type: daily\n'],
    ])('%s: is no news, but today is', async (_name, lines) => {
      setLines(`target_date: ${PLANNED}\n${lines}`);
      const before = note();
      setToday('2027-03-10');
      expect((await routinize('--type', 'weekly', '--weekday', '5')).body).not.toHaveProperty('warnings');

      writeFileSync(box.path(NOTE), before);
      setToday(PLANNED);
      expect(warningCodes((await routinize('--type', 'weekly', '--weekday', '5')).body)).toEqual(['planned-day-not-due']);
    });
  });
});
