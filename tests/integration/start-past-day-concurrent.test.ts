import { readFileSync, renameSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { deleteCommand } from '../../src/commands/delete';
import { remindCommand } from '../../src/commands/remind';
import { ExecutionSandbox, at, type CommandRun } from './execution-sandbox';
import { hiddenInTaskFolder } from './externalHarness';
import {
  RUNNING, after, clearedTask, dayBefore, failing, fileAt, goneForAMoment, otherTimer, taskOfKind, timers, withLine, type PastTask,
} from './pastDayStart';

/** Another writer reaches the note, or running-task.json, between tco's own steps; each test fixes where it gets in. */
describe('tco start from a past day while others write (LEV-516)', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

  const startPast = (task: PastTask, { timerOnly, from = task.madeDay }: { timerOnly?: boolean; from?: string } = {}): Promise<CommandRun> =>
    box.start(task.taskId, at(task.today, '10:00:00'), from, undefined, timerOnly);
  const textOf = (task: PastTask): string => readFileSync(box.path(task.notePath), 'utf-8');
  /** Another task's timer runs already: every start below must leave it as it is. */
  const withOtherTimer = async (task: PastTask): Promise<PastTask> => {
    await box.writeJson(RUNNING, [otherTimer(task.today)]);
    return task;
  };
  const datedTask = async (): Promise<PastTask> => withOtherTimer(await taskOfKind(box, 'a task with target_date'));
  const undatedTask = async (): Promise<PastTask> => withOtherTimer(await clearedTask(box));
  /** Write the note in place, as Obsidian does. */
  const edit = (task: PastTask, change: (text: string) => string): void => writeFileSync(box.path(task.notePath), change(textOf(task)), 'utf-8');
  const cleared = (text: string): string => text.replace(/^target_date: .*\n/mu, '');
  const targetDates = (task: PastTask): string[] => textOf(task).match(/^target_date: .*$/gmu) ?? [];
  /** Put another file at the note's path through a rename, as a sync client or another editor does. */
  const replace = (task: PastTask, text: string, mtime?: Date): void => {
    writeFileSync(box.path('other.md'), text, 'utf-8');
    if (mtime) utimesSync(box.path('other.md'), mtime, mtime);
    renameSync(box.path('other.md'), box.path(task.notePath));
  };

  describe('after tco found the task, before its timer', () => {
    const notThatDaysTask = ({ taskId, notePath }: PastTask, day: string): string =>
      `${notePath} changed after tco found ${taskId} on ${day}, and is not that day's task as it was; ` +
      `nothing was written. Look at "tco list ${day}" and the note before you start the task again.`;

    it.each([
      ['moved to another day', (text: string) => text.replace(/^target_date: .*$/mu, 'target_date: \'2030-01-01\'')],
      ['made a routine', (text: string) => withLine(text, 'isRoutine: true')],
      ['given another taskId', (text: string) => text.replace(/^taskId: .*$/mu, 'taskId: tc-task-other')],
      ['emptied, as while Obsidian writes it', () => ''],
      ['left with frontmatter that does not parse', () => '---\ntags: [\n---\n'],
    ])('writes nothing when the note is %s, as a conflict', async (_what, change) => {
      const task = await datedTask();
      let edited: Record<string, string> | undefined;
      after('readFile', task.notePath, () => {
        edit(task, change);
        edited = fileAt(box, task.notePath);
      });

      const run = await startPast(task);

      expect(run).toEqual({ exitCode: 1, body: { success: false, error: notThatDaysTask(task, task.madeDay), code: 'conflict', reason: 'note_changed' } });
      expect(fileAt(box, task.notePath)).toEqual(edited);
      expect(timers(box)).toEqual([otherTimer(task.today)]);
      expect(hiddenInTaskFolder(box)).toEqual([]);
    });

    it('writes nothing when target_date is cleared and the task goes back to the day its note was made, as a conflict', async () => {
      const task = await datedTask();
      const from = dayBefore(task.madeDay);
      edit(task, text => text.replace(task.madeDay, from));
      after('readFile', task.notePath, () => edit(task, cleared));

      const run = await startPast(task, { from });

      expect(run).toEqual({ exitCode: 1, body: { success: false, error: notThatDaysTask(task, from), code: 'conflict', reason: 'note_changed' } });
      expect(targetDates(task)).toEqual([]);
      expect(timers(box)).toEqual([otherTimer(task.today)]);
    });

    // From here on at the second read of the note, for today's list: at the first, the task would not be found at all.
    it('writes nothing when another file is put there, which makes a task without target_date one of today, as a conflict', async () => {
      const task = await undatedTask();
      const text = textOf(task);
      after('readFile', task.notePath, () => replace(task, text), 2);

      const run = await startPast(task);

      expect(run).toEqual({ exitCode: 1, body: { success: false, error: notThatDaysTask(task, task.madeDay), code: 'conflict', reason: 'note_changed' } });
      expect(textOf(task)).toBe(text);
      expect(timers(box)).toEqual([otherTimer(task.today)]);
    });

    it('writes nothing when the note is removed, as a conflict', async () => {
      const task = await undatedTask();
      after('readFile', task.notePath, () => unlinkSync(box.path(task.notePath)), 3);

      const run = await startPast(task);

      expect(run).toEqual({ exitCode: 1, body: { success: false, error: notThatDaysTask(task, task.madeDay), code: 'conflict', reason: 'note_changed' } });
      expect(box.exists(task.notePath)).toBe(false);
      expect(timers(box)).toEqual([otherTimer(task.today)]);
    });

    it('writes nothing when the note is removed while tco reads it again, as a conflict', async () => {
      const task = await datedTask();
      // The lists of both days read the note, then the check does.
      const saved = after('writeFile', RUNNING, () => undefined);
      const removed = after('readFile', task.notePath, () => unlinkSync(box.path(task.notePath)), 3);

      expect(await startPast(task)).toMatchObject({ exitCode: 1, body: { code: 'conflict', reason: 'note_changed' } });
      expect([removed.ran, saved.ran]).toEqual([true, false]);
      expect(timers(box)).toEqual([otherTimer(task.today)]);
    });

    it('writes nothing when another tco takes the task off that day, as a conflict', async () => {
      const task = await datedTask();
      const other = await box.services();
      after('readFile', task.notePath, () => deleteCommand(other, task.taskId, { json: true, date: task.madeDay, permanent: false }), 2);
      const note = fileAt(box, task.notePath);

      const run = await startPast(task);

      expect(run).toEqual({ exitCode: 1, body: { success: false, error: notThatDaysTask(task, task.madeDay), code: 'conflict' } });
      expect(fileAt(box, task.notePath)).toEqual(note);
      expect(timers(box)).toEqual([otherTimer(task.today)]);
    });

    it('refuses a note that became an AI task as one that was from the start', async () => {
      const task = await datedTask();
      after('readFile', task.notePath, () => edit(task, text => withLine(text, 'ai_task: true')));

      const run = await startPast(task);

      const note = fileAt(box, task.notePath);
      expect(run).toMatchObject({ exitCode: 1, body: { success: false, code: 'ai_task', reason: 'ai-task', isAiTask: true } });
      expect(await startPast(task)).toEqual(run);
      expect(targetDates(task)).toEqual([`target_date: '${task.madeDay}'`]);
      expect(fileAt(box, task.notePath)).toEqual(note);
      expect(timers(box)).toEqual([otherTimer(task.today)]);
    });

    it('starts the timer of a note that became an AI task with --timer-only, warning as for one from the start', async () => {
      const task = await datedTask();
      after('readFile', task.notePath, () => edit(task, text => withLine(text, 'ai_task: true')));

      const run = await startPast(task, { timerOnly: true });

      expect(run.body).toMatchObject({ success: true, date: task.today, timerOnly: true, warning: expect.stringContaining('AI') });
      expect(targetDates(task)).toEqual([`target_date: '${task.today}'`]);
    });

    it('starts on the text another tco left when the task is still that day\'s, keeping its edit', async () => {
      const task = await datedTask();
      const other = await box.services();
      after('readFile', task.notePath, () => remindCommand(other, task.taskId, { json: true, time: '13:45', clear: false }));

      const run = await startPast(task);

      expect(run.body).toMatchObject({ success: true, date: task.today });
      expect(textOf(task)).toContain('reminder_time: \'13:45\'');
      expect(targetDates(task)).toEqual([`target_date: '${task.today}'`]);
      expect(timers(box)).toHaveLength(2);
    });

    it('records the slot the task is planned in by now, not the one it was found in', async () => {
      const task = await datedTask();
      edit(task, text => withLine(text, 'scheduled_time: \'09:00\''));
      after('readFile', task.notePath, () => edit(task, text => text.replace('09:00', '14:00')));

      const run = await startPast(task);

      expect(run.body).toMatchObject({ success: true, slotKey: '8:00-12:00' });
      expect(timers(box)[1]).toMatchObject({ taskId: task.taskId, slotKey: '8:00-12:00', originalSlotKey: '12:00-16:00' });
    });

    it('leaves a note whose target_date is cleared as it is, on the day it was made, when the timer cannot be saved', async () => {
      const task = await datedTask();
      let edited: Record<string, string> | undefined;
      after('readFile', task.notePath, () => {
        edit(task, cleared);
        edited = fileAt(box, task.notePath);
      });
      failing('writeFile', RUNNING);

      const run = await startPast(task);

      expect(run).toMatchObject({ exitCode: 1, body: { success: false, code: 'io_error' } });
      expect(fileAt(box, task.notePath)).toEqual(edited);
      expect((await box.list(task.madeDay)).map(row => row.taskId)).toContain(task.taskId);
      expect(timers(box)).toEqual([otherTimer(task.today)]);
    });

    // Finding the task reads the note for that day's list and for today's: each time the text, then its file's birth time.
    it.each([
      ['its text cannot be read', 'readFile', 3, 'EIO: i/o error, readFile'],
      ['the day its file was made cannot be read', 'stat', 5, '(EIO: i/o error, stat)'],
    ] as const)('writes nothing when %s again, and says so instead of a conflict', async (_what, step, nth, reason) => {
      const task = await undatedTask();
      const note = fileAt(box, task.notePath);
      const failure = failing(step, task.notePath, nth);

      const run = await startPast(task);

      expect(failure.ran).toBe(true);
      expect(run).toMatchObject({ exitCode: 1, body: { success: false, code: 'io_error' } });
      expect(String(run.body.error)).toContain(reason);
      expect(String(run.body.error)).toContain(`tco could not check that ${task.taskId} is still on ${task.madeDay}, so nothing was written`);
      expect(fileAt(box, task.notePath)).toEqual(note);
      expect(timers(box)).toEqual([otherTimer(task.today)]);
    });
  });

  describe('after the timer was saved, before the note', () => {
    const changedMeanwhile = ({ taskId, notePath, madeDay }: PastTask): string =>
      `${notePath} changed while tco was starting ${taskId}, so tco left it as it is and took back the timer it had started. ` +
      `Look at "tco list ${madeDay}" and the note before you start the task again.`;

    it.each([
      ['edited', (text: string) => `${text}\nwritten in Obsidian meanwhile\n`],
      ['made an AI task', (text: string) => withLine(text, 'ai_task: true')],
      ['cleared of its target_date', cleared],
    ])('leaves a note %s there in place, and takes its timer back, as a conflict', async (_what, change) => {
      const task = await datedTask();
      let edited: Record<string, string> | undefined;
      after('rename', RUNNING, () => {
        edit(task, change);
        edited = fileAt(box, task.notePath);
      });

      const run = await startPast(task);

      expect(run).toEqual({ exitCode: 1, body: { success: false, error: changedMeanwhile(task), code: 'conflict', reason: 'note_changed' } });
      expect(fileAt(box, task.notePath)).toEqual(edited);
      expect(timers(box)).toEqual([otherTimer(task.today)]);
      expect(hiddenInTaskFolder(box)).toEqual([]);
    });

    it('leaves the reminder another tco set, and takes its timer back, as a conflict', async () => {
      const task = await undatedTask();
      const other = await box.services();
      after('rename', RUNNING, () => remindCommand(other, task.taskId, { json: true, time: '13:45', clear: false }));

      const run = await startPast(task);

      expect(run).toEqual({ exitCode: 1, body: { success: false, error: changedMeanwhile(task), code: 'conflict', reason: 'note_changed' } });
      expect(textOf(task)).toContain('reminder_time: \'13:45\'');
      // The other tco keeps the task on its day: by the file's birth time on macOS, by target_date elsewhere (LEV-534).
      expect(targetDates(task)).toEqual(process.platform === 'darwin' ? [] : [`target_date: '${task.madeDay}'`]);
      expect(timers(box)).toEqual([otherTimer(task.today)]);
    });

    it('leaves another file put there, and takes its timer back, as a conflict', async () => {
      const task = await undatedTask();
      const text = `${textOf(task)}\nfrom another device\n`;
      after('rename', RUNNING, () => replace(task, text));

      const run = await startPast(task);

      expect(run).toEqual({ exitCode: 1, body: { success: false, error: changedMeanwhile(task), code: 'conflict', reason: 'note_changed' } });
      expect(textOf(task)).toBe(text);
      expect(timers(box)).toEqual([otherTimer(task.today)]);
    });

    it('does not bring back a note that was removed, and takes its timer back, as a conflict', async () => {
      const task = await undatedTask();
      after('rename', RUNNING, () => unlinkSync(box.path(task.notePath)));

      const run = await startPast(task);

      expect(run).toEqual({ exitCode: 1, body: { success: false, error: changedMeanwhile(task), code: 'conflict', reason: 'note_changed' } });
      expect(box.exists(task.notePath)).toBe(false);
      expect(timers(box)).toEqual([otherTimer(task.today)]);
      expect(hiddenInTaskFolder(box)).toEqual([]);
    });

    it('takes a file of the same text and modification time for the note it checked', async () => {
      const task = await undatedTask();
      const mtime = at(task.today, '09:00:00');
      utimesSync(box.path(task.notePath), mtime, mtime);
      after('rename', RUNNING, () => replace(task, textOf(task), mtime));

      const run = await startPast(task);

      expect(run.body).toMatchObject({ success: true, date: task.today });
      expect(targetDates(task)).toEqual([`target_date: '${task.today}'`]);
      expect(timers(box)).toHaveLength(2);
    });
  });

  describe('when the note cannot be written and the timers changed too', () => {
    it('keeps a timer another writer saves as tco takes its own back', async () => {
      const task = await datedTask();
      const second = otherTimer(task.today, 'second');
      failing('writeFile', task.notePath);
      // To take its timer back tco reads the file between two stats; the other writer gets in right after the second.
      after('rename', RUNNING, () => {
        after('stat', RUNNING, () => writeFileSync(box.path(RUNNING), JSON.stringify([...timers(box), second]), 'utf-8'), 2);
      });

      const run = await startPast(task);

      expect(run).toEqual({ exitCode: 1, body: { success: false, error: 'EIO: i/o error, writeFile', code: 'io_error' } });
      expect(timers(box)).toEqual([otherTimer(task.today), second]);
    });

    it('takes its timer back under the name Obsidian gave the note meanwhile', async () => {
      const task = await datedTask();
      const renamed = task.notePath.replace(/\.md$/u, ' renamed.md');
      after('rename', RUNNING, () => {
        renameSync(box.path(task.notePath), box.path(renamed));
        writeFileSync(box.path(RUNNING), JSON.stringify(timers(box).map(timer =>
          (timer.taskPath === task.notePath ? { ...timer, taskPath: renamed, taskTitle: '会議 renamed' } : timer))), 'utf-8');
      });

      const run = await startPast(task);

      expect(run.body).toMatchObject({ success: false, code: 'conflict', reason: 'note_changed' });
      expect(timers(box)).toEqual([otherTimer(task.today)]);
      expect(box.exists(renamed)).toBe(true);
      expect(box.exists(task.notePath)).toBe(false);
    });

    it('takes one timer back when another tco started the task in the same instant', async () => {
      const task = await datedTask();
      failing('writeFile', task.notePath);
      after('rename', RUNNING, () => writeFileSync(box.path(RUNNING), JSON.stringify([...timers(box), timers(box)[1]]), 'utf-8'));

      const run = await startPast(task);

      expect(run).toEqual({ exitCode: 1, body: { success: false, error: 'EIO: i/o error, writeFile', code: 'io_error' } });
      expect(timers(box)).toEqual([otherTimer(task.today), expect.objectContaining({ taskId: task.taskId })]);
    });

    it('takes its timer back when the file is gone for a moment right after tco wrote it (LEV-533)', async () => {
      const task = await datedTask();
      failing('writeFile', task.notePath);
      after('rename', RUNNING, goneForAMoment(box));

      const run = await startPast(task);

      expect(run).toEqual({ exitCode: 1, body: { success: false, error: 'EIO: i/o error, writeFile', code: 'io_error' } });
      expect(timers(box)).toEqual([otherTimer(task.today)]);
    });

    it('says its timer may be running when the timers change each time tco is about to take it back', async () => {
      const task = await datedTask();
      const saveAnother = (): void => {
        writeFileSync(box.path(RUNNING), JSON.stringify([...timers(box), otherTimer(task.today, `other ${timers(box).length}`)]), 'utf-8');
        after('readFile', RUNNING, saveAnother);
      };
      failing('writeFile', task.notePath);
      after('rename', RUNNING, () => after('readFile', RUNNING, saveAnother));

      const run = await startPast(task);

      expect(run).toMatchObject({ exitCode: 1, body: { success: false, code: 'io_error' } });
      expect(String(run.body.error)).toContain(`started: ${RUNNING} kept changing while tco was updating it. A timer of ${task.taskId} may still be running`);
      expect(timers(box).filter(timer => timer.taskId === task.taskId)).toHaveLength(1);
    });

    it('leaves a timer of the same task that was started again meanwhile, and says it is not the one it added', async () => {
      const task = await datedTask();
      const again = { taskId: task.taskId, instanceId: `${task.taskId}::${task.today}`, startTime: at(task.today, '10:00:07').toISOString() };
      failing('writeFile', task.notePath);
      after('rename', RUNNING, () => {
        writeFileSync(box.path(RUNNING), JSON.stringify(timers(box).map(timer => (timer.taskId === task.taskId ? { ...timer, ...again } : timer))), 'utf-8');
      });

      const run = await startPast(task);

      expect(run).toMatchObject({ exitCode: 1, body: { success: false, code: 'io_error' } });
      expect(String(run.body.error)).toContain(`EIO: i/o error, writeFile (the timer it had started is no longer in ${RUNNING}, ` +
        `but a timer of ${task.taskId} that this start did not add is there.`);
      expect(timers(box)).toEqual([otherTimer(task.today), expect.objectContaining(again)]);
    });
  });
});
