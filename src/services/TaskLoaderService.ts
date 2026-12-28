import type { TaskData, TaskInstance, DayState, TaskLogEntry } from '../types/index.js';
import type { VaultFileSnapshot, VaultService } from './VaultService.js';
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
import { isMissing, UNPARSED } from '../utils/unreadable.js';
import { createdDay, readFileCreated } from './taskCreatedDay.js';
import type { UndecidedRun } from './runsOfTasks.js';
import { isPluginTaskFile } from '../utils/taskFile.js';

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
 * A copy of the note that kept the taskId has rows of its own and is left out. null without a note. `filePath` names
 * the note when it was chosen already.
 */
export function taskWithRows(
  day: { instances: TaskInstance[]; tasks: TaskData[] },
  taskId: string,
  filePath?: string,
): { task: TaskData; rows: TaskInstance[] } | null {
  const task = day.tasks.find(candidate => candidate.taskId === taskId && (filePath ?? candidate.filePath) === candidate.filePath);
  if (!task) return null;
  return { task, rows: rowsOfNote(day, task) };
}

/** The rows of a note as taskWithRows gives them; those of a note without a taskId are the ones at its path. */
export function rowsOfNote({ instances, tasks }: { instances: TaskInstance[]; tasks: TaskData[] }, note: TaskData): TaskInstance[] {
  if (!note.taskId) return instances.filter(row => row.task.filePath === note.filePath);
  const copies = new Set(tasks.filter(other => other.taskId === note.taskId && other.filePath !== note.filePath).map(other => other.filePath));
  return instances.filter(row => row.task.taskId === note.taskId && !copies.has(row.task.filePath));
}

/**
 * The plugin starts no scheduled AI task whose note it shows a started or finished run of today under, whichever task
 * the run is of.
 */
export const isRunPlace = (day: { instances: readonly TaskInstance[]; othersRanAt: ReadonlySet<string> }, filePath: string): boolean =>
  day.othersRanAt.has(filePath) || day.instances.some(row => row.state !== 'idle' && row.task.filePath === filePath);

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

  /**
   * The day's instances, every task note in the folder (due that day or not), the day's executions and state they
   * were built from, and the runs among them whose task the log does not tell (refuseUndecidedRun). With `versions`,
   * each task note holds the version read (TaskData.read), for a command that writes one.
   * With `strictLog`, an execution log that is there but cannot be read throws (ExecutionLogService.loadMonth), for a
   * command that writes by what the log says was done, a task chosen by its title, or a list or a task that tells what is done
   * (`list`, `today`, `show`); else the day is shown as if nothing had been.
   * With `unparsed`, a note that does not parse is a task too, with nothing in its frontmatter (UNPARSED): for a command
   * that must find the row of a timer, which goes on when a person breaks its note.
   */
  async loadDay(dateKey: string, now: Date = new Date(), { versions = false, strictLog = false, unparsed = false }: { versions?: boolean; strictLog?: boolean; unparsed?: boolean } = {}): Promise<{
    instances: TaskInstance[]; tasks: TaskData[]; executions: TaskLogEntry[]; dayState: DayState; undecided: UndecidedRun[];
    othersRanAt: Set<string>;
  }> {
    // A stop writes the log and then drops the timer: one made after the log is read and before the timers are is seen in
    // neither, so nothing is read between the two. Of a log and a state tco cannot read, the log is the error told.
    const [stateRead] = await Promise.allSettled([this.dayStateService.loadDay(dateKey)]);
    const tasks = await this.loadTaskNotes(versions, unparsed);
    const executions = await this.executionLogService.loadExecutionsForDate(dateKey, { strict: strictLog });
    if (stateRead.status === 'rejected') throw stateRead.reason;
    const dayState = stateRead.value;
    // Done rows first: a task with a visible execution that day gets no idle row.
    const { instances, processedPaths, undecided, othersRanAt } = buildDoneInstances(executions, tasks, dateKey, dayState, this.sectionConfig);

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

    return { instances, tasks, executions, dayState, undecided, othersRanAt };
  }

  /** Every task note in the task folder, due on any day; a note that cannot be read or parsed is left out (`unparsed` as in loadDay). */
  async loadTaskNotes(versions = false, unparsed = false): Promise<TaskData[]> {
    return (await this.readTaskNotes({ versions })).flatMap(note => (note.kind === 'task' ? [note.task] : unparsed && note.kind === 'unparsed' ? [this.buildTaskData(note.filePath, UNPARSED)] : []));
  }

  /**
   * Every note in the task folder, read once, with what came of it: a task (with its marker, when it has one),
   * a note whose frontmatter tco cannot parse, or one it could not read (permissions, I/O). A note removed
   * between the listing and the read is left out. With `strict` (tco add's lookup, which must see every note),
   * each read that decides where to look and what is there is whole or an UnreadableError: the plugin's settings
   * (SettingsService.assertRead), the choice of the task folder's spelling, and its listing (VaultService); and a note
   * whose frontmatter holds bytes that are not UTF-8 is one tco could not read (readWholeNote). `versions` as in loadDay.
   */
  async readTaskNotes({ strict = false, versions = false }: { strict?: boolean; versions?: boolean } = {}): Promise<TaskNote[]> {
    if (strict) this.settingsService.assertRead();
    const taskFolderPath = this.pathService.getTaskFolderPath({ strict });
    const notes: TaskNote[] = [];
    for (const filePath of await this.vault.listMarkdownFiles(taskFolderPath, { strict })) {
      let raw: string;
      let version: VaultFileSnapshot | undefined;
      try {
        if (versions) version = await this.vault.readNote(filePath);
        raw = version?.content ?? (strict ? await this.readWholeNote(filePath) : await this.vault.readFile(filePath));
      } catch (error) {
        if (!isMissing(error)) notes.push({ kind: 'unreadable', filePath, error });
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
      const fileCreated = await readFileCreated(this.vault, read.task, raw, strict);
      const task: TaskData = {
        ...read.task,
        ...(fileCreated ? { fileCreated } : {}),
        ...(marker.kind === 'marker' ? { externalMarker: marker.marker } : {}),
        ...(version ? { read: version } : {}),
        ...(isOnlyAFile(read.task, raw) ? { notATask: true } : {}),
      };
      notes.push({ kind: 'task', filePath, marker, keys, task });
    }
    return notes;
  }

  /**
   * One note as it is now: the version read, for writing only over that one, and the task it holds, or null when its
   * frontmatter does not parse. A birth time tco cannot read is an error when the task's day is asked (isDueOn).
   */
  async readTask(filePath: string): Promise<{ read: VaultFileSnapshot; task: TaskData | null }> {
    const read = await this.vault.readFileWithSnapshot(filePath);
    let task: TaskData;
    try {
      task = this.buildTaskData(filePath, this.frontmatterService.parseString(read.content).data);
    } catch {
      return { read, task: null };
    }
    const fileCreated = await readFileCreated(this.vault, task, read.content, true);
    return { read, task: fileCreated ? { ...task, fileCreated } : task };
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
   * the day it was made (taskCreatedDay.createdDay). Throws the error a strict read kept for that day.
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
    return createdDay(taskData) === dateKey;
  }

  /** The day's state took the note's own row off the day: a hidden routine (not a duplicate of it), or a deletion of that row. */
  isTakenOffOn(taskData: TaskData, dateKey: string, dayState: DayState): boolean {
    const instanceId = generateInstanceId(taskData.taskId || taskData.filePath, dateKey);
    if (taskData.isRoutine === true && DayStateService.isInstanceHidden(dayState, taskData.filePath, instanceId, dateKey)) return true;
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

  /** The time slot the task is planned in that day, not where its timer runs. */
  resolveSlotKey(taskData: TaskData, dayState: DayState): string {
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

/** A taskId, a routine or a day (isDueOn) each makes a note one `tco list` can show. */
function isOnlyAFile(task: TaskData, raw: string): boolean {
  return !task.taskId && !task.isRoutine && !task.targetDate && !Number.isFinite(task.createdMillis) && !isPluginTaskFile(raw, task.frontmatter);
}
