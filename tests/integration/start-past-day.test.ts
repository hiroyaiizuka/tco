import { chmod } from 'node:fs/promises';
import { moveCommand } from '../../src/commands/move';
import { VaultService } from '../../src/services/VaultService';
import { itUnlessRoot } from '../permissions';
import { ExecutionSandbox, LOG, at, type CommandRun } from './execution-sandbox';
import { cli, diskTree, hiddenInTaskFolder } from './externalHarness';
import {
  KINDS, RUNNING, birthTimeIsChangeTime, bothDays, clearedTask, failing, fileAt, otherTimer, taskOfKind, timers, type PastTask,
} from './pastDayStart';

/** tco start from a past day saves the timer, and only then moves the note to today (LEV-516). */
describe('tco start from a past day', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

  const startPast = (task: PastTask): Promise<CommandRun> => box.start(task.taskId, at(task.today, '10:00:00'), task.madeDay);
  const rowsOn = async (date: string, { taskId }: PastTask): Promise<unknown[]> =>
    (await box.list(date)).filter(row => row.taskId === taskId).map(row => row.state);
  const recordOf = ({ taskId, notePath, today }: PastTask, isRoutine: boolean): Record<string, unknown> => ({
    date: today,
    taskTitle: '会議',
    taskPath: notePath,
    startTime: at(today, '10:00:00').toISOString(),
    slotKey: '8:00-12:00',
    originalSlotKey: 'none',
    instanceId: `${taskId}::${today}`,
    isRoutine,
    taskId,
  });

  describe.each(KINDS)('%s', kind => {
    it('moves to today with one timer', async () => {
      const task = await taskOfKind(box, kind);
      await box.writeJson(RUNNING, [otherTimer(task.today)]);
      const withoutDate = (text: string): string => text.replace(/^target_date: .*\n/mu, '');
      const before = await box.readText(task.notePath);

      const run = await startPast(task);

      expect(run.exitCode).toBeUndefined();
      expect(run.body).toEqual({
        success: true,
        action: 'start',
        taskId: task.taskId,
        title: '会議',
        instanceId: `${task.taskId}::${task.today}`,
        date: task.today,
        startTime: '10:00:00',
        slotKey: '8:00-12:00',
        alreadyRunning: false,
      });
      expect(timers(box)).toEqual([otherTimer(task.today), recordOf(task, kind === 'a routine')]);
      const text = await box.readText(task.notePath);
      expect(text).toContain(`target_date: '${task.today}'\n`);
      expect(withoutDate(text)).toBe(withoutDate(before));
      expect(await rowsOn(task.madeDay, task)).toEqual([]);
      expect(await rowsOn(task.today, task)).toEqual(['running']);
      expect(hiddenInTaskFolder(box)).toEqual([]);
    });

    it('leaves the whole vault as it was, the note\'s own file too, when the timer cannot be saved', async () => {
      const task = await taskOfKind(box, kind);
      await box.writeJson(RUNNING, [otherTimer(task.today)]);
      const days = await bothDays(box, task);
      const note = fileAt(box, task.notePath);
      // The lock of the timers comes and goes in their folder, which moves that folder's own time and nothing else.
      const tree = diskTree(box).set(`vault/${LOG}/`, 'any time');
      failing('writeFile', RUNNING);

      const run = await startPast(task);

      expect(run).toEqual({ exitCode: 1, body: { success: false, error: 'EIO: i/o error, writeFile', code: 'io_error' } });
      expect(fileAt(box, task.notePath)).toEqual(note);
      expect(diskTree(box).set(`vault/${LOG}/`, 'any time')).toEqual(tree);
      expect(await bothDays(box, task)).toEqual(days);
    });

    it('takes back the timer it had saved, and no other, when the note cannot be written', async () => {
      const task = await taskOfKind(box, kind);
      await box.writeJson(RUNNING, [otherTimer(task.today)]);
      const days = await bothDays(box, task);
      const note = fileAt(box, task.notePath);
      const noteWrite = failing('writeFile', task.notePath);

      const run = await startPast(task);

      expect(noteWrite.ran).toBe(true);
      expect(run).toEqual({ exitCode: 1, body: { success: false, error: 'EIO: i/o error, writeFile', code: 'io_error' } });
      expect(timers(box)).toEqual([otherTimer(task.today)]);
      expect(fileAt(box, task.notePath)).toEqual(note);
      expect(await bothDays(box, task)).toEqual(days);
      expect(box.exists(`${LOG}/${task.today.slice(0, 7)}-state.json`)).toBe(false);
      expect(hiddenInTaskFolder(box)).toEqual([]);
    });

    it('says the cause, the timer that may be left, the task and its note when that timer cannot be taken back', async () => {
      const task = await taskOfKind(box, kind);
      await box.writeJson(RUNNING, [otherTimer(task.today)]);
      const note = fileAt(box, task.notePath);
      failing('rename', task.notePath);
      failing('writeFile', RUNNING, 2);

      const run = await startPast(task);

      expect(run).toEqual({
        exitCode: 1,
        body: {
          success: false,
          error: `EIO: i/o error, rename (tco could not take back the timer it had started: EIO: i/o error, writeFile. A timer of ${task.taskId} ` +
            `may still be running in ${RUNNING}, and tco did not move ${task.notePath}. See "tco list ${task.today}". ` +
            `The timer may be another start's: run "tco reset ${task.taskId} --date ${task.today}", which takes it away, ` +
            'only once you have checked that nobody needs it.)',
          code: 'io_error',
        },
      });
      expect(timers(box)).toEqual([otherTimer(task.today), recordOf(task, kind === 'a routine')]);
      expect(fileAt(box, task.notePath)).toEqual(note);
      // The month's state file is what makes an open Obsidian read the timers again.
      expect(box.exists(`${LOG}/${task.today.slice(0, 7)}-state.json`)).toBe(true);
      // What the message says to look at and to run.
      expect(await rowsOn(task.today, task)).toEqual(['running']);
      await box.reset(task.taskId, at(task.today, '10:05:00'), { date: task.today });
      expect(timers(box)).toEqual([otherTimer(task.today)]);
    });

    it('plans the timer, the note and the day\'s state under --dry-run, and writes nothing then or under TCO_READONLY', async () => {
      const task = await taskOfKind(box, kind);
      await box.writeJson(RUNNING, [otherTimer(task.today)]);
      const tree = diskTree(box);

      const planned = await cli(box, 'start', task.taskId, '--date', task.madeDay, '--dry-run');
      process.env.TCO_READONLY = '1';
      const refused = await cli(box, 'start', task.taskId, '--date', task.madeDay).finally(() => delete process.env.TCO_READONLY);

      expect(planned.body).toMatchObject({ success: true, dryRun: true, taskId: task.taskId, date: task.today });
      expect((planned.body.plannedWrites as Array<{ op: string; path: string }>).map(({ op, path }) => [op, path])).toEqual([
        ['write', box.path(RUNNING)],
        ['write', box.path(task.notePath)],
        ['create', box.path(`${LOG}/${task.today.slice(0, 7)}-state.json`)],
      ]);
      expect(refused).toMatchObject({ exitCode: 1, body: { success: false, code: 'readonly' } });
      expect(diskTree(box)).toEqual(tree);
    });
  });

  describe('a timer left without its note moved, the day after', () => {
    let task: PastTask;
    let tomorrow: Date;
    beforeEach(async () => {
      task = await taskOfKind(box, 'a task with target_date');
      const note = failing('rename', task.notePath, 1);
      const takingBack = failing('writeFile', RUNNING, 2);
      await startPast(task);
      expect([note.ran, takingBack.ran]).toEqual([true, true]);
      tomorrow = new Date(at(task.today, '09:00:00').getTime() + 24 * 60 * 60 * 1000);
    });

    it('goes on with tco move and tco stop to the day it started on, which a second start names', async () => {
      const again = await box.start(task.taskId, tomorrow, task.madeDay);
      await moveCommand(await box.services(), task.taskId, { json: true, from: task.madeDay, date: task.today }, tomorrow);
      const stopped = await box.stop(task.taskId, tomorrow, task.today);

      expect(again.body).toMatchObject({ success: true, alreadyRunning: true, date: task.today });
      expect(stopped.body).toMatchObject({ success: true, date: task.today });
      expect(await rowsOn(task.madeDay, task)).toEqual([]);
      expect(await rowsOn(task.today, task)).toEqual(['done']);
      expect(timers(box)).toEqual([]);
    });

    it('goes back with tco reset on that day, and starts again', async () => {
      const reset = await box.reset(task.taskId, tomorrow, { date: task.today });

      expect(reset.body).toMatchObject({ success: true, date: task.today });
      expect(timers(box)).toEqual([]);
      expect(await rowsOn(task.madeDay, task)).toEqual(['idle']);
      expect((await box.start(task.taskId, tomorrow, task.madeDay)).body).toMatchObject({ success: true, alreadyRunning: false });
      expect(timers(box)).toHaveLength(1);
    });
  });

  describe('a note that cannot be moved to today, as tco sees before it saves anything', () => {
    itUnlessRoot('saves no timer when the note is read-only', async () => {
      const task = await clearedTask(box);
      await box.writeJson(RUNNING, [otherTimer(task.today)]);
      await chmod(box.path(task.notePath), 0o444);
      const before = diskTree(box);

      const run = await startPast(task);

      expect(run).toMatchObject({ exitCode: 1, body: { success: false, code: 'io_error' } });
      expect(run.body.error).toContain('permission denied');
      expect(diskTree(box)).toEqual(before);
      await chmod(box.path(task.notePath), 0o644);
    });

    it('saves no timer when tco cannot write target_date into its frontmatter', async () => {
      const task = await clearedTask(box);
      await box.writeJson(RUNNING, [otherTimer(task.today)]);
      const { frontmatterService } = await box.services();
      const { frontmatter } = frontmatterService.noteFromText(await box.readText(task.notePath));
      await box.write(task.notePath, `---\n${JSON.stringify(frontmatter, null, 2)}\n---\n`);
      expect(await rowsOn(task.madeDay, task)).toEqual(['idle']);
      const before = diskTree(box);

      const run = await startPast(task);

      expect(run).toEqual({
        exitCode: 1,
        body: {
          success: false,
          error: 'tco could not change these fields without touching the rest of the frontmatter; nothing was written.',
          code: 'io_error',
        },
      });
      expect(diskTree(box)).toEqual(before);
    });
  });

  it('still says that the timer may be left when the month\'s state file cannot be written either', async () => {
    const task = await clearedTask(box);
    const state = `${LOG}/${task.today.slice(0, 7)}-state.json`;
    await box.writeJson(state, { days: {}, metadata: { version: '1.0', lastUpdated: at(task.today, '09:00:00').toISOString() } });
    const noteRename = failing('rename', task.notePath);
    const takeBack = failing('writeFile', RUNNING, 2);
    let ran = false;
    const notify = VaultService.prototype.appendMonthNotification;
    jest.spyOn(VaultService.prototype, 'appendMonthNotification').mockImplementation(async function (this: VaultService, path, valid) {
      if (path !== state) return notify.call(this, path, valid);
      ran = true;
      throw Object.assign(new Error('EIO: i/o error, appendMonthNotification'), { code: 'EIO' });
    });

    const run = await startPast(task);

    expect(noteRename.ran).toBe(true);
    expect(takeBack.ran).toBe(true);
    expect(ran).toBe(true);
    expect(run).toMatchObject({ exitCode: 1, body: { success: false, code: 'io_error' } });
    expect(run.body.error).toContain(`A timer of ${task.taskId} may still be running in ${RUNNING}`);
  });

  it('keeps the day of a task without target_date where Node gives the change time as the birth time, when the timer cannot be saved', async () => {
    const task = await taskOfKind(box, 'a task without target_date');
    const days = await bothDays(box, task);
    birthTimeIsChangeTime(box, task.notePath);
    failing('writeFile', RUNNING);

    const run = await startPast(task);

    expect(run.exitCode).toBe(1);
    expect(await bothDays(box, task)).toEqual(days);
  });

  it('gives the note no second name, so a task without target_date starts where there are no hard links', async () => {
    const task = await clearedTask(box);
    const link = failing('link', task.notePath);

    const run = await startPast(task);

    expect(run.body).toMatchObject({ success: true, date: task.today });
    expect(link.ran).toBe(false);
  });
});
