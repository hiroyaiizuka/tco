import { noteChanged, type VaultService } from './VaultService.js';
import { taskWithRows, type TaskLoaderService } from './TaskLoaderService.js';
import { formatDate, formatTimeHMS } from '../utils/date.js';
import { displayTitle } from '../utils/taskTitle.js';
import { isAiTask } from '../utils/aiTask.js';
import { readAiTaskLink } from '../utils/aiTaskRead.js';
import { setFrontmatterKeys } from '../utils/noteText.js';
import { TcoError } from '../utils/tcoError.js';
import { isMissing } from '../utils/unreadable.js';

export interface AiScheduleResult {
  taskId: string;
  title: string;
  filePath: string;
  /** Today: the only day a schedule is for. */
  date: string;
  scheduledTime: string;
  /** The note was rewritten; false when it already held this time (and day). */
  changed: boolean;
  /** A routine keeps one scheduled_time for every day it is due, so the new time holds on those days too. */
  routine: boolean;
}

/**
 * `tco ai schedule`: put an AI task on today at a time, so the plugin's automatic run
 * (AiTaskAmbientCandidateFinder, then TaskChuteView.runDueAmbientAiTasks) starts it.
 * Writes only the note's scheduled_time and, for a task that is not a routine, its
 * target_date, line by line; the plugin reads them from its metadata cache.
 * Each refusal is a case where that run would never start it today.
 */
export class AiScheduleService {
  constructor(
    private readonly vault: VaultService,
    private readonly taskLoaderService: TaskLoaderService,
  ) {}

  /** `time` is a valid HH:mm; without it, the current minute (refused for a routine). */
  async schedule(taskId: string, time: string | undefined, now: Date = new Date()): Promise<AiScheduleResult> {
    const date = formatDate(now);
    const scheduledTime = time ?? formatTimeHMS(now).slice(0, 5);
    const day = await this.taskLoaderService.loadDay(date, now);
    // The note and its rows today, as `tco show` reads them.
    const found = taskWithRows(day, taskId);
    if (!found) throw new TcoError('not_found', `Task not found: ${taskId}`);
    const { rows, task: { filePath } } = found;
    // One version of the note is judged and written over: loading the day took a while, and keeps none.
    const again = await this.taskLoaderService.readTask(filePath).catch((err: unknown) => {
      if (isMissing(err)) return null;
      throw err;
    });
    if (again?.task?.taskId !== taskId) throw noteChanged(filePath);
    const { read, task } = again;
    const title = displayTitle(task);

    if (!isAiTask(task.frontmatter)) throw new TcoError('ai_task', `${title} is not an AI task.`);
    if (readAiTaskLink(task.frontmatter)?.enabled) {
      throw new TcoError('conflict', `${title} is linked to a human task (obsidian_sync); the plugin starts it when that task starts, not by schedule.`);
    }
    if (rows.some(row => row.state !== 'idle')) {
      throw new TcoError('conflict', `${title} already has a run today; the plugin starts a scheduled AI task once a day.`);
    }
    const routine = task.isRoutine === true;
    // The plugin's candidate finder takes a routine only when RoutineService.isDue, which a disabled one never is.
    if (routine && (task.routineEnabled === false || !this.taskLoaderService.isDueOn(task, date, now))) {
      throw new TcoError('conflict', `${title} is a routine that is not due today.`);
    }
    // A routine has one scheduled_time for every day it is due: writing "now" there by default would move all of them.
    if (routine && time === undefined) {
      throw new TcoError('invalid_argument', `${title} is a routine; pass --at HH:mm because the time becomes the routine's daily time, not just today's.`);
    }
    // With its row taken off today, the plugin counts the task as run (isAmbientAiPathSuppressed).
    if (this.taskLoaderService.isTakenOffOn(task, date, day.dayState)) {
      throw new TcoError('conflict', `${title} was deleted or hidden from today's list, so the plugin counts it as run today. ` +
        `\`tco restore ${taskId}\` brings back one deleted for the day (not a permanent deletion).`);
    }

    const updates: Array<[string, unknown]> = [['scheduled_time', scheduledTime]];
    if (!routine && task.targetDate !== date) updates.push(['target_date', date]);
    const next = setFrontmatterKeys(read.content, updates);
    const changed = next !== read.content;
    if (changed) await this.vault.writeFileIfUnchanged(filePath, next, read);

    return { taskId, title, filePath, date, scheduledTime, changed, routine };
  }
}
