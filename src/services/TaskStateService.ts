import type {
  DayState, DeletedInstance, DuplicatedInstance, ExecutionReview, HiddenRoutine, RunningTaskRecord, TaskData, TaskInstance, TaskLogEntry,
} from '../types/index.js';
import type { SectionConfigService } from './SectionConfigService.js';
import { DayStateService } from './DayStateService.js';
import { generateInstanceId } from '../utils/id.js';
import { text } from '../utils/logKeys.js';
import { isFiniteNumber, toFiveScale } from '../utils/number.js';
import { calculateCrossDayDuration, formatTimeHMS, timeToSeconds } from '../utils/date.js';

/**
 * How `tco list` decides each row's state, ported from the plugin's board load:
 * done rows from the execution log (TaskLoaderService.loadTodayExecutions /
 * createTaskFromExecutions), then running timers on top
 * (RunningTasksService.restoreForDate).
 */

function titleFromPath(path: string | undefined): string | undefined {
  const filename = path?.split('/').pop();
  if (!filename) return undefined;
  return filename.endsWith('.md') ? filename.slice(0, -3) : filename;
}

/** The task's title as an execution recorded it: taskTitle, legacy taskName, or the note's file name. */
export function executionTitle(entry: TaskLogEntry): string | undefined {
  return text(entry.taskTitle) ?? text(entry.taskName) ?? titleFromPath(text(entry.taskPath));
}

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
 * One done row per execution. Executions are grouped by title as the plugin
 * does; a task file with at least one visible done row is listed only through
 * those rows (no idle row), which is what `processedPaths` returns.
 */
export function buildDoneInstances(
  executions: TaskLogEntry[],
  tasks: TaskData[],
  dateKey: string,
  dayState: DayState,
  sectionConfig: SectionConfigService,
): { instances: TaskInstance[]; processedPaths: Set<string> } {
  const instances: TaskInstance[] = [];
  const processedPaths = new Set<string>();
  const normalized = executions.map(entry => {
    const taskPath = text(entry.taskPath);
    const rawSlot = text(entry.slotKey);
    return {
      entry,
      taskPath,
      taskTitle: executionTitle(entry) ?? 'Untitled task',
      slotKey: rawSlot && sectionConfig.isValidSlotKey(rawSlot)
        ? rawSlot
        : sectionConfig.calculateSlotKeyFromTime(text(entry.startTime)) ?? 'none',
    };
  });

  const seenTitles = new Set<string>();
  for (const { taskTitle, taskPath } of normalized) {
    if (seenTitles.has(taskTitle)) continue;
    seenTitles.add(taskTitle);

    const file = tasks.find(task => (taskPath && task.filePath === taskPath) || task.name === taskTitle);
    const group = normalized.filter(execution => execution.taskTitle === taskTitle);
    const task: TaskData = file ?? {
      filePath: group[0].taskPath ?? `${taskTitle}.md`,
      frontmatter: {},
      name: taskTitle,
      taskId: text(group[0].entry.taskId),
    };

    let created = 0;
    for (const execution of group) {
      const instanceId = text(execution.entry.instanceId) ??
        generateInstanceId(task.taskId || task.filePath, dateKey);
      if (!isInstanceVisible(instanceId, task.filePath, task.taskId, dayState)) continue;
      instances.push({
        task,
        instanceId,
        state: 'done',
        slotKey: execution.slotKey,
        date: dateKey,
        startTime: text(execution.entry.startTime),
        stopTime: text(execution.entry.stopTime),
        durationSec: resolveDurationSec(execution.entry),
        ...reviewOf(execution.entry),
      });
      created += 1;
    }
    if (created > 0 && file) processedPaths.add(file.filePath);
  }
  return { instances, processedPaths };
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

    const running = instances.find(inst => !!record.instanceId && inst.instanceId === record.instanceId) ??
      instances.find(inst => inst.state === 'idle' && inst.task.filePath === record.taskPath) ??
      instances.find(inst => inst.state === 'idle' && !!record.taskId && inst.task.taskId === record.taskId);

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

    const file = tasks.find(task => task.filePath === originalPath);
    const base: TaskData = file
      ? { ...file, taskId: file.taskId ?? entry.originalTaskId }
      : { filePath: originalPath, frontmatter: {}, name: titleFromPath(originalPath) ?? originalPath, taskId: entry.originalTaskId };
    const task = withDuplicateOverrides(base, entry);
    // Plugin isDeleted: only an entry naming the duplicate, or a permanent deletion of the task or note, removes it.
    if (dayState.deletedInstances.some(deleted => DayStateService.isInForce(deleted) && (deleted.instanceId === instanceId ||
      (deleted.deletionType === 'permanent' && ((!!task.taskId && deleted.taskId === task.taskId) || deleted.path === task.filePath))))) continue;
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
