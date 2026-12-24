import type {
  DayState, DeletedInstance, DuplicatedInstance, ExecutionReview, HiddenRoutine, RunningTaskRecord, TaskData, TaskInstance, TaskLogEntry,
} from '../types/index.js';
import type { SectionConfigService } from './SectionConfigService.js';
import { DayStateService } from './DayStateService.js';
import { canBeOf, isAnothersPlace } from './notesOfRecords.js';
import { loggedPath, noteShownByPlugin, tasksOfRuns, type UndecidedRun } from './runsOfTasks.js';
import { generateInstanceId } from '../utils/id.js';
import { text } from '../utils/logKeys.js';
import { isFiniteNumber, toFiveScale } from '../utils/number.js';
import { calculateCrossDayDuration, formatTimeHMS, timeToSeconds } from '../utils/date.js';
import { titleFromPath } from '../utils/taskTitle.js';

/**
 * How `tco list` decides each row's state, ported from the plugin's board load:
 * done rows from the execution log (TaskLoaderService.loadTodayExecutions /
 * createTaskFromExecutions; where tco differs: docs/architecture.md, LEV-584), then running timers on top
 * (RunningTasksService.restoreForDate).
 */

/** Execution length in seconds: durationSec when the log has it, else stop − start across midnight. */
export function resolveDurationSec(entry: TaskLogEntry): number | undefined {
  if (typeof entry.durationSec === 'number' && Number.isFinite(entry.durationSec)) {
    return Math.max(0, Math.floor(entry.durationSec));
  }
  const start = timeToSeconds(text(entry.startTime));
  const stop = timeToSeconds(text(entry.stopTime));
  if (start === undefined || stop === undefined) return undefined;
  return Math.floor(calculateCrossDayDuration(new Date(start * 1000), new Date(stop * 1000)) / 1000);
}

/** The comment and levels left on an execution, as the plugin's log view reads them. */
export function reviewOf(entry: TaskLogEntry): ExecutionReview {
  const review: ExecutionReview = {};
  if (typeof entry.executionComment === 'string') review.executionComment = entry.executionComment;
  if (isFiniteNumber(entry.focusLevel)) review.focusLevel = toFiveScale(entry.focusLevel);
  if (isFiniteNumber(entry.energyLevel)) review.energyLevel = toFiveScale(entry.energyLevel);
  return review;
}

/** Plugin TaskLoaderService.isVisibleInstance: not deleted, not hidden by instance or by path. */
export function isInstanceVisible(instanceId: string, path: string, taskId: string | undefined, dayState: DayState): boolean {
  if (DayStateService.isInstanceDeleted(dayState, path, instanceId, taskId)) return false;
  return !dayState.hiddenRoutines.some(entry => {
    if (!DayStateService.isHidden(entry)) return false;
    if (entry.instanceId === instanceId) return true;
    return (entry.instanceId === null || entry.instanceId === undefined) && entry.path === path;
  });
}

/**
 * One done row per visible execution, under the task it is of (runsOfTasks.ts). A note with one is listed only through
 * those rows (no idle row), unless its runs are all of the day's duplicates: `processedPaths`. `undecided` holds the runs whose task the
 * log does not tell: a command that writes by the rows asks refuseUndecidedRun first. `othersRanAt` are the notes
 * the plugin shows a run of another task under (isRunPlace).
 */
export function buildDoneInstances(
  executions: TaskLogEntry[],
  tasks: TaskData[],
  dateKey: string,
  dayState: DayState,
  sectionConfig: SectionConfigService,
): { instances: TaskInstance[]; processedPaths: Set<string>; undecided: UndecidedRun[]; othersRanAt: Set<string> } {
  const instances: TaskInstance[] = [];
  const processedPaths = new Set<string>();
  const undecided: UndecidedRun[] = [];
  const othersRanAt = new Set<string>();
  const runs = tasksOfRuns(executions, tasks);
  // The note's own row may be saved among its duplicates, under the id tco or the plugin gives it.
  const ownIdEnds = [generateInstanceId('', dateKey), DayStateService.pluginRowId('', dateKey)];
  const duplicateIds = new Set(dayState.duplicatedInstances.flatMap(entry => text(entry.instanceId) ?? [])
    .filter(id => !ownIdEnds.some(end => id.endsWith(end))));
  // By the taskId too: a run of its own is left without the note when that is renamed since.
  const ownRanAt = new Set(runs.filter(({ entry }) => !duplicateIds.has(text(entry.instanceId) ?? ''))
    .flatMap(({ entry, note }) => tasks.filter(task => task === note || (!!task.taskId && task.taskId === text(entry.taskId)))));

  for (const { entry, task, note, mayBeOf } of runs) {
    const instanceId = text(entry.instanceId) ?? generateInstanceId(task.taskId || task.filePath, dateKey);
    const isVisibleFor = (one: TaskData): boolean => isInstanceVisible(instanceId, one.filePath, one.taskId, dayState);
    // The note it is shown under may be off the day, and the run of one that is not.
    if (mayBeOf?.some(one => isVisibleFor(one.task))) undecided.push({ entry, instanceId, mayBeOf });
    // The plugin hides a run of another task than the note's by the path in the log, not by where that task is now.
    const shown = noteShownByPlugin(entry, tasks);
    if (shown && !canBeOf(entry, shown) && isInstanceVisible(instanceId, loggedPath(entry) ?? '', text(entry.taskId), dayState)) {
      othersRanAt.add(shown.filePath);
    }
    if (!isVisibleFor(task)) continue;
    const rawSlot = text(entry.slotKey);
    instances.push({
      task,
      instanceId,
      state: 'done',
      slotKey: rawSlot && sectionConfig.isValidSlotKey(rawSlot)
        ? rawSlot
        : sectionConfig.calculateSlotKeyFromTime(text(entry.startTime)) ?? 'none',
      date: dateKey,
      startTime: text(entry.startTime),
      stopTime: text(entry.stopTime),
      durationSec: resolveDurationSec(entry),
      ...reviewOf(entry),
    });
    if (note && ownRanAt.has(note)) processedPaths.add(note.filePath);
  }
  return { instances, processedPaths, undecided, othersRanAt };
}

/** Plugin RunningTasksService.restoreForDate › isHiddenRecord. */
function isHiddenRecord(record: RunningTaskRecord, instances: TaskInstance[], hidden: HiddenRoutine[]): boolean {
  const hasVisibleInstance = !!record.instanceId && instances.some(inst => inst.instanceId === record.instanceId);
  return hidden.some(entry => {
    if (!DayStateService.isHidden(entry)) return false;
    const entryInstanceId = text(entry.instanceId);
    if (entryInstanceId) {
      return record.instanceId ? entryInstanceId === record.instanceId : entry.path === record.taskPath;
    }
    return !hasVisibleInstance && entry.path === record.taskPath;
  });
}

/** Plugin RunningTasksService.restoreForDate › isDeletedRecord. */
function isDeletedRecord(record: RunningTaskRecord, deleted: DeletedInstance[]): boolean {
  return deleted.some(entry => {
    if (!DayStateService.isDeleted(entry) && !(entry.deletionType === 'permanent' && DayStateService.isLegacyDeletion(entry))) {
      return false;
    }
    const hasInstanceId = !!entry.instanceId;
    if (hasInstanceId && record.instanceId && entry.instanceId === record.instanceId) return true;
    if (!entry.path || entry.path !== record.taskPath) return false;
    if (hasInstanceId) return !record.instanceId;
    if (entry.deletionType === 'permanent') return true;
    return entry.deletionType === 'temporary' && record.isRoutine === true;
  });
}

/**
 * Mark the rows that have a running timer, matching each record by instanceId,
 * then by path, then by taskId (idle rows only), and add a row for a record
 * whose task is not on the list that day. Mutates and extends `instances`.
 */
export function restoreRunningInstances(
  records: RunningTaskRecord[],
  instances: TaskInstance[],
  tasks: TaskData[],
  dateKey: string,
  dayState: DayState,
  sectionConfig: SectionConfigService,
  now: Date,
): void {
  const deletedPaths = new Set(dayState.deletedInstances
    .filter(entry => entry.deletionType === 'permanent' && (DayStateService.isDeleted(entry) || DayStateService.isLegacyDeletion(entry)))
    .map(entry => entry.path)
    .filter((path): path is string => typeof path === 'string'));

  for (const record of records) {
    if (record.date !== dateKey) continue;
    if (deletedPaths.has(record.taskPath)) continue;
    if (isHiddenRecord(record, instances, dayState.hiddenRoutines)) continue;
    if (isDeletedRecord(record, dayState.deletedInstances)) continue;

    const start = new Date(record.startTime);
    const startTime = Number.isNaN(start.getTime()) ? undefined : formatTimeHMS(start);
    const slotKey = record.slotKey || sectionConfig.getCurrentTimeSlot(now);

    // Not the row of a duplicate that has a timer of its own: the task's may have no row left that day (tco move).
    const isFree = (inst: TaskInstance): boolean =>
      inst.state === 'idle' && !(inst.isDuplicate && records.some(({ instanceId }) => instanceId === inst.instanceId));
    const running = instances.find(inst => !!record.instanceId && inst.instanceId === record.instanceId) ??
      instances.find(inst => isFree(inst) && inst.task.filePath === record.taskPath) ??
      instances.find(inst => isFree(inst) && !!record.taskId && inst.task.taskId === record.taskId);

    if (running) {
      if (running.slotKey !== slotKey) {
        running.originalSlotKey ??= running.slotKey;
        running.slotKey = slotKey;
      }
      running.state = 'running';
      running.startTime = startTime;
      running.stopTime = undefined;
      running.durationSec = undefined;
      running.executionComment = undefined;
      running.focusLevel = undefined;
      running.energyLevel = undefined;
      if (record.instanceId) running.instanceId = record.instanceId;
      running.originalSlotKey ??= record.originalSlotKey;
      running.timers = [...(running.timers ?? []), record];
      continue;
    }

    const task = tasks.find(candidate => candidate.filePath === record.taskPath);
    if (!task) continue;
    instances.push({
      task,
      instanceId: record.instanceId || generateInstanceId(task.taskId || task.filePath, dateKey),
      state: 'running',
      slotKey,
      originalSlotKey: record.originalSlotKey,
      date: dateKey,
      startTime,
      createdMillis: task.createdMillis,
      timers: [record],
    });
  }
}

/** Plugin TaskLoaderService.applyDuplicatedRecordOverrides: the duplicate's own scheduled time and reminder. */
export function withDuplicateOverrides(task: TaskData, entry: DuplicatedInstance): TaskData {
  if (entry.scheduledTime === undefined && entry.reminderTime === undefined) return task;
  const frontmatter = { ...task.frontmatter };
  const cloned: TaskData = { ...task, frontmatter };
  if (entry.scheduledTime !== undefined) {
    if (entry.scheduledTime === null) {
      delete cloned.scheduledTime;
      delete frontmatter.scheduled_time;
    } else {
      cloned.scheduledTime = entry.scheduledTime;
      frontmatter.scheduled_time = entry.scheduledTime;
    }
    delete frontmatter['開始時刻'];
  }
  if (entry.reminderTime !== undefined) {
    if (typeof entry.reminderTime === 'string') {
      cloned.reminderTime = entry.reminderTime;
      frontmatter.reminder_time = entry.reminderTime;
    } else {
      delete cloned.reminderTime;
      delete frontmatter.reminder_time;
    }
  }
  return cloned;
}

/**
 * Plugin TaskLoaderService.addDuplicatedInstances: a row already on the list
 * with the duplicate's instanceId (it ran) is marked as the duplicate; any other
 * entry adds a row of the note at `originalPath`, whether or not the note itself
 * is listed that day: done when a run carries its instanceId (one hidden with its
 * routine's path still shows), else idle. Mutates and extends `instances`.
 */
export function restoreDuplicatedInstances(
  instances: TaskInstance[],
  tasks: TaskData[],
  executions: TaskLogEntry[],
  dateKey: string,
  dayState: DayState,
  sectionConfig: SectionConfigService,
  now: Date,
): void {
  for (const entry of dayState.duplicatedInstances) {
    const instanceId = text(entry.instanceId);
    const originalPath = text(entry.originalPath);
    if (!instanceId || !originalPath) continue;
    if (entry.restoredAt && entry.createdMillis && entry.restoredAt > entry.createdMillis) continue;

    const existing = instances.find(inst => inst.instanceId === instanceId);
    if (existing) {
      existing.isDuplicate = true;
      existing.task = withDuplicateOverrides(existing.task, entry);
      if (!existing.task.taskId && entry.originalTaskId) existing.task = { ...existing.task, taskId: entry.originalTaskId };
      existing.originalSlotKey ??= entry.originalSlotKey;
      existing.createdMillis ??= entry.createdMillis ?? entry.timestamp;
      continue;
    }

    const isTaken = isAnothersPlace(originalPath, entry.originalTaskId, tasks);
    const ofTask = tasks.filter(task => !!entry.originalTaskId && task.taskId === entry.originalTaskId);
    // With no note at its place, it is of the one with its taskId, renamed since. Of two, either may be the one.
    const file = isTaken ? ofTask[0] : tasks.find(task => task.filePath === originalPath) ?? (ofTask.length === 1 ? ofTask[0] : undefined);
    const base: TaskData = file
      ? { ...file, taskId: file.taskId ?? entry.originalTaskId }
      : { filePath: originalPath, frontmatter: {}, name: titleFromPath(originalPath) ?? originalPath, taskId: entry.originalTaskId };
    const task = withDuplicateOverrides(base, entry);
    if (DayStateService.isInstanceDeleted(dayState, task.filePath, instanceId, task.taskId)) continue;
    // ignorePathHidden: hiding the note's routine for the day leaves its duplicates.
    if (dayState.hiddenRoutines.some(hidden => DayStateService.isHidden(hidden) && hidden.instanceId === instanceId)) continue;
    const run = executions.find(execution => text(execution.instanceId) === instanceId);
    instances.push({
      task,
      instanceId,
      state: run ? 'done' : 'idle',
      slotKey: text(entry.slotKey) ?? text(run?.slotKey) ?? sectionConfig.calculateSlotKeyFromTime(task.scheduledTime) ?? 'none',
      originalSlotKey: entry.originalSlotKey,
      date: dateKey,
      createdMillis: entry.createdMillis ?? entry.timestamp ?? now.getTime(),
      isDuplicate: true,
      ...(run
        ? {
            startTime: text(run.startTime),
            stopTime: text(run.stopTime),
            durationSec: resolveDurationSec(run),
            ...reviewOf(run),
          }
        : {}),
    });
  }
}
