import { lstatSync, unlinkSync, writeFileSync } from 'node:fs';
import { rename, unlink, utimes, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { remindCommand } from '../../src/commands/remind';
import { ExecutionSandbox, LOG, at } from './execution-sandbox';
import { TASKS, cli, hiddenInTaskFolder } from './externalHarness';
import { MARKER, addFrontmatterLine, clearedTask, failing, noteAt, rightAfter, rightBefore } from './pastDayStart';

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
    const again = await reimport(today);
    expect(again).toMatchObject({ alreadyExists: true, taskId: next.body.taskId });
    expect(again).not.toHaveProperty('warnings');
    expect(await box.readJson(RUNNING)).toEqual([]);
    expect(hiddenInTaskFolder(box)).toEqual([]);
  });

  it('writes nothing to a note whose target_date is cleared after the task was found, where there are no hard links', async () => {
    const { taskId, notePath, madeDay, today } = await clearedTask(box);
    const clearedText = await box.readText(notePath);
    await addFrontmatterLine(box, notePath, `target_date: '${madeDay}'`);
    const { birthtimeMs } = noteAt(box, notePath);
    rightAfter('readFile', notePath, () => box.write(notePath, clearedText));
    failing('link', () => true);

    const run = await box.start(taskId, at(today, '10:00:00'), madeDay);

    expect(run.body).toMatchObject({ success: false, code: 'io_error' });
    expect(String(run.body.error)).toContain(`${notePath} has no target_date`);
    expect(noteAt(box, notePath)).toEqual({ text: clearedText, birthtimeMs });
  });

  it.each([
    ['moved to another day', (text: string) => text.replace(/^target_date: .*$/mu, 'target_date: \'2030-01-01\'')],
    ['made a routine', (text: string) => text.replace(/^---\n/u, '---\nisRoutine: true\n')],
    ['given another taskId', (text: string) => text.replace(/^taskId: .*$/mu, 'taskId: tc-task-other')],
    ['emptied, as while Obsidian writes it', () => ''],
    ['left with frontmatter that does not parse', () => '---\ntags: [\n---\n'],
  ])('writes nothing to a note that is %s after the task was found, as a conflict', async (_what, change) => {
    const { taskId, notePath, madeDay, today } = await clearedTask(box);
    await addFrontmatterLine(box, notePath, `target_date: '${madeDay}'`);
    await box.writeJson(RUNNING, []);
    const changed = change(await box.readText(notePath));
    const { birthtimeMs } = noteAt(box, notePath);
    rightAfter('readFile', notePath, () => box.write(notePath, changed));

    const run = await box.start(taskId, at(today, '10:00:00'), madeDay);

    expect(run.exitCode).toBe(1);
    expect(run.body).toMatchObject({ success: false, code: 'conflict' });
    expect(run.body.error).toBe(`${notePath} changed after tco found ${taskId} on ${madeDay}, and is not that day's task as it was; ` +
      `nothing was written. Look at "tco list ${madeDay}" and start the task again.`);
    expect(noteAt(box, notePath)).toEqual({ text: changed, birthtimeMs });
    expect(await box.readJson(RUNNING)).toEqual([]);
    expect(hiddenInTaskFolder(box)).toEqual([]);
  });

  it('starts a task with target_date on the text another tco left, keeping its edit', async () => {
    const { taskId, notePath, madeDay, today } = await clearedTask(box);
    await addFrontmatterLine(box, notePath, `target_date: '${madeDay}'`);
    const other = await box.services();
    rightAfter('readFile', notePath, () => remindCommand(other, taskId, { json: true, time: '13:45', clear: false }));

    const run = await box.start(taskId, at(today, '10:00:00'), madeDay);

    expect(run.body).toMatchObject({ success: true, date: today });
    expect(await box.readText(notePath)).toContain('reminder_time: \'13:45\'');
    expect(await box.readText(notePath)).toContain(`target_date: '${today}'`);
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

  it('leaves what Obsidian wrote in place right after the note was kept, as a conflict', async () => {
    const { taskId, notePath, madeDay, today } = await clearedTask(box);
    const edited = `${await box.readText(notePath)}\nwritten in Obsidian meanwhile\n`;
    const { birthtimeMs } = noteAt(box, notePath);
    rightAfter('link', notePath, () => box.write(notePath, edited));

    const run = await box.start(taskId, at(today, '10:00:00'), madeDay);

    expect(run.body).toMatchObject({ success: false, code: 'conflict' });
    expect(noteAt(box, notePath)).toEqual({ text: edited, birthtimeMs });
    expect(await reimport(madeDay)).toMatchObject({ alreadyExists: true, taskId });
    expect(hiddenInTaskFolder(box)).toEqual([]);
  });

  it('makes nothing of a note removed right before it is kept, as a conflict', async () => {
    const { taskId, notePath, madeDay, today } = await clearedTask(box);
    rightBefore('link', path => basename(path) === basename(notePath), () => unlinkSync(box.path(notePath)));

    const run = await box.start(taskId, at(today, '10:00:00'), madeDay);

    expect(run.body).toMatchObject({ success: false, code: 'conflict' });
    expect(box.exists(notePath)).toBe(false);
    expect(hiddenInTaskFolder(box)).toEqual([]);
  });

  it('does not bring back a note removed right after it was kept, as a conflict', async () => {
    const { taskId, notePath, madeDay, today } = await clearedTask(box);
    await box.writeJson(RUNNING, []);
    rightAfter('link', notePath, () => unlink(box.path(notePath)));

    const run = await box.start(taskId, at(today, '10:00:00'), madeDay);

    expect(run.body).toMatchObject({ success: false, code: 'conflict' });
    expect(box.exists(notePath)).toBe(false);
    expect(await box.readJson(RUNNING)).toEqual([]);
    expect(hiddenInTaskFolder(box)).toEqual([]);
  });

  it('leaves another file put at the path right after the note was kept, though its text and mtime are the same', async () => {
    const { taskId, notePath, madeDay, today } = await clearedTask(box);
    const text = await box.readText(notePath);
    const mtime = at(today, '09:00:00');
    await utimes(box.path(notePath), mtime, mtime);
    let other: bigint | undefined;
    rightAfter('link', notePath, async () => {
      await writeFile(box.path('other.md'), text, 'utf-8');
      await utimes(box.path('other.md'), mtime, mtime);
      await rename(box.path('other.md'), box.path(notePath));
      other = lstatSync(box.path(notePath), { bigint: true }).ino;
    });

    const run = await box.start(taskId, at(today, '10:00:00'), madeDay);

    expect(run.body).toMatchObject({ success: false, code: 'conflict' });
    expect(lstatSync(box.path(notePath), { bigint: true }).ino).toBe(other);
    expect(await box.readText(notePath)).toBe(text);
    expect(hiddenInTaskFolder(box)).toEqual([]);
  });

  it('does not remove another file under the second name when the start goes through', async () => {
    const { taskId, notePath, madeDay, today } = await clearedTask(box);
    let hidden = '';
    rightBefore('writeFile', path => path.includes('running-task.json'), () => {
      hidden = hiddenInTaskFolder(box)[0];
      unlinkSync(join(box.path(TASKS), hidden));
      writeFileSync(join(box.path(TASKS), hidden), 'unrelated file', 'utf-8');
    });

    const run = await box.start(taskId, at(today, '10:00:00'), madeDay);

    expect(run.body).toMatchObject({ success: true, date: today });
    expect(await box.readText(notePath)).toContain(`target_date: '${today}'`);
    expect(await box.readText(`${TASKS}/${hidden}`)).toBe('unrelated file');
  });

  describe('when the timer cannot be written and the second name is no longer the note\'s own file', () => {
    /** The timer write fails once `meanwhile` had its way with the second name. */
    const failedStart = async (meanwhile: (keptPath: string) => void) => {
      const { taskId, notePath, madeDay, today } = await clearedTask(box);
      let hidden = '';
      failing('writeFile', path => path.includes('running-task.json'), () => {
        hidden = hiddenInTaskFolder(box)[0];
        meanwhile(join(box.path(TASKS), hidden));
      });
      const run = await box.start(taskId, at(today, '10:00:00'), madeDay);
      return { run, hidden, notePath, today };
    };

    it('does not say the note is kept under a name that is gone', async () => {
      const { run, hidden, notePath, today } = await failedStart(keptPath => unlinkSync(keptPath));

      expect(run.body).toMatchObject({ success: false, code: 'io_error' });
      expect(String(run.body.error)).toContain(`(tco could not put ${notePath} back by itself: the note as it was before is not in ${hidden} any more, ` +
        'where tco had kept it. Check the note as it is now.)');
      expect(await box.readText(notePath)).toContain(`target_date: '${today}'`);
    });

    it('names the kept note when it cannot look whether it is still there', async () => {
      const { run, hidden } = await failedStart(keptPath => failing('lstat', path => basename(path) === basename(keptPath)));

      expect(String(run.body.error)).toContain(`EPERM: operation not permitted, lstat; the note as it was before is kept in ${hidden}, beside it.`);
      expect(hiddenInTaskFolder(box)).toEqual([hidden]);
    });

    it('does not put another file under that name in the place of the note, nor remove it', async () => {
      const { run, hidden, notePath, today } = await failedStart(keptPath => {
        unlinkSync(keptPath);
        writeFileSync(keptPath, 'unrelated file', 'utf-8');
      });

      expect(String(run.body.error)).toContain(`the note as it was before is not in ${hidden} any more`);
      expect(await box.readText(notePath)).toContain(`target_date: '${today}'`);
      expect(await box.readText(`${TASKS}/${hidden}`)).toBe('unrelated file');
    });
  });
});
