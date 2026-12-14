import { ExecutionSandbox, at } from './execution-sandbox';
import { addAt, cli, diskTree, markedNotes, TASKS } from './externalHarness';

const MON = '2026-12-14';
const TUE = '2026-12-15';
const NEXT_MON = '2026-12-21';
const GCAL = ['--source', 'gcal', '--source-id', 'abc'];
const MARKER = { source: 'gcal', sourceId: 'abc' };

describe('tco add --source / --source-id: one task per item per day', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

  const add = (date: string, ...args: string[]) => cli(box, 'add', '会議', '--date', date, '--time', '10:00', ...GCAL, ...args);
  const noteState = (path: string) => diskTree(box).get(`vault/${path}`);

  it('adds a task on another day and leaves the first day\'s alone; each day answers with its own task after', async () => {
    const monday = await add(MON);
    const mondayNote = noteState(monday.body.filePath as string);

    const tuesday = await add(TUE);

    expect(tuesday.body).toMatchObject({ success: true, alreadyExists: false, date: TUE });
    expect(tuesday.body.taskId).not.toBe(monday.body.taskId);
    expect(noteState(monday.body.filePath as string)).toBe(mondayNote);
    expect(markedNotes(box, 'gcal', 'abc')).toHaveLength(2);

    const before = diskTree(box);
    const mondayAgain = await add(MON);
    const tuesdayAgain = await add(TUE);

    expect(mondayAgain.body).toMatchObject({ alreadyExists: true, taskId: monday.body.taskId, date: MON });
    expect(tuesdayAgain.body).toMatchObject({ alreadyExists: true, taskId: tuesday.body.taskId, date: TUE });
    expect(diskTree(box)).toEqual(before);
  });

  it('finds a task moved to another day on that day, and adds a new one on the day it left', async () => {
    const monday = await add(MON);
    expect((await cli(box, 'move', monday.body.taskId as string, '--from', MON, '--date', TUE)).body.success).toBe(true);

    const onTuesday = await add(TUE);
    const onMonday = await add(MON);

    expect(onTuesday.body).toMatchObject({ alreadyExists: true, taskId: monday.body.taskId, date: TUE });
    expect(onMonday.body).toMatchObject({ alreadyExists: false, date: MON });
    expect(onMonday.body.taskId).not.toBe(monday.body.taskId);
    expect(markedNotes(box, 'gcal', 'abc')).toHaveLength(2);
  });

  describe('the day', () => {
    it('is the machine\'s local day without --date: 23:59 and the next 00:00 are two days', async () => {
      const late = await addAt(box, at(MON, '23:59:00'), '会議', MARKER);
      const midnight = await addAt(box, at(TUE, '00:00:00'), '会議', MARKER);
      const again = await addAt(box, at(TUE, '00:00:30'), '会議', MARKER);

      expect(late.body).toMatchObject({ alreadyExists: false, date: MON });
      expect(midnight.body).toMatchObject({ alreadyExists: false, date: TUE });
      expect(again.body).toMatchObject({ alreadyExists: true, date: TUE, taskId: midnight.body.taskId });
    });

    it('is the same day for today, tomorrow, yesterday and YYYY-MM-DD naming it', async () => {
      const today = await addAt(box, at(MON, '09:00:00'), '会議', { ...MARKER, date: 'today' });
      const tomorrow = await addAt(box, at('2026-12-13', '09:00:00'), '会議', { ...MARKER, date: 'tomorrow' });
      const yesterday = await addAt(box, at(TUE, '09:00:00'), '会議', { ...MARKER, date: 'yesterday' });
      const written = await addAt(box, at('2027-01-05', '09:00:00'), '会議', { ...MARKER, date: MON });

      expect(today.body).toMatchObject({ alreadyExists: false, date: MON });
      for (const run of [tomorrow, yesterday, written]) {
        expect(run.body).toMatchObject({ alreadyExists: true, date: MON, taskId: today.body.taskId });
      }
    });

    it.each([
      ['2026-11-30', '2026-12-01'],
      ['2026-12-31', '2027-01-01'],
      ['2028-02-28', '2028-02-29'],
      ['2028-02-29', '2028-03-01'],
    ])('tells %s and %s apart', async (first, second) => {
      const a = await add(first);
      const b = await add(second);

      expect([a.body.alreadyExists, b.body.alreadyExists]).toEqual([false, false]);
      expect([a.body.date, b.body.date]).toEqual([first, second]);
    });

    it('refuses a date that does not exist', async () => {
      const run = await add('2026-02-30');
      expect(run.exitCode).toBe(1);
      expect(run.body).toMatchObject({ success: false, code: 'invalid_argument' });
      expect(markedNotes(box, 'gcal', 'abc')).toEqual([]);
    });
  });

  it('finds a routinized note on every day it is due, and adds a new task on a day it is not', async () => {
    const monday = await add(MON);
    const routinized = await cli(box, 'routinize', monday.body.taskId as string, '--type', 'weekly', '--weekday', '1', '--start', MON);
    expect(routinized.body.success).toBe(true);

    const sameDay = await add(MON);
    const nextMonday = await add(NEXT_MON);
    const tuesday = await add(TUE);

    expect(sameDay.body).toMatchObject({ alreadyExists: true, taskId: monday.body.taskId, date: MON });
    expect(nextMonday.body).toMatchObject({ alreadyExists: true, taskId: monday.body.taskId, date: NEXT_MON });
    expect(tuesday.body).toMatchObject({ alreadyExists: false, date: TUE });
  });

  it('counts a task taken off the day by tco delete, and does not put it back', async () => {
    const monday = await add(MON);
    expect((await cli(box, 'delete', monday.body.taskId as string, '--date', MON)).body.success).toBe(true);
    const before = diskTree(box);

    const again = await add(MON);

    expect(again.body).toMatchObject({ alreadyExists: true, taskId: monday.body.taskId });
    expect(diskTree(box)).toEqual(before);
    expect((await box.list(MON)).map(row => row.taskId)).not.toContain(monday.body.taskId);
  });

  it('adds the task again after tco delete --permanent took the note away', async () => {
    const monday = await add(MON);
    expect((await cli(box, 'delete', monday.body.taskId as string, '--date', MON, '--permanent')).body.success).toBe(true);

    const again = await add(MON);

    expect(again.body).toMatchObject({ alreadyExists: false });
    expect(again.body.taskId).not.toBe(monday.body.taskId);
  });

  it('finds the task after it was started and stopped', async () => {
    const monday = await add(MON);
    await box.start(monday.body.taskId as string, at(MON, '10:00:00'), MON);
    await box.stop(monday.body.taskId as string, at(MON, '10:30:00'), MON);

    expect((await add(MON)).body).toMatchObject({ alreadyExists: true, taskId: monday.body.taskId });
  });

  it('finds the task after tco edit, which keeps the marker lines byte for byte, and answers with the edited values', async () => {
    const monday = await add(MON);
    const path = monday.body.filePath as string;
    const markerLines = (await box.readText(path)).split('\n').filter(line => line.startsWith('external_'));
    expect((await cli(box, 'edit', monday.body.taskId as string, '--title', '定例', '--time', '11:00', '--project', 'Proj')).body.success).toBe(true);

    const again = await add(MON);

    expect((await box.readText(path)).split('\n').filter(line => line.startsWith('external_'))).toEqual(markerLines);
    expect(again.body).toMatchObject({ alreadyExists: true, taskId: monday.body.taskId, name: '定例', scheduledTime: '11:00' });
  });

  it('finds the task after tco duplicate, still one note', async () => {
    const monday = await add(MON);
    await box.duplicate(monday.body.taskId as string, at(MON, '09:00:00'), { date: MON });

    expect((await add(MON)).body).toMatchObject({ alreadyExists: true, taskId: monday.body.taskId });
    expect(markedNotes(box, 'gcal', 'abc')).toHaveLength(1);
  });

  describe('a note written by hand', () => {
    it('is no marker with an unquoted number, which YAML reads as a number: the add makes a task', async () => {
      await box.write(`${TASKS}/手書き.md`, `---\ntarget_date: ${MON}\ntaskId: tc-task-hand\nexternal_source: gcal\nexternal_id: 12345\n---\n`);

      const run = await cli(box, 'add', '会議', '--date', MON, '--source', 'gcal', '--source-id', '12345');

      expect(run.body).toMatchObject({ alreadyExists: false });
      expect(run.body.taskId).not.toBe('tc-task-hand');
    });

    it('is no marker with only one of the two keys', async () => {
      await box.write(`${TASKS}/手書き.md`, `---\ntarget_date: ${MON}\ntaskId: tc-task-hand\nexternal_source: gcal\n---\n`);

      expect((await add(MON)).body).toMatchObject({ alreadyExists: false });
    });

    it('is a marker with an unquoted date or text, read as written', async () => {
      await box.write(`${TASKS}/手書き.md`, `---\ntarget_date: ${MON}\ntaskId: tc-task-hand\nexternal_source: gcal\nexternal_id: 2026-12-14\n---\n`);

      const run = await cli(box, 'add', '会議', '--date', MON, '--source', 'gcal', '--source-id', '2026-12-14');

      expect(run.body).toMatchObject({ alreadyExists: true, taskId: 'tc-task-hand', externalId: '2026-12-14' });
    });
  });
});
