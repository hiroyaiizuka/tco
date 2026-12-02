import type { TaskData, TaskInstance, DayState, TaskLogEntry } from '../types/index.js';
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
import { formatDate, timeToSeconds } from '../utils/date.js';
import { displayTitle } from '../utils/taskTitle.js';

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
    const taskFolderPath = this.pathService.getTaskFolderPath();
    const mdFiles = await this.vault.listMarkdownFiles(taskFolderPath);
    const dayState = await this.dayStateService.loadDay(dateKey);
    const tasks = await this.loadTaskFiles(mdFiles);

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

  /** Parse every task note once; a note that cannot be parsed is skipped. */
  private async loadTaskFiles(mdFiles: string[]): Promise<TaskData[]> {
    const tasks: TaskData[] = [];
    for (const filePath of mdFiles) {
      try {
        const { data } = await this.frontmatterService.parseFrontmatter(filePath);
        tasks.push(this.buildTaskData(filePath, data));
      } catch {
        // Skip files that can't be parsed
      }
    }
    return tasks;
  }

  private instancesForTask(
    taskData: TaskData,
    dateKey: string,
    dayState: DayState,
    now: Date,
  ): TaskInstance[] {
    const filePath = taskData.filePath;
    const data = taskData.frontmatter;
    const isRoutine = taskData.isRoutine === true;
    const routineEnabled = taskData.routineEnabled !== false;

    let shouldShow: boolean;

    if (isRoutine && routineEnabled) {
      // Active routine: use RoutineService.isDue()
      const targetDate = this.normalizeDateValue(data.target_date);
      const routineStart = this.normalizeDateValue(data.routine_start);
      const movedTargetDate = targetDate && targetDate !== routineStart
        ? targetDate
        : undefined;
      const rule = RoutineService.parseFrontmatter(data);
      shouldShow = RoutineService.isDue(dateKey, rule, movedTargetDate);
    } else if (isRoutine && !routineEnabled) {
      // Disabled routine: show on target_date only, or today if no target_date
      const targetDate = this.normalizeDateValue(data.target_date);
      if (targetDate) {
        shouldShow = targetDate === dateKey;
      } else {
        shouldShow = dateKey === formatDate(now);
      }
    } else {
      // Non-routine: show on target_date, or creation date
      const targetDate = this.normalizeDateValue(data.target_date);
      if (targetDate) {
        shouldShow = targetDate === dateKey;
      } else {
        const createdDate = this.resolveCreatedDate(taskData);
        if (createdDate) {
          shouldShow = createdDate === dateKey;
        } else {
          shouldShow = false;
        }
      }
    }

    if (!shouldShow) return [];

    // Check hidden routines
    if (isRoutine && this.isHiddenInDayState(filePath, dayState)) {
      return [];
    }

    // Check deleted instances
    const instanceId = generateInstanceId(taskData.taskId || filePath, dateKey);
    if (DayStateService.isInstanceDeleted(dayState, filePath, instanceId, taskData.taskId, dateKey)) {
      return [];
    }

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
    const name = filePath.split('/').pop()?.replace(/\.md$/, '') || '';
    const scheduledTime = this.resolveScheduledTime(data);
    return {
      filePath,
      frontmatter: data,
      name,
      taskId: typeof data.taskId === 'string' ? data.taskId : undefined,
      scheduledTime,
      targetDate: this.normalizeDateValue(data.target_date),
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

  private normalizeDateValue(value: unknown): string | undefined {
    if (typeof value === 'string') {
      return this.normalizeDateString(value);
    }
    if (value instanceof Date && Number.isFinite(value.getTime())) {
      const y = value.getUTCFullYear();
      const m = String(value.getUTCMonth() + 1).padStart(2, '0');
      const d = String(value.getUTCDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }
    return undefined;
  }

  private normalizeDateString(value: string): string | undefined {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) return undefined;

    const y = parseInt(match[1], 10);
    const m = parseInt(match[2], 10);
    const d = parseInt(match[3], 10);
    const parsed = new Date(y, m - 1, d);
    if (
      parsed.getFullYear() !== y ||
      parsed.getMonth() + 1 !== m ||
      parsed.getDate() !== d
    ) {
      return undefined;
    }
    return value;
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

  private resolveCreatedDate(taskData: TaskData): string | undefined {
    if (typeof taskData.createdMillis !== 'number' || !Number.isFinite(taskData.createdMillis)) {
      return undefined;
    }
    return formatDate(new Date(taskData.createdMillis));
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
