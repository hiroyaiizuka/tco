import type { DayState, RunningTaskRecord, TaskData, TaskInstance } from '../types/index.js';
import { DayStateService, type RunLog } from './DayStateService.js';
import type { FindRunning, RunningTaskService, TakenBack } from './RunningTaskService.js';
import type { TaskLoaderService } from './TaskLoaderService.js';
import { NOTE_CHANGED, type VaultFileSnapshot, type VaultService } from './VaultService.js';
import { setFrontmatterKeys } from '../utils/noteText.js';
import { classifyError, TcoError } from '../utils/tcoError.js';
import { undoDaySave, type DaySave } from '../utils/undoDaySave.js';
import { isMissing } from '../utils/unreadable.js';

/** A past day's task as its note and the day's state are right before the start writes: what the timer is recorded from. */
export interface CheckedTask {
  task: TaskData;
  slotKey: string;
  /** The version of the note that was checked: today's target_date is written over this one only. */
  read: VaultFileSnapshot;
}

/** The checked note with its new target_date, not written yet. */
export interface PlannedMove {
  read: VaultFileSnapshot;
  text: string;
}

/**
 * What `tco start` does besides the timer for a task listed on a past day: `check` and `planMove` before the timer is
 * saved, `move` (the note's target_date to today) after. The note comes last because it cannot be put back as it was
 * everywhere: the plugin lists a task without target_date on the day its file was made, and a rewrite makes a new file,
 * which keeps that time on macOS only (VaultService's carryBirthTime).
 */
export class PastDayStart {
  constructor(
    private readonly vault: VaultService,
    private readonly taskLoaderService: TaskLoaderService,
    private readonly runningTaskService: RunningTaskService,
    private readonly dayStateService: DayStateService,
  ) {}

  /**
   * Read the task found on a past day again. Another writer may have changed it since: it must still be that task, on
   * that day's list, a routine or not as it was. Whether it became an AI task is for the caller to judge.
   */
  async check(found: TaskInstance, taskId: string, now: Date): Promise<CheckedTask> {
    const { date, task: { filePath, isRoutine } } = found;
    let byNote = false;
    try {
      // The day's state from the disk too, not as cached: tco delete takes a task off its day there.
      this.dayStateService.clearCache();
      const dayState = await this.dayStateService.loadDay(date);
      byNote = true;
      const { task, read } = await this.taskLoaderService.readTask(filePath);
      if (task?.taskId === taskId && task.isRoutine === isRoutine && this.taskLoaderService.isDueOn(task, date, now)) {
        if (!this.taskLoaderService.isTakenOffOn(task, date, dayState)) {
          return { task, slotKey: this.taskLoaderService.resolveSlotKey(task, dayState), read };
        }
        byNote = false;
      }
    } catch (err) {
      if (!isMissing(err)) {
        throw new TcoError('io_error', `tco could not check that ${taskId} is still on ${date}, so nothing was written: ${reasonOf(err)}. ` +
          'Start the task again once tco can read it.');
      }
    }
    throw new TcoError('conflict', `${filePath} changed after tco found ${taskId} on ${date}, and is not that day's task as it was; ` +
      `nothing was written. Look at "tco list ${date}" and the note before you start the task again.`, { details: byNote ? NOTE_CHANGED : undefined });
  }

  /** The move of the checked note to `day`. Fails, with nothing written, on a note that tco cannot edit or may not write. */
  async planMove({ task, read }: CheckedTask, day: string): Promise<PlannedMove> {
    const text = setFrontmatterKeys(read.content, [['target_date', day]]);
    if (text !== read.content) await this.vault.assertWritable(task.filePath);
    return { read, text };
  }

  /**
   * Write the move planned for the timer's note, from the past day `from`; when it cannot be written, take the timer
   * back. `findRunning` is what `add` looked for a running timer with. The marks that keep the task off today go first.
   */
  async move({ read, text }: PlannedMove, log: RunLog, timer: RunningTaskRecord, from: string, now: Date, findRunning: FindRunning): Promise<void> {
    const { taskId = '', taskPath, date } = timer;
    let save: DaySave | undefined;
    try {
      const isLifted = await this.dayStateService.marksToLift(taskPath, date, log, taskId);
      const lift = (state: DayState): boolean => DayStateService.bringRowBack(state, taskPath, taskId, date, now.getTime(), isLifted);
      this.dayStateService.clearCache();
      let before = await this.dayStateService.loadDay(date);
      if (lift(structuredClone(before))) {
        const after = await this.dayStateService.updateDay(date, state => {
          before = structuredClone(state);
          lift(state);
        });
        save = { dateKey: date, before, after };
      }
      if (text !== read.content) await this.vault.writeFileIfUnchanged(taskPath, text, read);
    } catch (err) {
      throw await this.takeTimerBack(err, timer, from, now, findRunning, save);
    }
  }

  /** Take the timer back after `err` kept its note from being written: the error to give, with what is known of the timer. */
  private async takeTimerBack(err: unknown, timer: RunningTaskRecord, from: string, now: Date, findRunning: FindRunning, save?: DaySave): Promise<unknown> {
    const { taskId, taskPath, date } = timer;
    const { dataPath } = this.runningTaskService;
    const { code, details } = classifyError(err);
    const changed = code === 'conflict';
    const cause = changed ? `${taskPath} changed while tco was starting ${taskId}, so tco left it as it is` : reasonOf(err);
    // So that an open Obsidian shows the timer left, and nobody starts a second one there.
    const showTimerLeft = (day: string): Promise<unknown> => this.dayStateService.touchMonth(day.slice(0, 7), now).catch(() => undefined);

    let outcome: TakenBack;
    try {
      outcome = await this.runningTaskService.takeBack(timer, findRunning);
    } catch (takeBackErr) {
      await showTimerLeft(date);
      return new TcoError('io_error', `${cause} (tco could not take back the timer it had started: ${reasonOf(takeBackErr)}. A timer of ${taskId} ` +
        `may still be running in ${dataPath}, and tco did not move ${taskPath}. See "tco list ${date}". The timer may be another start's: ` +
        `run "tco reset ${taskId} --date ${date}", which takes it away, only once you have checked that nobody needs it.)`);
    }
    if (typeof outcome === 'object') {
      await showTimerLeft(outcome.other.date);
      return new TcoError(code, `${cause} (the timer it had started is no longer in ${dataPath}, but a timer of ${taskId} ` +
        `that this start did not add is there. tco left that timer as it is, and did not move ${taskPath}. See "tco list ${outcome.other.date}".)`, { details });
    }
    // Not while a timer is there (above): tco list has to show it.
    const left = await (save && this.dayStateService.updateDay(date, state => undoDaySave(state, save)))?.then(() => '', (undoErr: unknown) =>
      ` (tco could not put back the marks that kept ${taskId} off ${date}: ${reasonOf(undoErr)}. See "tco list ${date}".)`) ?? '';
    if (!changed) return left ? new TcoError(code, `${cause}${left}`, { details }) : err;
    const gone = outcome === 'gone' ? `; the timer it had started is no longer in ${dataPath}` : ' and took back the timer it had started';
    return new TcoError('conflict', `${cause}${gone}. Look at "tco list ${from}" and the note before you start the task again.${left}`, { details });
  }
}

/** An error's message as part of a longer one, without the full stop it may end with. */
const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err)).replace(/\.$/u, '');
