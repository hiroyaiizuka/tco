import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ExecutionSandbox, LOG, at, type CommandRun } from './execution-sandbox';
import { showCommand } from '../../src/commands/show';
import { FrontmatterService, noteBody } from '../../src/services/FrontmatterService';
import { VaultService } from '../../src/services/VaultService';

const DAILY = 'tc-task-daily-001';
const WEEKLY = 'tc-task-weekly-001';
const DAY = '2026-02-26'; // a Thursday
const INSTANCE = `${DAILY}::${DAY}`;
const TOP_KEYS = [
  'success', 'taskId', 'name', 'title', 'filePath', 'frontmatter', 'body', 'scheduledTime', 'estimatedMinutes', 'project',
  'projectPath', 'reminderTime', 'isRoutine', 'isAiTask', 'routine', 'targetDate', 'date', 'instances', 'shownOnDate', 'ai', 'lastAiRun', 'actions', 'parent', 'subtasks',
  'externalSource', 'externalId',
];

type Body = Record<string, unknown> & { instances: Array<Record<string, unknown>> };

describe('tco show', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

  async function show(taskId: string, date = DAY, now = at(DAY, '10:00:00')): Promise<{ exitCode: number | undefined; body: Body }> {
    const run = await box.show(taskId, now, date);
    return { exitCode: run.exitCode, body: run.body as Body };
  }

  it('shows a one-off task: its note, no routine, and the row list shows that day', async () => {
    const { exitCode, body } = await show(DAILY);

    expect(exitCode).toBeUndefined();
    expect(Object.keys(body)).toEqual(TOP_KEYS);
    const [listed] = (await box.list(DAY)).filter(row => row.taskId === DAILY);
    expect(body).toEqual({
      success: true,
      taskId: DAILY,
      name: 'daily-task',
      title: 'daily-task',
      filePath: 'TaskChute/Task/daily-task.md',
      frontmatter: { target_date: DAY, taskId: DAILY, scheduled_time: '09:00', tags: ['task'] },
      body: '\n# Daily Task\n',
      scheduledTime: '09:00',
      estimatedMinutes: null,
      project: null,
      projectPath: null,
      reminderTime: null,
      isRoutine: false,
      isAiTask: false,
      routine: null,
      targetDate: DAY,
      date: DAY,
      instances: [listed],
      shownOnDate: true,
      ai: null,
      lastAiRun: null,
      actions: [],
      parent: null,
      subtasks: [],
      externalSource: null,
      externalId: null,
    });
    expect(body.instances[0]).toMatchObject({ instanceId: INSTANCE, state: 'idle', slotKey: '8:00-12:00', comments: [] });
  });

  it('defaults --date to the day of the clock', async () => {
    const { body } = await box.show(DAILY, at('2026-02-27', '08:00:00'));

    expect(body).toMatchObject({ date: '2026-02-27', instances: [], shownOnDate: false });
  });

  it('shows a weekly routine with its rule, and no rows on a day it is not due', async () => {
    const due = await show(WEEKLY);
    const notDue = await show(WEEKLY, '2026-02-25');

    expect(due.body).toMatchObject({ isRoutine: true, targetDate: null, shownOnDate: true });
    expect(due.body.routine).toEqual({ type: 'weekly', interval: 1, start: '2026-01-01', enabled: true, weekday: 4 });
    expect(due.body.instances).toHaveLength(1);
    expect(notDue.exitCode).toBeUndefined();
    expect(notDue.body).toMatchObject({ date: '2026-02-25', instances: [], shownOnDate: false });
    expect(notDue.body.routine).toEqual(due.body.routine);
    expect(await box.showText(WEEKLY, at(DAY, '10:00:00'), '2026-02-25'))
      .toContain('routine    Every week on Thu, from 2026-01-01');
  });

  it('shows a monthly routine and leaves out the rule keys it does not use', async () => {
    await box.write('TaskChute/Task/monthly.md', [
      '---',
      'taskId: tc-task-monthly-001',
      'isRoutine: true',
      'routine_type: monthly',
      'routine_interval: 2',
      'routine_weeks: [2, last]',
      'routine_weekdays: [5, 1]',
      'routine_start: "2026-02-01"',
      'routine_end: "2026-12-31"',
      'estimatedMinutes: 45',
      'project: "[[Project A]]"',
      'projectPath: Projects/Project A.md',
      '---',
      'Monthly body',
      '',
    ].join('\n'));

    const due = await show('tc-task-monthly-001', '2026-02-27'); // last Friday of February
    const routine = due.body.routine as Record<string, unknown>;

    expect(routine).toEqual({
      type: 'monthly', interval: 2, start: '2026-02-01', end: '2026-12-31', enabled: true,
      weekSet: [2, 'last'], monthWeekdaySet: [1, 5],
    });
    expect(Object.keys(routine)).toEqual(['type', 'interval', 'start', 'end', 'enabled', 'weekSet', 'monthWeekdaySet']);
    expect(due.body).toMatchObject({
      estimatedMinutes: 45, project: '[[Project A]]', projectPath: 'Projects/Project A.md', body: 'Monthly body\n', shownOnDate: true,
    });
    expect((await show('tc-task-monthly-001', '2026-03-27')).body.shownOnDate).toBe(false); // off month (interval 2)
    expect(await box.showText('tc-task-monthly-001', at(DAY, '10:00:00'), '2026-02-27'))
      .toContain('routine    Every 2 months on the 2nd/last Mon/Fri, from 2026-02-01, until 2026-12-31');
  });

  it('describes a monthly-by-date routine in words', async () => {
    await box.write('TaskChute/Task/payday.md', [
      '---', 'taskId: tc-task-payday', 'isRoutine: true', 'routine_type: monthly_date', 'routine_monthdays: [last, 1, 15]',
      'routine_enabled: false', '---', '',
    ].join('\n'));

    const { body } = await show('tc-task-payday');

    expect(body.routine).toEqual({ type: 'monthly_date', interval: 1, enabled: false, monthDaySet: [1, 15, 'last'] });
    expect(await box.showText('tc-task-payday', at(DAY, '10:00:00')))
      .toContain('routine    Every month on the 1st/15th/last day (disabled)');
  });

  it('lists a running instance with its comments', async () => {
    await box.start(DAILY, at(DAY, '09:00:00'));
    await box.comment(DAILY, 'half way', at(DAY, '09:10:00'));

    const { body } = await show(DAILY);

    expect(body.instances).toEqual([expect.objectContaining({
      instanceId: INSTANCE, state: 'running', startTime: '09:00:00', comments: [expect.objectContaining({ text: 'half way' })],
    })]);
    const text = await box.showText(DAILY, at(DAY, '10:00:00'));
    expect(text).toContain('  running 09:00  [8:00-12:00]  💬1');
  });

  it('lists a done instance with its review', async () => {
    await box.start(DAILY, at(DAY, '09:00:00'));
    await box.stop(DAILY, at(DAY, '09:30:00'), undefined, { comment: 'done', focus: '4', energy: '3' });

    const { body } = await show(DAILY);

    expect(body.instances).toEqual([expect.objectContaining({
      state: 'done', actualMinutes: 30, executionComment: 'done', focusLevel: 4, energyLevel: 3,
    })]);
  });

  it('prints unquoted YAML dates and times as written', async () => {
    await box.write('TaskChute/Task/dated.md', [
      '---', 'taskId: tc-task-dated', 'target_date: 2026-02-26', 'due: [2026-03-01]', 'at: 2026-02-26T10:00:00Z', 'mid: 2026-02-26T00:00:00Z', 'start: 09:55',
      'scheduled_time: 10:30', 'late: 9:05', 'stamp: !!timestamp 2026-02-26', 'tagged: !!int 10:30', 'n: 12', '---', '',
    ].join('\n'));

    const { body } = await show('tc-task-dated');

    expect(body.frontmatter).toEqual({
      taskId: 'tc-task-dated', target_date: DAY, due: ['2026-03-01'], at: '2026-02-26T10:00:00Z', mid: '2026-02-26T00:00:00Z', start: '09:55',
      scheduled_time: '10:30', late: '9:05', stamp: '2026-02-26T00:00:00.000Z', tagged: 630, n: 12,
    });
    expect(body).toMatchObject({ targetDate: DAY, shownOnDate: true });
  });

  it('leaves out the rows of a copied note that kept the taskId', async () => {
    await box.write('TaskChute/Task/zz-copy.md', `---\ntaskId: ${DAILY}\ntarget_date: "2026-03-01"\n---\n`);

    const original = await show(DAILY, '2026-03-01');

    expect(original.body).toMatchObject({ filePath: 'TaskChute/Task/daily-task.md', instances: [], shownOnDate: false });
    expect((await box.list('2026-03-01')).filter(row => row.taskId === DAILY)).toHaveLength(1);
  });

  it('keeps a logged run of this taskId whose note was renamed', async () => {
    await box.writeJson(`TaskChute/Log/2026-02-tasks.json`, { taskExecutions: { [DAY]: [{
      taskTitle: 'old name', taskPath: 'TaskChute/Task/old name.md', taskId: DAILY, instanceId: 'inst-old',
      startTime: '07:00:00', stopTime: '07:20:00', durationSec: 1200,
    }] } });

    const { body } = await show(DAILY);

    expect(body.instances.map(row => [row.name, row.state])).toEqual([['old name', 'done'], ['daily-task', 'idle']]);
    expect(await box.showText(DAILY, at(DAY, '10:00:00'))).toContain('done 07:00-07:20 (20m)  [0:00-8:00]  (as "old name")');
  });

  it('says when a rule matches no day, and drops an interval isDue ignores', async () => {
    await box.write('TaskChute/Task/odd.md', [
      '---', 'taskId: tc-task-odd', 'isRoutine: true', 'routine_type: daily', 'routine_interval: 2', '---', '',
    ].join('\n'));
    await box.write('TaskChute/Task/noday.md', [
      '---', 'taskId: tc-task-noday', 'isRoutine: true', 'routine_type: weekly', '---', '',
    ].join('\n'));
    await box.write('TaskChute/Task/everymonth.md', [
      '---', 'taskId: tc-task-everymonth', 'isRoutine: true', 'routine_type: monthly', 'routine_interval: 3',
      'routine_week: 1', '---', '',
    ].join('\n'));

    expect(await box.showText('tc-task-odd', at(DAY, '10:00:00'))).toContain('routine    Every 2 days (matches no day: an interval needs a start date)');
    expect(await box.showText('tc-task-noday', at(DAY, '10:00:00'))).toContain('routine    Every week (matches no day: no weekday)');
    expect(await box.showText('tc-task-everymonth', at(DAY, '10:00:00')))
      .toContain('routine    Every month on the 1st (matches no day: no weekday)');
  });

  it('fails with exit 1 for a taskId no note has, and for a malformed one', async () => {
    const missing = await show('tc-task-nope');
    const malformed = await show('../etc');

    expect(missing).toEqual({ exitCode: 1, body: { success: false, error: 'Task not found: tc-task-nope', code: 'not_found' } });
    expect(malformed.exitCode).toBe(1);
    expect(malformed.body.success).toBe(false);
  });

  describe('body', () => {
    it('is empty for a note with only frontmatter', async () => {
      await box.write('TaskChute/Task/bare.md', '---\ntaskId: tc-task-bare\n---\n');

      expect((await show('tc-task-bare')).body.body).toBe('');
      expect(await box.showText('tc-task-bare', at(DAY, '10:00:00'))).toMatch(/Body:\n {2}\(empty\)$/);
    });

    it('ends in exactly one newline', () => {
      expect(noteBody('a\n\n\n')).toBe('a\n');
      expect(noteBody('a\r\nb\r\n\r\n')).toBe('a\nb\n');
      expect(noteBody('a')).toBe('a\n');
      expect(noteBody('\n\n')).toBe('');
      expect(noteBody('')).toBe('');
    });

    it('is the whole text of a note without frontmatter', () => {
      const { content } = new FrontmatterService(new VaultService(box.vault)).parseString('# Title\n\ntext\n\n');

      expect(noteBody(content)).toBe('# Title\n\ntext\n');
    });

    it('shows the first 20 lines and counts the rest', async () => {
      const lines = Array.from({ length: 23 }, (_, i) => `line ${i + 1}`);
      await box.write('TaskChute/Task/long.md', `---\ntaskId: tc-task-long\n---\n${lines.join('\n')}\n`);

      const text = await box.showText('tc-task-long', at(DAY, '10:00:00'));

      expect(text).toContain('  line 20\n  … (+3 lines)');
      expect(text).not.toContain('line 21');
    });
  });

  describe('running, without --date (LEV-637)', () => {
    const ROUTINE = 'tc-task-routine-001';
    const timerOf = (date: string, startTime: Date): Record<string, unknown> => ({
      date, taskTitle: 'routine-task', taskPath: 'TaskChute/Task/routine-task.md', taskId: ROUTINE,
      instanceId: `${ROUTINE}::${date}`, startTime: startTime.toISOString(), slotKey: '16:00-0:00', isRoutine: true,
    });
    const states = ({ body }: CommandRun): unknown => ({
      date: body.date, rows: (body as Body).instances.map(row => [row.instanceId, row.state, row.startTime]),
    });
    const cutShort = (month: string): Promise<void> => box.write(`${LOG}/${month}-tasks.json`, '{"taskExecutions":');

    it.each([
      ['a one-off task', DAILY, '2026-02-26', '2026-02-27'],
      ['a daily routine', ROUTINE, '2026-02-26', '2026-02-27'],
      ['a one-off task, over the end of a month', DAILY, '2026-02-28', '2026-03-01'],
      ['a daily routine, over the end of a month', ROUTINE, '2026-02-28', '2026-03-01'],
    ])('shows the row of the day the timer began, as with --date: %s', async (_name, taskId, began, next) => {
      if (taskId === DAILY) await box.write('TaskChute/Task/daily-task.md', `---\ntaskId: ${DAILY}\ntarget_date: "${began}"\n---\n`);
      await box.start(taskId, at(began, '23:50:00'));
      await box.comment(taskId, 'half way', at(began, '23:55:00'));
      const now = at(next, '00:10:00');

      const shown = await box.show('running', now);

      expect(shown.exitCode).toBeUndefined();
      expect(states(shown)).toEqual({ date: began, rows: [[`${taskId}::${began}`, 'running', '23:50:00']] });
      expect(shown).toEqual(await box.show('running', now, began));
      expect(await box.showText('running', now)).toContain(`On ${began}:\n  running 23:50  [16:00-0:00]  💬1\n`);
    });

    it('shows today for the same timer when the task is given by its taskId or title', async () => {
      await box.start(ROUTINE, at(DAY, '23:50:00'));

      for (const selector of [ROUTINE, 'title:routine-task']) {
        expect(states(await box.show(selector, at('2026-02-27', '00:10:00'))))
          .toEqual({ date: '2026-02-27', rows: [[`${ROUTINE}::2026-02-27`, 'idle', null]] });
      }
    });

    it.each([['yesterday', 0], ['today', 1]])('shows today when the task runs since yesterday and since today, the timer of %s first', async (_first, turn) => {
      const timers = [timerOf('2026-02-28', at('2026-02-28', '23:50:00')), timerOf('2026-03-01', at('2026-03-01', '00:05:00'))];
      await box.writeJson(`${LOG}/running-task.json`, turn ? timers.reverse() : timers);
      const shown = await box.show('running', at('2026-03-01', '00:10:00'));

      expect(states(shown)).toEqual({ date: '2026-03-01', rows: [[`${ROUTINE}::2026-03-01`, 'running', '00:05:00']] });

      await cutShort('2026-02');
      expect(await box.show('running', at('2026-03-01', '00:10:00'))).toEqual(shown);
    });

    it('goes by the execution log of the day the timer began, not of today', async () => {
      const now = at('2026-03-01', '00:10:00');
      await box.start(ROUTINE, at('2026-02-28', '23:50:00'));

      await cutShort('2026-03');
      expect(states(await box.show('running', now))).toEqual({ date: '2026-02-28', rows: [[`${ROUTINE}::2026-02-28`, 'running', '23:50:00']] });

      await cutShort('2026-02');
      expect(await box.show('running', now)).toEqual({
        exitCode: 1,
        body: { success: false, code: 'io_error', error: expect.stringContaining(`Execution log snapshot is broken: ${LOG}/2026-02-tasks.json`) as string },
      });
    });
  });

  describe('running, whose row is not on the list of the day (LEV-708)', () => {
    const PATH = 'TaskChute/Task/daily-task.md';
    const COPY = `${PATH}_${DAY}_1772064900000_def456`;
    const NOW = at(DAY, '10:00:00');
    const timerOf = (instanceId: string, taskPath = PATH) =>
      ({ date: DAY, taskTitle: 'daily-task', taskPath, taskId: DAILY, instanceId, startTime: at(DAY, '09:00:00').toISOString(), slotKey: '8:00-12:00' });
    const running = (...timers: unknown[]) => box.writeJson(`${LOG}/running-task.json`, timers);
    async function onTheDay(value: Record<string, unknown[]>): Promise<void> {
      const file = `${LOG}/2026-02-state.json`;
      const state = await box.readJson<{ days: Record<string, Record<string, unknown>> }>(file);
      Object.assign(state.days[DAY], value);
      await box.writeJson(file, state);
    }
    const copied = { duplicatedInstances: [{ instanceId: COPY, originalPath: PATH, originalTaskId: DAILY, slotKey: 'none', createdMillis: 5 }] };
    const deleted = (...instanceIds: string[]) =>
      ({ deletedInstances: instanceIds.map(instanceId => ({ path: PATH, deletionType: 'temporary', deletedAt: 5, taskId: DAILY, instanceId })) });

    /** What `tco show` warns of on stderr. It succeeds, with the same warning beside --json and none in the JSON. */
    async function warned(selector = 'running', date?: string): Promise<string[]> {
      const { stdout, stderr } = await box.text(services => showCommand(services, selector, { json: true, date }, NOW));
      expect(Object.keys(JSON.parse(stdout) as Body)).toEqual(TOP_KEYS);
      expect((await box.text(services => showCommand(services, selector, { json: false, date }, NOW))).stderr).toBe(stderr);
      expect(jest.mocked(process.exit)).not.toHaveBeenCalled();
      return stderr === '' ? [] : stderr.split('\n');
    }

    it.each([
      ['the row was deleted while it ran', async () => {
        await onTheDay(deleted(INSTANCE));
        await running(timerOf(INSTANCE));
      }],
      ['the row was deleted, and a duplicate runs that is on the list', async () => {
        await onTheDay({ ...copied, ...deleted(INSTANCE) });
        await running(timerOf(COPY), timerOf(INSTANCE));
      }],
      ['the same, the other way round in the file', async () => {
        await onTheDay({ ...copied, ...deleted(INSTANCE) });
        await running(timerOf(INSTANCE), timerOf(COPY));
      }],
      ['a deleted duplicate runs, and the row of the task is to do', async () => {
        await onTheDay({ ...copied, ...deleted(COPY) });
        await running(timerOf(COPY));
      }],
      ['it is the row of another note with the taskId', async () => {
        await box.write('TaskChute/Task/a-first.md', await box.readText(PATH));
        await running(timerOf(`${PATH}_${DAY}_base`));
      }],
      ['the row under its ID is of another note with the taskId', async () => {
        await box.write('TaskChute/Task/a-first.md', await box.readText(PATH));
        await running(timerOf(INSTANCE));
      }],
    ])('warns of it once, with the day of the timer: %s', async (_name, make) => {
      await make();

      const warnings = await warned();

      expect(warnings).toEqual([`Warning: The running row of ${DAILY} on ${DAY}, whose timer points at ${PATH}, is not among the rows shown here.`]);
      expect(await warned('running', DAY)).toEqual(warnings);
      expect([await warned(DAILY), await warned('title:daily-task')]).toEqual([[], []]);
    });

    it('says nothing while the row is on the list, a duplicate\'s and one of an older plugin without an instanceId too', async () => {
      await onTheDay(copied);
      for (const timers of [[timerOf(INSTANCE)], [timerOf(COPY)], [timerOf(COPY), timerOf(INSTANCE)], [{ ...timerOf(INSTANCE), instanceId: undefined }]]) {
        await running(...timers);

        expect(await warned()).toEqual([]);
      }
    });

    it.each([
      ['the only note was renamed', 'TaskChute/Task/new name.md', PATH, false],
      ['two notes, the first timed, its path in NFD', 'TaskChute/Task/a-が.md', 'TaskChute/Task/a-が.md'.normalize('NFD'), true],
      ['two notes, and the timer points at neither', 'TaskChute/Task/a-first.md', 'TaskChute/Task/gone.md', true],
      ['two notes, and the timer points out of the vault', 'TaskChute/Task/a-first.md', '../gone.md', true],
    ])('says nothing of the row under its ID when no other note with the taskId is the timed one: %s', async (_name, first, timed, two) => {
      await box.write(first, await box.readText(PATH));
      if (!two) await box.remove(PATH);
      await running(timerOf(INSTANCE, timed));

      expect(await warned()).toEqual([]);
    });

    it('says nothing of a timer of another day than the one it shows', async () => {
      const before = '2026-02-25';
      await running({ ...timerOf(`${DAILY}::${before}`), date: before }, timerOf(INSTANCE));

      expect(await warned()).toEqual([]);
    });
  });

  describe('writes nothing', () => {
    it('leaves the vault and HOME as they were, and issues no deviceId', async () => {
      const before = await box.files();

      await show(DAILY);
      await show(WEEKLY, '2026-03-05');
      await box.showText(DAILY, at(DAY, '10:00:00'));

      expect(await box.files()).toEqual(before);
      expect(existsSync(join(box.home, '.tcorc'))).toBe(false);
    });

    it('leaves running, logged, and commented state as it was', async () => {
      await box.start(DAILY, at(DAY, '09:00:00'));
      await box.comment(DAILY, 'note', at(DAY, '09:05:00'));
      await box.start(WEEKLY, at(DAY, '09:10:00'));
      await box.stop(WEEKLY, at(DAY, '09:20:00'));
      const before = await box.files();

      await show(DAILY);
      await show(WEEKLY);

      expect(await box.files()).toEqual(before);
    });
  });
});
