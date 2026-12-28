import { DayStateService } from './DayStateService.js';
import { refuseUndecidedRun } from './runsOfTasks.js';
import { noteChanged, type NoteRead, type VaultService } from './VaultService.js';
import { isRunPlace, taskWithRows, type TaskLoaderService } from './TaskLoaderService.js';
import { formatDate, formatTimeHMS } from '../utils/date.js';
import { displayTitle } from '../utils/taskTitle.js';
import { isAiTask } from '../utils/aiTask.js';
import { readAiTaskLink } from '../utils/aiTaskRead.js';
import { setFrontmatterKeys } from '../utils/noteText.js';
import { TcoError } from '../utils/tcoError.js';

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

  /** `time` is a valid HH:mm; without it, the current minute (refused for a routine). `chosen` as in TaskMutationService.moveToDate. */
  async schedule(taskId: string, time: string | undefined, now: Date = new Date(), chosen?: NoteRead): Promise<AiScheduleResult> {
    const date = formatDate(now);
    const scheduledTime = time ?? formatTimeHMS(now).slice(0, 5);
    const day = await this.taskLoaderService.loadDay(date, now, { versions: true, strictLog: true });
    // The note and its rows today, as `tco show` reads them. Written over is the version chosen, or else the one loaded here.
    const found = taskWithRows(day, taskId, chosen?.filePath);
    if (chosen && found?.task.read?.sha256 !== chosen.read.sha256) throw noteChanged(chosen.filePath);
    if (!found) throw new TcoError('not_found', `Task not found: ${taskId}`);
    const { rows, task } = found;
    const { filePath } = task;
    const read = chosen?.read ?? task.read!;
    const title = displayTitle(task);

    if (!isAiTask(task.frontmatter)) throw new TcoError('ai_task', `${title} is not an AI task.`);
    if (readAiTaskLink(task.frontmatter)?.enabled) {
      throw new TcoError('conflict', `${title} is linked to a human task (obsidian_sync); the plugin starts it when that task starts, not by schedule.`);
    }
    refuseUndecidedRun(day.undecided, taskId, date, `If it is of ${taskId}, the plugin does not start that one again today. Start it in Obsidian.`);
    if (rows.some(row => row.state !== 'idle')) {
      throw new TcoError('conflict', `${title} already has a run today; the plugin starts a scheduled AI task once a day.`);
    }
    // Or its row is taken off the list, by a deletion tco restore does not lift.
    if (isRunPlace(day, filePath) || day.dayState.deletedInstances.map(DayStateService.marksToLiftWith(day.executions, filePath, date, taskId)).includes(false)) {
      throw new TcoError('conflict', `Another task ran today at the path ${title} has now (${filePath}), and the plugin starts nothing there again today. Start it in Obsidian.`);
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
    // With its row taken off today, the plugin counts the task as run (isAmbientAiPathSuppressed); a mark another task left on its place does so too.
    if (this.taskLoaderService.isTakenOffOn(task, date, day.dayState) || day.dayState.deletedInstances.some(entry => DayStateService.hidesPluginRow(entry, filePath, date))) {
      throw new TcoError('conflict', `${title} was deleted or hidden from today's list, so the plugin counts it as run today. ` +
        `\`tco restore ${taskId}\` brings back one deleted for the day (not a permanent deletion).`);
    }

    const updates: Array<[string, unknown]> = [['scheduled_time', scheduledTime]];
    if (!routine && task.targetDate !== date) updates.push(['target_date', date]);
    const next = setFrontmatterKeys(read.content, updates);
    await this.vault.writeFileIfUnchanged(filePath, next, read);

    return { taskId, title, filePath, date, scheduledTime, changed: next !== read.content, routine };
  }
}
