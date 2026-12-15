import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { formatDate } from '../../src/utils/date';
import { ExecutionSandbox, at } from './execution-sandbox';
import { cli, diskTree, markedNotes } from './externalHarness';

// LEV-516: the plugin's "Clear destination" (TaskScheduleController.clearTaskTargetDate) takes target_date out of a
// note with processFrontMatter, which writes the file in place. The plugin then lists the task on the day its file
// was made (shouldShowNonRoutineTask: Obsidian's adapter.stat ctime, which is Math.round(birthtimeMs)).

const GCAL = ['--source', 'gcal', '--source-id', 'g-demo'];
const nextDay = (date: string): string => formatDate(new Date(at(date, '12:00:00').getTime() + 24 * 60 * 60 * 1000));

describe('tco add --source / --source-id after the plugin clears the task\'s target_date', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

  const add = (...args: string[]) => cli(box, 'add', '会議', ...GCAL, ...args);
  const listed = async (date: string) =>
    ((await cli(box, 'list', date)).body.tasks as Array<{ taskId: string }>).map(task => task.taskId);

  /** What clearTaskTargetDate leaves: the same file, written in place, without its target_date line. */
  const clearTargetDate = (filePath: string): void => {
    const path = box.path(filePath);
    const before = statSync(path).birthtimeMs;
    const text = readFileSync(path, 'utf-8');
    const cleared = text.replace(/^target_date: .*\n/mu, '');
    expect(cleared).not.toBe(text);
    writeFileSync(path, cleared, 'utf-8');
    expect(statSync(path).birthtimeMs).toBe(before);
  };

  /** The local day of the note's birth time, as Obsidian's adapter.stat reports it to the plugin. */
  const madeOn = (filePath: string): string => formatDate(new Date(Math.round(statSync(box.path(filePath)).birthtimeMs)));

  // Every later run names the day the note was made, so a run that crosses midnight asks about the same day.
  it('lists the task on the day its note was made and answers a re-import that day with it, writing nothing', async () => {
    const first = await add();
    const filePath = first.body.filePath as string;
    const madeDay = madeOn(filePath);
    clearTargetDate(filePath);

    expect(await listed(madeDay)).toContain(first.body.taskId);
    const before = diskTree(box);
    const planned = await add('--date', madeDay, '--dry-run');
    const again = await add('--date', madeDay);

    expect(planned.body).toMatchObject({ alreadyExists: true, taskId: first.body.taskId, plannedWrites: [] });
    expect(again.body).toMatchObject({ success: true, alreadyExists: true, taskId: first.body.taskId, filePath, date: madeDay });
    expect(diskTree(box)).toEqual(before);
    expect(markedNotes(box, 'gcal', 'g-demo')).toEqual([filePath]);
  });

  it('keeps one task a day when the next day\'s task is already there, and leaves the cleared note as it is', async () => {
    const first = await add();
    const madeDay = madeOn(first.body.filePath as string);
    const tomorrow = nextDay(madeDay);
    const next = await add('--date', tomorrow);
    expect(next.body).toMatchObject({ alreadyExists: false, date: tomorrow });
    clearTargetDate(first.body.filePath as string);
    const before = diskTree(box);

    const madeDayAgain = await add('--date', madeDay);
    const tomorrowAgain = await add('--date', tomorrow);

    expect(madeDayAgain.body).toMatchObject({ alreadyExists: true, taskId: first.body.taskId, date: madeDay });
    expect(tomorrowAgain.body).toMatchObject({ alreadyExists: true, taskId: next.body.taskId, date: tomorrow });
    expect(diskTree(box)).toEqual(before);
    expect(await listed(madeDay)).toContain(first.body.taskId);
    expect(await listed(tomorrow)).not.toContain(first.body.taskId);
  });

  it('adds a new task on another day and leaves the cleared note byte for byte', async () => {
    const first = await add();
    const filePath = first.body.filePath as string;
    clearTargetDate(filePath);
    const clearedNote = diskTree(box).get(`vault/${filePath}`);
    const tomorrow = nextDay(madeOn(filePath));

    const next = await add('--date', tomorrow);

    expect(next.body).toMatchObject({ alreadyExists: false, date: tomorrow });
    expect(next.body.taskId).not.toBe(first.body.taskId);
    expect(diskTree(box).get(`vault/${filePath}`)).toBe(clearedNote);
    expect(markedNotes(box, 'gcal', 'g-demo')).toHaveLength(2);
  });
});
