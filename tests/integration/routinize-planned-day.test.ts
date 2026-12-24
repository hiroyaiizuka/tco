import { readFileSync, writeFileSync } from 'node:fs';
import { runCli } from '../../src/cli';
import { ExecutionSandbox } from './execution-sandbox';
import { cli, diskTree, TASKS } from './externalHarness';

// March 2027: the 9th is a Tuesday; the 3rd, 10th, 17th and 24th are Wednesdays.
const PLANNED = '2027-03-09';
const NOTE = `${TASKS}/資料.md`;
const WEDNESDAYS = ['--type', 'weekly', '--weekday', '3'];

describe('tco routinize on a task with a planned day (target_date)', () => {
  const box = new ExecutionSandbox();
  let taskId: string;

  beforeEach(async () => {
    await box.setUp();
    taskId = (await cli(box, 'add', '資料', '--date', PLANNED, '--time', '07:00')).body.taskId as string;
  });
  afterEach(() => box.tearDown());

  const routinize = (...args: string[]) => cli(box, 'routinize', taskId, ...args);
  const note = () => readFileSync(box.path(NOTE), 'utf-8');
  const setLines = (lines: string) => writeFileSync(box.path(NOTE), note().replace(/^target_date:.*\n/m, lines));
  const warningCodes = (body: Record<string, unknown>) => ((body.warnings ?? []) as Array<{ code: string }>).map(({ code }) => code);

  /** The days of March 2027 from `from` to `to` that `tco list` shows the task on. */
  async function listedOn(from: number, to: number): Promise<number[]> {
    const days: number[] = [];
    for (let day = from; day <= to; day += 1) {
      const rows = await box.list(`2027-03-${String(day).padStart(2, '0')}`);
      if (rows.some(row => row.taskId === taskId)) days.push(day);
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
      ['with a routine_start', 'routine_start: 2027-03-01\n', '2027-03-01', []],
      ['without one', '', undefined, ['routine-without-start']],
    ])('%s: keeps it, and the days between when one run was moved', async (_name, startLine, start, warnings) => {
      setLines(`isRoutine: true\nroutine_type: daily\nroutine_interval: 1\nroutine_enabled: true\n${startLine}`);
      await cli(box, 'move', taskId, '--from', '2027-03-05', '--date', '2027-03-08');
      expect(await listedOn(4, 9)).toEqual([8, 9]);

      const run = await routinize('--type', 'daily');

      expect(await listedOn(4, 9)).toEqual([4, 6, 7, 8, 9]);
      expect(warningCodes(run.body)).toEqual(warnings);
      const { body } = await cli(box, 'show', taskId);
      expect(body.targetDate).toBeNull();
      expect((body.routine as { start?: string }).start).toBe(start);
    });

    it('says which day a moved run no longer comes up on', async () => {
      await routinize(...WEDNESDAYS, '--start', '2027-03-01');
      await cli(box, 'move', taskId, '--from', '2027-03-10', '--date', '2027-03-11');

      const run = await routinize('--type', 'weekly', '--weekday', '5');

      expect(await listedOn(8, 19)).toEqual([12, 19]);
      expect(run.body.warnings).toEqual([{ code: 'planned-day-not-due', path: NOTE, message: expect.stringContaining('2027-03-11') as string }]);
    });

    it('gets no start date when it has none, and says so with the way to give one', async () => {
      // What tco wrote without --start before LEV-701: a routine that kept its target_date.
      setLines(`target_date: '${PLANNED}'\nisRoutine: true\nroutine_type: weekly\nroutine_interval: 1\nroutine_enabled: true\nroutine_weekday: 3\nweekday: 3\n`);
      expect(await listedOn(1, 18)).toEqual([9, 10, 17]);

      const run = await routinize(...WEDNESDAYS);

      expect(await listedOn(1, 18)).toEqual([3, 10, 17]);
      expect(warningCodes(run.body)).toEqual(['planned-day-not-due', 'routine-without-start']);
      expect((run.body.warnings as Array<{ message: string }>)[1].message).toContain('--start');
      expect((await cli(box, 'show', taskId)).body).toHaveProperty('targetDate', null);

      const started = await routinize(...WEDNESDAYS, '--start', PLANNED);
      expect(await listedOn(1, 18)).toEqual([10, 17]);
      expect(started.body).not.toHaveProperty('warnings');
    });
  });
});
