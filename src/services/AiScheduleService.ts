import type { VaultService } from './VaultService.js';
import type { TaskLoaderService } from './TaskLoaderService.js';
import { formatDate } from '../utils/date.js';
import { displayTitle } from '../utils/taskTitle.js';
import { isAiTask } from '../utils/aiTask.js';
import { readAiTaskLink } from '../utils/aiTaskRead.js';
import { setFrontmatterKeys } from '../utils/noteText.js';

export interface AiScheduleResult {
  taskId: string;
  title: string;
  filePath: string;
  /** Today: the only day a schedule is for. */
  date: string;
  scheduledTime: string;
  /** The note was rewritten; false when it already held this time (and day). */
  changed: boolean;
}

function hhmm(now: Date): string {
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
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

  /** `time` is a valid HH:mm; without it, the current minute. */
  async schedule(taskId: string, time: string | undefined, now: Date = new Date()): Promise<AiScheduleResult> {
    const date = formatDate(now);
    const scheduledTime = time ?? hhmm(now);
    const { instances, tasks, dayState } = await this.taskLoaderService.loadDay(date, now);
    // The first note with this taskId, and its rows today, as `tco show` reads them.
    const task = tasks.find(candidate => candidate.taskId === taskId);
    if (!task) throw new Error(`Task not found: ${taskId}`);
    const title = displayTitle(task);

    if (!isAiTask(task.frontmatter)) throw new Error(`${title} is not an AI task.`);
    if (readAiTaskLink(task.frontmatter)?.enabled) {
      throw new Error(`${title} is linked to a human task (obsidian_sync); the plugin starts it when that task starts, not by schedule.`);
    }
    const notePaths = new Set(tasks.map(candidate => candidate.filePath));
    const rows = instances.filter(i =>
      i.task.filePath === task.filePath || (i.task.taskId === taskId && !notePaths.has(i.task.filePath)));
    if (rows.some(row => row.state !== 'idle')) {
      throw new Error(`${title} already has a run today; the plugin starts a scheduled AI task once a day.`);
    }
    const routine = task.isRoutine === true;
    // The plugin's candidate finder takes a routine only when RoutineService.isDue, which a disabled one never is.
    if (routine && (task.routineEnabled === false || !this.taskLoaderService.isDueOn(task, date, now))) {
      throw new Error(`${title} is a routine that is not due today.`);
    }
    // With its row taken off today, the plugin counts the task as run (isAmbientAiPathSuppressed).
    if (this.taskLoaderService.isTakenOffOn(task, date, dayState)) {
      throw new Error(`${title} was removed from today's list; bring it back with \`tco restore ${taskId}\` first.`);
    }

    const updates: Array<[string, unknown]> = [['scheduled_time', scheduledTime]];
    if (!routine && task.targetDate !== date) updates.push(['target_date', date]);
    const raw = await this.vault.readFile(task.filePath);
    const next = setFrontmatterKeys(raw, updates);
    if (next !== raw) await this.vault.writeFile(task.filePath, next);

    return { taskId, title, filePath: task.filePath, date, scheduledTime, changed: next !== raw };
  }
}
