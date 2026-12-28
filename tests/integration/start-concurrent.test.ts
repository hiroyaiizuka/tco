import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { duplicateCommand } from '../../src/commands/duplicate';
import { startCommand } from '../../src/commands/start';
import { ExecutionSandbox, LOG, at, type CommandRun } from './execution-sandbox';
import { RUNNING, addFrontmatterLine, after, failing, fileAt, otherTimer, taskOfKind, timers, type PastTask } from './pastDayStart';

/** Another writer reaches running-task.json after tco has read it and before tco replaces it, or after tco's own write. */
describe('tco start while others write the timers (LEV-521)', () => {
  const box = new ExecutionSandbox();
  /** Listed on `madeDay`: started there on that day, it keeps its note; started on `today`, its note moves. */
  let task: PastTask;

  beforeEach(async () => {
    await box.setUp();
    task = await taskOfKind(box, 'a task with target_date');
    await box.writeJson(RUNNING, [otherTimer(task.madeDay)]);
  });
  afterEach(() => box.tearDown());

  const start = (timerOnly?: boolean, instance?: string): Promise<CommandRun> =>
    box.start(task.taskId, at(task.madeDay, '10:00:00'), undefined, instance, timerOnly);
  const startPast = (): Promise<CommandRun> => box.start(task.taskId, at(task.today, '10:00:00'), task.madeDay);
  const save = (records: unknown[]): void => writeFileSync(box.path(RUNNING), JSON.stringify(records), 'utf-8');
  const stateFile = (day: string): string => `${LOG}/${day.slice(0, 7)}-state.json`;
  const timerOfTask = (change: Record<string, unknown> = {}): Record<string, unknown> => ({
    date: task.madeDay, taskTitle: '会議', taskPath: task.notePath, startTime: at(task.madeDay, '09:59:58').toISOString(),
    slotKey: '8:00-12:00', instanceId: `${task.taskId}::${task.madeDay}`, taskId: task.taskId, ...change,
  });
  /** Another writer saves `records` between tco's read of the timers and its write. */
  const savedMeanwhile = (records: unknown[]): { ran: boolean } => after('writeFile', RUNNING, () => save(records));

  describe('the same task\'s timer is there when tco comes to write', () => {
    it.each([
      ['on the same day', {}],
      ['on another day', { date: '2026-01-05', instanceId: 'tc-task-x::2026-01-05', startTime: at('2026-01-05', '23:50:00').toISOString() }],
      ['without a taskId, from Obsidian', { taskId: undefined, instanceId: 'obsidian-1' }],
    ])('answers with it, and writes nothing: %s', async (_what, change) => {
      const theirs = timerOfTask(change);
      const meanwhile = savedMeanwhile([theirs]);
      const note = fileAt(box, task.notePath);

      const run = await start();

      expect(meanwhile.ran).toBe(true);
      expect(run).toMatchObject({ exitCode: undefined, body: { success: true, alreadyRunning: true, date: theirs.date, instanceId: theirs.instanceId } });
      expect(timers(box)).toEqual([JSON.parse(JSON.stringify(theirs))]);
      expect(fileAt(box, task.notePath)).toEqual(note);
      expect(box.exists(stateFile(task.madeDay))).toBe(false);
    });

    it('answers with it when there was no timers file when tco read', async () => {
      unlinkSync(box.path(RUNNING));
      savedMeanwhile([timerOfTask()]);

      expect((await start()).body).toMatchObject({ success: true, alreadyRunning: true, startTime: '09:59:58' });
      expect(timers(box)).toEqual([timerOfTask()]);
    });

    it('finds one that was saved after tco looked for it and before it read the timers to write them', async () => {
      // The first read looks for the task's timer, the second is the day's list: the third is the one to write over.
      after('readFile', RUNNING, () => save([timerOfTask()]), 2);

      expect((await start()).body).toMatchObject({ success: true, alreadyRunning: true, startTime: '09:59:58' });
      expect(timers(box)).toEqual([timerOfTask()]);
    });

    it('starts one of its own when that timer went with the whole file right after tco read it', async () => {
      after('readFile', RUNNING, () => save([timerOfTask()]), 2);
      const gone = after('readFile', RUNNING, () => unlinkSync(box.path(RUNNING)), 3);

      expect((await start()).body).toMatchObject({ success: true, alreadyRunning: false, startTime: '10:00:00' });
      expect(gone.ran).toBe(true);
      expect(timers(box)).toEqual([expect.objectContaining({ taskId: task.taskId, startTime: at(task.madeDay, '10:00:00').toISOString() })]);
    });

    it('leaves the note of a past day where it is', async () => {
      savedMeanwhile([timerOfTask({ date: task.today, instanceId: `${task.taskId}::${task.today}` })]);
      const note = fileAt(box, task.notePath);

      expect((await startPast()).body).toMatchObject({ success: true, alreadyRunning: true, date: task.today });
      expect(fileAt(box, task.notePath)).toEqual(note);
      expect(box.exists(stateFile(task.today))).toBe(false);
    });

    it('refuses an AI task\'s without --timer-only, as a timer found at once', async () => {
      after('writeFile', RUNNING, async () => {
        await addFrontmatterLine(box, task.notePath, 'ai_task: true');
        save([timerOfTask()]);
      });

      const run = await start();

      expect(run).toMatchObject({ exitCode: 1, body: { success: false, code: 'ai_task', reason: 'ai-task', isAiTask: true } });
      expect(await start()).toEqual(run);
      expect(timers(box)).toEqual([timerOfTask()]);
    });

    it('answers with an AI task\'s under --timer-only', async () => {
      await addFrontmatterLine(box, task.notePath, 'ai_task: true');
      savedMeanwhile([timerOfTask()]);

      const run = await start(true);

      expect(run.body).toMatchObject({ success: true, alreadyRunning: true });
      expect(run.body).not.toHaveProperty('timerOnly');
      expect(timers(box)).toEqual([timerOfTask()]);
    });
  });

  it('writes nothing when it cannot tell whether the timers changed while it read them', async () => {
    const before = [fileAt(box, RUNNING), fileAt(box, task.notePath)];
    // The read to write over looks at the file before and after it.
    const second = failing('stat', RUNNING, 2);

    expect(await start()).toEqual({ exitCode: 1, body: { success: false, code: 'io_error', error: 'EIO: i/o error, stat' } });
    expect(second.ran).toBe(true);
    expect([fileAt(box, RUNNING), fileAt(box, task.notePath)]).toEqual(before);
  });

  describe('a duplicate\'s row', () => {
    const duplicate = async (): Promise<string> => String((await box.duplicate(task.taskId, at(task.madeDay, '09:00:00'))).body.instanceId);

    it('does not stand for the task: one made and started meanwhile runs beside it', async () => {
      const other = await box.services();
      after('writeFile', RUNNING, async () => {
        await duplicateCommand(other, task.taskId, { json: true }, at(task.madeDay, '09:59:00'));
        const [entry] = (await other.dayStateService.loadDay(task.madeDay)).duplicatedInstances;
        await startCommand(other, task.taskId, { json: true, instance: entry.instanceId }, at(task.madeDay, '09:59:30'));
      });

      const run = await start();

      expect(run.body).toMatchObject({ success: true, alreadyRunning: false, instanceId: `${task.taskId}::${task.madeDay}` });
      expect(timers(box).map(timer => timer.taskId)).toEqual([undefined, task.taskId, task.taskId]);
    });

    it('is not taken for the task when the day\'s state cannot be read by then: nothing is written, and the error says why', async () => {
      const instanceId = await duplicate();
      await start(false, instanceId);
      const before = timers(box);
      // tco stats the timers first when it reads them to write over them.
      after('stat', RUNNING, () => writeFileSync(box.path(stateFile(task.madeDay)), '{"days":', 'utf-8'));

      const run = await start();

      expect(run).toMatchObject({ exitCode: 1, body: { success: false, code: 'io_error' } });
      expect(run.body.error).toContain(`Failed to parse day state file: ${stateFile(task.madeDay)}`);
      expect(timers(box)).toEqual(before);
    });

    it('starts beside the task\'s own timer saved meanwhile', async () => {
      const instanceId = await duplicate();
      savedMeanwhile([timerOfTask()]);

      expect((await start(false, instanceId)).body).toMatchObject({ success: true, alreadyRunning: false, instanceId });
      expect(timers(box).map(timer => timer.instanceId)).toEqual([timerOfTask().instanceId, instanceId]);
    });

    it('is not started twice', async () => {
      const instanceId = await duplicate();
      savedMeanwhile([timerOfTask({ instanceId })]);

      expect((await start(false, instanceId)).body).toMatchObject({ success: true, alreadyRunning: true, instanceId, startTime: '09:59:58' });
      expect(timers(box)).toEqual([timerOfTask({ instanceId })]);
    });
  });

  describe('other tasks\' timers are saved each time tco comes to write', () => {
    const changing = (times: number): void => {
      after('writeFile', RUNNING, () => {
        save([...timers(box), otherTimer(task.today, `other ${times}`)]);
        if (times > 1) changing(times - 1);
      });
    };

    it('adds its own after 9 of them, keeping them all', async () => {
      changing(9);

      expect((await startPast()).body).toMatchObject({ success: true, alreadyRunning: false });
      expect(timers(box)).toHaveLength(11);
      expect(timers(box).at(-1)).toMatchObject({ taskId: task.taskId });
    });

    it('gives up after 10, as a conflict, with nothing of its own written', async () => {
      changing(10);
      const note = fileAt(box, task.notePath);

      const run = await startPast();

      expect(run).toEqual({
        exitCode: 1,
        body: {
          success: false,
          error: `${RUNNING} kept changing while tco was starting ${task.taskId}, so nothing was written: no timer was started, ` +
            'and the note is as it was. Start the task again.',
          code: 'conflict',
        },
      });
      expect(timers(box).map(timer => timer.taskId)).toEqual(Array.from({ length: 11 }, () => undefined));
      expect(fileAt(box, task.notePath)).toEqual(note);
      expect(box.exists(stateFile(task.today))).toBe(false);
    });
  });

  it('does not take timers it cannot read for none', async () => {
    const before = readFileSync(box.path(RUNNING), 'utf-8');
    const read = failing('stat', RUNNING);

    const run = await start();

    expect(read.ran).toBe(true);
    expect(run).toEqual({ exitCode: 1, body: { success: false, error: 'EIO: i/o error, stat', code: 'io_error' } });
    expect(readFileSync(box.path(RUNNING), 'utf-8')).toBe(before);
  });

  describe('the note cannot be written, and the timer tco saved is not there any more', () => {
    const editNote = (): void => writeFileSync(box.path(task.notePath), `${readFileSync(box.path(task.notePath), 'utf-8')}\nedited\n`, 'utf-8');

    it.each([
      ['others are', () => save([otherTimer(task.today)])],
      ['nor is the file', () => unlinkSync(box.path(RUNNING))],
    ])('gives the cause alone when no timer of the task is: %s', async (_what, change) => {
      after('rename', RUNNING, change);
      failing('writeFile', task.notePath);

      expect(await startPast()).toEqual({ exitCode: 1, body: { success: false, error: 'EIO: i/o error, writeFile', code: 'io_error' } });
      expect(box.exists(stateFile(task.today))).toBe(false);
    });

    it('stays a conflict when the note changed and no timer of the task is there', async () => {
      after('rename', RUNNING, () => {
        editNote();
        save([otherTimer(task.today)]);
      });

      expect(await startPast()).toEqual({
        exitCode: 1,
        body: {
          success: false,
          error: `${task.notePath} changed while tco was starting ${task.taskId}, so tco left it as it is; ` +
            `the timer it had started is no longer in ${RUNNING}. ` +
            `Look at "tco list ${task.madeDay}" and the note before you start the task again.`,
          code: 'conflict',
          reason: 'note_changed',
        },
      });
      expect(timers(box)).toEqual([otherTimer(task.today)]);
    });

    it('stays a conflict that names another timer of the task, and does not say to reset it', async () => {
      const theirs = timerOfTask({ date: task.today, startTime: at(task.today, '10:00:07').toISOString(), instanceId: `${task.taskId}::${task.today}` });
      after('rename', RUNNING, () => {
        editNote();
        save([theirs]);
      });

      expect(await startPast()).toEqual({
        exitCode: 1,
        body: {
          success: false,
          error: `${task.notePath} changed while tco was starting ${task.taskId}, so tco left it as it is ` +
            `(the timer it had started is no longer in ${RUNNING}, but a timer of ${task.taskId} that this start did not add is there. ` +
            `tco left that timer as it is, and did not move ${task.notePath}. See "tco list ${task.today}".)`,
          code: 'conflict',
          reason: 'note_changed',
        },
      });
      expect(timers(box)).toEqual([theirs]);
      // The month's state file is what makes an open Obsidian read the timers again.
      expect(box.exists(stateFile(task.today))).toBe(true);
    });

    it('names the day another timer of the task is on', async () => {
      after('rename', RUNNING, () => save([timerOfTask()]));
      failing('writeFile', task.notePath);

      const run = await startPast();

      expect(run).toMatchObject({ exitCode: 1, body: { success: false, code: 'io_error' } });
      expect(run.body.error).toContain(`See "tco list ${task.madeDay}".`);
      expect(run.body.error).not.toContain(task.today);
    });

    it('cannot tell from a file that is empty, as while another program writes it', async () => {
      after('rename', RUNNING, () => writeFileSync(box.path(RUNNING), '', 'utf-8'));
      failing('writeFile', task.notePath);

      const run = await startPast();

      expect(run).toMatchObject({ exitCode: 1, body: { success: false, code: 'io_error' } });
      expect(run.body.error).toContain(`${RUNNING} is empty.`);
      expect(run.body.error).toContain(`A timer of ${task.taskId} may still be running`);
    });
  });
});
