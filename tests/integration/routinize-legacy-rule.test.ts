import { readFileSync, writeFileSync } from 'node:fs';
import { RoutineService } from '../../src/services/RoutineService';
import { ExecutionSandbox, at } from './execution-sandbox';
import { cli, TASKS, yaml12Frontmatter } from './externalHarness';

// March 2027 starts on a Monday, April 2027 on a Thursday.
const TODAY = '2027-02-20';
const NOTE = `${TASKS}/資料.md`;
const LEGACY_MONTHLY = 'monthly_week: 0\nmonthly_weekday: 1\nmonthly_weeks:\n  - 1\nmonthly_weekdays:\n  - 1\n';

const march = (...days: number[]) => days.map(day => `2027-03-${String(day).padStart(2, '0')}`);
const april = (...days: number[]) => days.map(day => `2027-04-${String(day).padStart(2, '0')}`);
const TWO_MONTHS = [...march(...Array.from({ length: 31 }, (_, i) => i + 1)), ...april(...Array.from({ length: 30 }, (_, i) => i + 1))];

const SECOND_WEDNESDAY = ['--type', 'monthly', '--week', '2', '--weekday', '3'];

/** Each new rule, and its days in March and April 2027 read off a calendar. */
const NEW_RULES: Array<[string[], string[]]> = [
  [['--type', 'daily'], TWO_MONTHS],
  [['--type', 'weekly', '--weekday', '3'], [...march(3, 10, 17, 24, 31), ...april(7, 14, 21, 28)]],
  [['--type', 'weekly', '--weekday', '0,5'], [...march(5, 7, 12, 14, 19, 21, 26, 28), ...april(2, 4, 9, 11, 16, 18, 23, 25, 30)]],
  [SECOND_WEDNESDAY, [...march(10), ...april(14)]],
  [['--type', 'monthly', '--week', 'last', '--weekday', '5'], [...march(26), ...april(30)]],
  [['--type', 'monthly', '--week', '2,last', '--weekday', '2,4'], [...march(9, 11, 25, 30), ...april(8, 13, 27, 29)]],
  [['--type', 'monthly_date', '--monthday', '15'], [...march(15), ...april(15)]],
  [['--type', 'monthly_date', '--monthday', 'last'], [...march(31), ...april(30)]],
  [['--type', 'monthly_date', '--monthday', '1,20'], [...march(1, 20), ...april(1, 20)]],
];

/** The frontmatter lines a rule left in the note, as tco, the plugin and older versions of it wrote them. */
const OLD_RULES: Array<[string, string]> = [
  ['daily', 'routine_type: daily\n'],
  ['weekly', 'routine_type: weekly\nroutine_weekday: 1\nweekday: 1\n'],
  ['weekly on several days', 'routine_type: weekly\nroutine_weekdays:\n  - 1\n  - 2\nweekdays:\n  - 1\n  - 2\n'],
  ['weekly, only the older fields', 'routine_type: weekly\nweekday: 1\nweekdays: [1, 2]\n'],
  ['the older type weekdays', 'routine_type: weekdays\n'],
  ['the older type weekends', 'routine_type: weekends\nweekdays: [0, 6]\n'],
  ['monthly', 'routine_type: monthly\nroutine_week: 1\nroutine_weekday: 1\n'],
  ['monthly as the plugin saves it', 'routine_type: monthly\nroutine_week: last\nroutine_weekday: 1\nroutine_weeks:\n  - last\nroutine_weekdays:\n  - 1\n'],
  ['monthly, only the older single fields', 'routine_type: monthly\nmonthly_week: 0\nmonthly_weekday: 1\n'],
  ['monthly, only the older lists', 'routine_type: monthly\nmonthly_weeks:\n  - 1\n  - last\nmonthly_weekdays:\n  - 1\n  - 2\n'],
  ['the second Wednesday as tco wrote it before LEV-709', `routine_type: monthly\nroutine_week: 2\nroutine_weekday: 3\n${LEGACY_MONTHLY}`],
  ['monthly_date', 'routine_type: monthly_date\nroutine_monthday: 10\n'],
  ['monthly_date on several days', 'routine_type: monthly_date\nroutine_monthdays:\n  - 10\n  - last\n'],
  ['a field of every rule at once', 'routine_type: weekends\nroutine_weekday: 1\nroutine_weekdays: [1]\nweekday: 1\nweekdays: [1]\n' +
  'routine_week: 1\nroutine_weeks: [1]\nroutine_monthday: 10\nroutine_monthdays: [10]\n' + LEGACY_MONTHLY],
];

describe('tco routinize on a note that keeps fields of an earlier rule (LEV-709)', () => {
  const box = new ExecutionSandbox();
  let taskId: string;
  let created: string;

  beforeEach(async () => {
    // Only the clock: file locks and the like still run on real timers.
    jest.useFakeTimers({
      now: at(TODAY, '12:00:00'),
      doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
    });
    await box.setUp();
    taskId = (await cli(box, 'add', '資料', '--date', '2027-03-10', '--time', '07:00')).body.taskId as string;
    created = note();
  });
  afterEach(async () => {
    jest.useRealTimers();
    await box.tearDown();
  });

  const note = () => readFileSync(box.path(NOTE), 'utf-8');
  const setLines = (lines: string) => writeFileSync(box.path(NOTE), created.replace(/^target_date:.*\n/m, lines));
  const routinize = (...args: string[]) => cli(box, 'routinize', taskId, ...args);
  const isListed = async (date: string) => (await box.list(date)).some(row => row.taskId === taskId);
  const warningCodes = (body: Record<string, unknown>) => ((body.warnings ?? []) as Array<{ code: string }>).map(({ code }) => code);

  it('tco list shows it on the second Wednesday asked for, not on the first Monday of the older fields', async () => {
    setLines(`isRoutine: true\nroutine_enabled: true\nroutine_interval: 1\nroutine_type: monthly\n${LEGACY_MONTHLY}`);
    expect([await isListed('2027-03-01'), await isListed('2027-03-10')]).toEqual([true, false]);

    const run = await routinize(...SECOND_WEDNESDAY);

    expect(run.exitCode).toBeUndefined();
    expect(run.body.success).toBe(true);
    expect([await isListed('2027-03-01'), await isListed('2027-03-10')]).toEqual([false, true]);
  });

  describe.each(OLD_RULES)('from %s', (_name, lines) => {
    it.each([['a routine', true], ['a task taken out of its routine', false]])('%s comes up on the days of each new rule, and no other', async (_state, isRoutine) => {
      for (const [args, days] of NEW_RULES) {
        setLines(`isRoutine: ${isRoutine}\nroutine_enabled: true\nroutine_interval: 1\n${lines}`);

        expect((await routinize(...args)).body).toMatchObject({ success: true });

        const rule = RoutineService.parseFrontmatter(yaml12Frontmatter(note()) ?? undefined);
        expect([args, TWO_MONTHS.filter(date => RoutineService.isDue(date, rule))]).toEqual([args, days]);
      }
    });
  });

  it('leaves the same note as from a plain task, with the lines that are no rule as they were', async () => {
    const other = 'project: "[[企画]]"\nmonthly_goal: 3\n';
    for (const [args] of NEW_RULES) {
      setLines(other);
      await routinize(...args);
      const plain = yaml12Frontmatter(note());

      setLines(`isRoutine: true\n${OLD_RULES.at(-1)![1]}${other}`);
      await routinize(...args);

      expect(yaml12Frontmatter(note())).toEqual(plain);
      expect(note()).toContain(other);
      expect(note().split('---\n').slice(2)).toEqual(created.split('---\n').slice(2));
    }
  });

  describe('the warnings go by the new rule, not by the older fields', () => {
    const legacy = (dates: string) => setLines(`isRoutine: true\nroutine_type: monthly\n${LEGACY_MONTHLY}${dates}`);

    it('is silent when the planned day is the first day of the new rule', async () => {
      legacy('target_date: 2027-03-10\nroutine_start: 2027-02-20\n');
      expect((await routinize(...SECOND_WEDNESDAY)).body).not.toHaveProperty('warnings');
    });

    it('tells of a planned day only the older fields had, and of the days before it', async () => {
      legacy('target_date: 2027-04-05\nroutine_start: 2027-02-20\n');
      expect(warningCodes((await routinize(...SECOND_WEDNESDAY)).body)).toEqual(['planned-day-not-due', 'earlier-days-due']);
    });

    it('tells when only the older fields had a day before the end', async () => {
      legacy('target_date: 2027-03-01\nroutine_start: 2027-02-25\nroutine_end: 2027-03-09\n');
      expect(warningCodes((await routinize(...SECOND_WEDNESDAY)).body)).toEqual(['planned-day-not-due', 'no-due-day']);
      expect(await isListed('2027-03-01')).toBe(false);
    });
  });
});
