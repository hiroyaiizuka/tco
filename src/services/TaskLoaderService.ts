import type { FileCreated, TaskData, TaskInstance, DayState, TaskLogEntry } from '../types/index.js';
import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import type { FrontmatterService } from './FrontmatterService.js';
import { DayStateService } from './DayStateService.js';
import { RoutineService } from './RoutineService.js';
import { SectionConfigService } from './SectionConfigService.js';
import type { SettingsService } from './SettingsService.js';
import type { ExecutionLogService } from './ExecutionLogService.js';
import type { RunningTaskService } from './RunningTaskService.js';
import { buildDoneInstances, restoreDuplicatedInstances, restoreRunningInstances } from './TaskStateService.js';
import { orderKeyOf, savedOrderOf } from './TaskOrder.js';
import { generateInstanceId } from '../utils/id.js';
import { formatDate, frontmatterDate, timeToSeconds } from '../utils/date.js';
import { displayTitle, taskNoteName } from '../utils/taskTitle.js';
import { readExternalMarker, type MarkerReading } from './externalMarker.js';
import { frontmatterIsUtf8 } from '../utils/utf8.js';
import { isPluginTaskFile } from '../utils/taskFile.js';
import { UnreadableError } from '../utils/unreadable.js';

/**
 * A note of the task folder as read: a task (with the top-level keys its values were read from, by gray-matter), a
 * note whose frontmatter tco cannot parse, or one it could not read.
 */
export type TaskNote =
  | { readonly kind: 'task'; readonly filePath: string; readonly task: TaskData; readonly marker: MarkerReading; readonly keys: readonly string[] } |
  { readonly kind: 'unparsed'; readonly filePath: string; readonly marker: MarkerReading } |
  { readonly kind: 'unreadable'; readonly filePath: string; readonly error: unknown };

/**
 * The first note with this taskId (as TaskMutationService.findTaskByTaskId picks it) and its rows
 * in a loaded day: the note's own, plus logged runs of this taskId whose note is gone or renamed.
 * A copy of the note that kept the taskId has rows of its own and is left out. null without a note.
 */
export function taskWithRows(
  day: { instances: TaskInstance[]; tasks: TaskData[] },
  taskId: string,
): { task: TaskData; rows: TaskInstance[] } | null {
  const task = day.tasks.find(candidate => candidate.taskId === taskId);
  if (!task) return null;
  const notePaths = new Set(day.tasks.map(candidate => candidate.filePath));
  const rows = day.instances.filter(i =>
    i.task.filePath === task.filePath || (i.task.taskId === taskId && !notePaths.has(i.task.filePath)));
  return { task, rows };
}

/**
 * TaskLoaderService - Heart of the `tco list` command.
 * Loads tasks for a given date by scanning TaskChute/Task/ folder,
 * evaluating routines, applying DayState, and marking what is done
 * (execution log) and running (running-task.json), in the plugin's order.
 */
export class TaskLoaderService {
  private sectionConfig: SectionConfigService;
  private useOrderBasedSort: boolean;

  constructor(
    private readonly vault: VaultService,
    private readonly pathService: PathService,
    private readonly frontmatterService: FrontmatterService,
    private readonly dayStateService: DayStateService,
    private readonly settingsService: SettingsService,
    private readonly executionLogService: ExecutionLogService,
    private readonly runningTaskService: RunningTaskService,
  ) {
    const settings = this.settingsService.getSettings();
    this.sectionConfig = new SectionConfigService(settings.customSections);
    this.useOrderBasedSort = settings.useOrderBasedSort !== false;
  }

  /** Load all task instances for a given date (YYYY-MM-DD) */
  async loadTasksForDate(dateKey: string, now: Date = new Date()): Promise<TaskInstance[]> {
    return (await this.loadDay(dateKey, now)).instances;
  }

  /** The day's instances, every task note in the folder (due that day or not), and the day's executions and state they were built from. */
  async loadDay(dateKey: string, now: Date = new Date()): Promise<{
    instances: TaskInstance[]; tasks: TaskData[]; executions: TaskLogEntry[]; dayState: DayState;
  }> {
    const dayState = await this.dayStateService.loadDay(dateKey);
    const tasks = await this.loadTaskNotes();

    // Done rows first: a task with a visible execution that day gets no idle row.
    const executions = await this.executionLogService.loadExecutionsForDate(dateKey);
    const { instances, processedPaths } = buildDoneInstances(executions, tasks, dateKey, dayState, this.sectionConfig);

    for (const task of tasks) {
      if (processedPaths.has(task.filePath)) continue;
      try {
        instances.push(...this.instancesForTask(task, dateKey, dayState, now));
      } catch {
        // Skip a note whose frontmatter cannot be evaluated
      }
    }

    restoreDuplicatedInstances(instances, tasks, executions, dateKey, dayState, this.sectionConfig, now);

    const runningRecords = await this.runningTaskService.loadForDate(dateKey);
    restoreRunningInstances(runningRecords, instances, tasks, dateKey, dayState, this.sectionConfig, now);

    // Sort by order
    this.sortInstances(instances, dayState);

    return { instances, tasks, executions, dayState };
  }

  /** Every task note in the task folder, due on any day; a note that cannot be read or parsed is left out. */
  async loadTaskNotes(): Promise<TaskData[]> {
    return (await this.readTaskNotes()).flatMap(note => (note.kind === 'task' ? [note.task] : []));
  }

  /**
   * Every note in the task folder, read once, with what came of it: a task (with its marker, when it has one),
   * a note whose frontmatter tco cannot parse, or one it could not read (permissions, I/O). A note removed
   * between the listing and the read is left out. With `strict` (tco add's lookup, which must see every note),
   * each read that decides where to look and what is there is whole or an UnreadableError: the plugin's settings
   * (SettingsService.assertRead), the choice of the task folder's spelling, and its listing (VaultService); and a note
   * whose frontmatter holds bytes that are not UTF-8 is one tco could not read (readWholeNote).
   */
  async readTaskNotes({ strict = false }: { strict?: boolean } = {}): Promise<TaskNote[]> {
    if (strict) this.settingsService.assertRead();
    const taskFolderPath = this.pathService.getTaskFolderPath({ strict });
    const notes: TaskNote[] = [];
    for (const filePath of await this.vault.listMarkdownFiles(taskFolderPath, { strict })) {
      let raw: string;
      try {
        raw = strict ? await this.readWholeNote(filePath) : await this.vault.readFile(filePath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') notes.push({ kind: 'unreadable', filePath, error });
        continue;
      }
      let read: { keys: string[]; task: TaskData };
      try {
        const { data } = this.frontmatterService.parseString(raw);
        read = { keys: Object.keys(data), task: this.buildTaskData(filePath, data) };
      } catch {
        notes.push({ kind: 'unparsed', filePath, marker: readExternalMarker(raw, null) });
        continue;
      }
      const { keys } = read;
      const marker = readExternalMarker(raw, keys);
      const fileCreated = await this.readFileCreated(read.task, raw, strict);
      const task: TaskData = {
        ...read.task,
        ...(fileCreated ? { fileCreated } : {}),
        ...(marker.kind === 'marker' ? { externalMarker: marker.marker } : {}),
      };
      notes.push({ kind: 'task', filePath, marker, keys, task });
    }
    return notes;
  }

  /**
   * The birth time of a note the plugin lists on the day its file was made (shouldShowNonRoutineTask): a task to the
   * plugin (isTaskFile) that is not a routine and has no target_date, nor a createdMillis, which tco reads first. A
   * failed stat gives nothing, as the plugin then lists the note on no day; a strict lookup keeps the error, unless the
   * note was removed after its read (as one removed before it, it is on no day).
   */
  private async readFileCreated(task: TaskData, raw: string, strict: boolean): Promise<FileCreated | undefined> {
    const data = task.frontmatter;
    if (task.isRoutine || data.target_date || Number.isFinite(task.createdMillis) || !isPluginTaskFile(raw, data)) return undefined;
    try {
      return { birthtimeMs: await this.vault.birthtimeMs(task.filePath) };
    } catch (err) {
      if (!strict || (err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      const what = `tco could not read when ${task.filePath} was made (${(err as Error).message}); with no target_date, ` +
        'that is the day the plugin lists it on';
      return { error: new UnreadableError(what, 'Check that the note is there and readable, and run the command again.') };
    }
  }

  /**
   * A note's text for a lookup that must read what it holds: an Error when the bytes either frontmatter reader reads
   * are not UTF-8, which readFile would turn into U+FFFD and so into another id or key.
   */
  private async readWholeNote(filePath: string): Promise<string> {
    const bytes = await this.vault.readFileBytes(filePath);
    if (!frontmatterIsUtf8(bytes)) throw new Error('its frontmatter holds bytes that are not UTF-8');
    return bytes.toString('utf-8');
  }

  /**
   * Whether the note belongs to the day by what readTaskNotes read (the frontmatter and, for a task the plugin lists on
   * the day it was made, the file's birth time; no day state): an active routine when RoutineService.isDue (a
   * target_date other than routine_start is a move), a disabled routine or another task on its target_date, else on
   * the day it was made (resolveCreatedDate). Throws the error a strict read kept for that day.
   */
  isDueOn(taskData: TaskData, dateKey: string, now: Date = new Date()): boolean {
    const data = taskData.frontmatter;
    const isRoutine = taskData.isRoutine === true;
    const targetDate = frontmatterDate(data.target_date);

    if (isRoutine && taskData.routineEnabled !== false) {
      const routineStart = frontmatterDate(data.routine_start);
      const movedTargetDate = targetDate && targetDate !== routineStart ? targetDate : undefined;
      return RoutineService.isDue(dateKey, RoutineService.parseFrontmatter(data), movedTargetDate);
    }
    if (targetDate) return targetDate === dateKey;
    // Disabled routine without target_date: today; another task: the day it was made.
    if (isRoutine) return dateKey === formatDate(now);
    return this.resolveCreatedDate(taskData) === dateKey;
  }

  /** The day's state took the note's own row off the day: a hidden routine, or a deletion of that row. */
  isTakenOffOn(taskData: TaskData, dateKey: string, dayState: DayState): boolean {
    if (taskData.isRoutine === true && this.isHiddenInDayState(taskData.filePath, dayState)) return true;
    const instanceId = generateInstanceId(taskData.taskId || taskData.filePath, dateKey);
    return DayStateService.isInstanceDeleted(dayState, taskData.filePath, instanceId, taskData.taskId, dateKey);
  }

  private instancesForTask(
    taskData: TaskData,
    dateKey: string,
    dayState: DayState,
    now: Date,
  ): TaskInstance[] {
    if (!this.isDueOn(taskData, dateKey, now) || this.isTakenOffOn(taskData, dateKey, dayState)) return [];
    const instanceId = generateInstanceId(taskData.taskId || taskData.filePath, dateKey);

    // Determine slot key
    const slotKey = this.resolveSlotKey(taskData, dayState);

    const instance: TaskInstance = {
      task: taskData,
      instanceId,
      state: 'idle',
      slotKey,
      date: dateKey,
      createdMillis: taskData.createdMillis,
    };

    return [instance];
  }

  private buildTaskData(filePath: string, data: Record<string, unknown>): TaskData {
    const name = taskNoteName(filePath);
    const scheduledTime = this.resolveScheduledTime(data);
    return {
      filePath,
      frontmatter: data,
      name,
      taskId: typeof data.taskId === 'string' ? data.taskId : undefined,
      scheduledTime,
      targetDate: frontmatterDate(data.target_date),
      estimatedMinutes: typeof data.estimatedMinutes === 'number' ? data.estimatedMinutes : undefined,
      project: typeof data.project === 'string' ? data.project : undefined,
      projectPath: typeof data.projectPath === 'string' ? data.projectPath : undefined,
      isRoutine: data.isRoutine === true,
      routineType: typeof data.routine_type === 'string' ? data.routine_type as TaskData['routineType'] : undefined,
      routineEnabled: data.routine_enabled === false ? false : undefined,
      reminderTime: typeof data.reminder_time === 'string' ? data.reminder_time : undefined,
      createdMillis: typeof data.createdMillis === 'number' ? data.createdMillis : undefined,
    };
  }

  private resolveScheduledTime(data: Record<string, unknown>): string | undefined {
    if (typeof data.scheduled_time === 'string') {
      return data.scheduled_time;
    }
    if (typeof data['開始時刻'] === 'string') {
      return data['開始時刻'];
    }
    return undefined;
  }

  private isHiddenInDayState(filePath: string, dayState: DayState): boolean {
    return dayState.hiddenRoutines.some(h => {
      if (h.path !== filePath) return false;
      return DayStateService.isHidden(h);
    });
  }

  private resolveSlotKey(taskData: TaskData, dayState: DayState): string {
    const taskId = taskData.taskId;

    // 1. Check slot overrides in DayState
    if (taskId && Object.hasOwn(dayState.slotOverrides, taskId)) {
      return dayState.slotOverrides[taskId];
    }

    // 2. Calculate from scheduled_time
    if (taskData.scheduledTime) {
      const slot = this.sectionConfig.calculateSlotKeyFromTime(taskData.scheduledTime);
      if (slot) return slot;
    }

    // 3. Default to 'none'
    return 'none';
  }

  /** The note's createdMillis, else its file's birth time as the plugin reads it; throws the error a strict read kept. */
  private resolveCreatedDate(taskData: TaskData): string | undefined {
    if (typeof taskData.createdMillis === 'number' && Number.isFinite(taskData.createdMillis)) {
      return formatDate(new Date(taskData.createdMillis));
    }
    const made = taskData.fileCreated;
    if (!made) return undefined;
    if ('error' in made) throw made.error;
    // Obsidian's adapter.stat reports Math.round(birthtimeMs), which can carry the last half millisecond into the next day.
    return formatDate(new Date(Math.round(made.birthtimeMs)));
  }

  private sortInstances(instances: TaskInstance[], dayState: DayState): void {
    const slotKeys = this.sectionConfig.getSlotKeys();
    const slotIndex = (key: string): number => {
      if (key === 'none') return slotKeys.length; // 'none' goes last
      const idx = slotKeys.indexOf(key);
      return idx >= 0 ? idx : slotKeys.length; // unknown slots after known ones
    };

    instances.sort((a, b) => {
      // Slots in time order; a saved order counts only within its slot, as on the plugin's board.
      const slotDiff = slotIndex(a.slotKey) - slotIndex(b.slotKey);
      if (slotDiff !== 0) return slotDiff;
      if (this.useOrderBasedSort && a.slotKey === b.slotKey) {
        const orderA = savedOrderOf(dayState, orderKeyOf(a));
        const orderB = savedOrderOf(dayState, orderKeyOf(b));

        if (orderA !== undefined && orderB !== undefined) return orderA - orderB;
        if (orderA !== undefined) return -1;
        if (orderB !== undefined) return 1;
      }

      // Then scheduled time, then name
      const timeA = a.task.scheduledTime || '';
      const timeB = b.task.scheduledTime || '';
      if (timeA !== timeB) {
        const timeValueA = timeToSeconds(timeA);
        const timeValueB = timeToSeconds(timeB);

        if (timeValueA !== undefined && timeValueB !== undefined) {
          const diff = timeValueA - timeValueB;
          if (diff !== 0) return diff;
        } else if (timeValueA !== undefined) {
          return -1;
        } else if (timeValueB !== undefined) {
          return 1;
        }
      }
      return displayTitle(a.task).localeCompare(displayTitle(b.task));
    });
  }
}
