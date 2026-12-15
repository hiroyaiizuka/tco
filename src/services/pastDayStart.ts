import type { RunningTaskRecord, TaskData, TaskInstance } from '../types/index.js';
import type { DayStateService } from './DayStateService.js';
import type { RunningTaskService } from './RunningTaskService.js';
import type { TaskLoaderService } from './TaskLoaderService.js';
import type { VaultFileSnapshot, VaultService } from './VaultService.js';
import { setFrontmatterKeys } from '../utils/noteText.js';
import { TcoError } from '../utils/tcoError.js';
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
 * saved, `move` (the note's target_date to today) after. The note comes last because it cannot be put back as it was:
 * the plugin lists a task without target_date on the day its file was made, and any rewrite makes a new file.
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
    try {
      // The day's state from the disk too, not as cached: tco delete takes a task off its day there.
      this.dayStateService.clearCache();
      const dayState = await this.dayStateService.loadDay(date);
      const { task, read } = await this.taskLoaderService.readTask(filePath);
      if (task?.taskId === taskId && task.isRoutine === isRoutine && this.taskLoaderService.isDueOn(task, date, now) &&
        !this.taskLoaderService.isTakenOffOn(task, date, dayState)) {
        return { task, slotKey: this.taskLoaderService.resolveSlotKey(task, dayState), read };
      }
    } catch (err) {
      if (!isMissing(err)) {
        throw new TcoError('io_error', `tco could not check that ${taskId} is still on ${date}, so nothing was written: ${reasonOf(err)}. ` +
          'Start the task again once tco can read it.');
      }
    }
    throw new TcoError('conflict', `${filePath} changed after tco found ${taskId} on ${date}, and is not that day's task as it was; ` +
      `nothing was written. Look at "tco list ${date}" and start the task again.`);
  }

  /** The move of the checked note to `day`. Fails, with nothing written, on a note that tco cannot edit or may not write. */
  async planMove({ task, read }: CheckedTask, day: string): Promise<PlannedMove> {
    const text = setFrontmatterKeys(read.content, [['target_date', day]]);
    if (text !== read.content) await this.vault.assertWritable(task.filePath);
    return { read, text };
  }

  /** Write the move planned for the timer's note, from the past day `from`; when it cannot be written, take the timer back. */
  async move({ read, text }: PlannedMove, timer: RunningTaskRecord, from: string, now: Date): Promise<void> {
    if (text === read.content) return;
    try {
      await this.vault.writeFileIfUnchanged(timer.taskPath, text, read);
    } catch (err) {
      const changed = err instanceof TcoError && err.code === 'conflict';
      const cause = changed ? `${timer.taskPath} changed while tco was starting ${timer.taskId}, so tco left it as it is` : reasonOf(err);
      const stays = await this.whyTimerStays(timer);
      if (stays !== null) {
        // So that an open Obsidian shows the timer, and nobody starts a second one there. The error below says the rest.
        await this.dayStateService.touchMonth(timer.date.slice(0, 7), now).catch(() => undefined);
        throw new TcoError('io_error', `${cause} (tco could not take back the timer it had started: ${stays}. A timer of ${timer.taskId} ` +
          `may still be running in ${this.runningTaskService.dataPath}, and tco did not move ${timer.taskPath}. See "tco list ${timer.date}"; ` +
          `"tco reset ${timer.taskId} --date ${timer.date}" takes the timer away.)`);
      }
      if (!changed) throw err;
      throw new TcoError('conflict', `${cause} and took back the timer it had started. Look at "tco list ${from}" and start the task again.`);
    }
  }

  /** Take the timer back; null when it is gone, else why tco cannot say that it is. */
  private async whyTimerStays(timer: RunningTaskRecord): Promise<string | null> {
    try {
      return await this.runningTaskService.takeBack(timer) ? null : `it is not in ${this.runningTaskService.dataPath} any more as tco wrote it`;
    } catch (err) {
      return reasonOf(err);
    }
  }
}

/** An error's message as part of a longer one, without the full stop it may end with. */
const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err)).replace(/\.$/u, '');
