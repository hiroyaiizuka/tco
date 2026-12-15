import { remindCommand } from '../../src/commands/remind';
import { ExecutionSandbox, LOG, at } from './execution-sandbox';
import { cli, hiddenInTaskFolder } from './externalHarness';
import { MARKER, addFrontmatterLine, clearedTask, failing, noteAt, rightAfter } from './pastDayStart';

const RUNNING = `${LOG}/running-task.json`;

/** Another writer reaches the note between tco's own steps; each test fixes where it gets in. */
describe('tco start from a past day while the note is written elsewhere (LEV-516)', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

  const reimport = async (date: string): Promise<Record<string, unknown>> =>
    (await cli(box, 'add', '会議', ...MARKER, '--date', date, '--dry-run')).body;

  it('keeps the made day of a note whose target_date is cleared after the task was found, when the timer cannot be written', async () => {
    const { taskId, notePath, madeDay, today } = await clearedTask(box);
    const clearedText = await box.readText(notePath);
    await addFrontmatterLine(box, notePath, `target_date: '${madeDay}'`);
    const next = await cli(box, 'add', '会議', ...MARKER, '--date', today);
    await box.writeJson(RUNNING, []);
    const { birthtimeMs } = noteAt(box, notePath);
    rightAfter('readFile', notePath, () => box.write(notePath, clearedText));
    failing('writeFile', path => path.includes('running-task.json'));

    const run = await box.start(taskId, at(today, '10:00:00'), madeDay);

    expect(run.exitCode).toBe(1);
    expect(noteAt(box, notePath)).toEqual({ text: clearedText, birthtimeMs });
    expect(await reimport(madeDay)).toMatchObject({ alreadyExists: true, taskId });
    expect(await reimport(today)).toMatchObject({ alreadyExists: true, taskId: next.body.taskId });
    expect(await box.readJson(RUNNING)).toEqual([]);
    expect(hiddenInTaskFolder(box)).toEqual([]);
  });

  it('leaves the reminder another tco set right after the note was kept, as a conflict', async () => {
    const { taskId, notePath, madeDay, today } = await clearedTask(box);
    await box.writeJson(RUNNING, []);
    const other = await box.services();
    rightAfter('link', notePath, () => remindCommand(other, taskId, { json: true, time: '13:45', clear: false }));
    failing('writeFile', path => path.includes('running-task.json'));

    const run = await box.start(taskId, at(today, '10:00:00'), madeDay);

    expect(await box.readText(notePath)).toContain('reminder_time: \'13:45\'');
    expect(await box.readText(notePath)).not.toContain('target_date');
    expect(run.exitCode).toBe(1);
    expect(run.body).toMatchObject({ success: false, code: 'conflict' });
    expect(await box.readJson(RUNNING)).toEqual([]);
    expect(hiddenInTaskFolder(box)).toEqual([]);
  });
});
