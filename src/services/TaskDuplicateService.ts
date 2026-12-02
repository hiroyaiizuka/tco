import type { DuplicatedInstance, TaskInstance } from '../types/index.js';
import type { DayStateService } from './DayStateService.js';
import type { SectionConfigService } from './SectionConfigService.js';
import type { TaskLoaderService } from './TaskLoaderService.js';
import type { TaskMutationService } from './TaskMutationService.js';
import { duplicateOrders } from './TaskOrder.js';
import { generateDuplicateInstanceId } from '../utils/id.js';
import { isValidTime } from '../utils/date.js';

export interface DuplicateOptions {
  /** HH:mm; the duplicate's own scheduled time (the plugin's scheduledTime override). */
  time?: string;
  slot?: string;
}

export interface DuplicateResult {
  taskId: string;
  taskTitle: string;
  instanceId: string;
  sourceInstanceId: string;
  date: string;
  slotKey: string;
  scheduledTime: string | null;
}

const STATE_RANK: Record<TaskInstance['state'], number> = { idle: 0, running: 1, paused: 1, done: 2 };

/**
 * The row a duplicate copies: the task's own rows before its duplicates, an idle
 * row before a running one before a done one, and among equals the last listed.
 */
function pickSource(rows: TaskInstance[]): TaskInstance | undefined {
  const own = rows.filter(row => row.isDuplicate !== true);
  const group = own.length > 0 ? own : rows;
  return group.reduce<TaskInstance | undefined>(
    (best, row) => (!best || STATE_RANK[row.state] <= STATE_RANK[best.state] ? row : best),
    undefined,
  );
}

/**
 * One more instance of a task on a day, as the plugin's "Duplicate selected task"
 * (TaskMutationService.duplicateInstance) saves it: an entry in the day's
 * `duplicatedInstances` and the order that puts it right after its source. The
 * plugin watches the state file and merges both, so nothing else is poked.
 */
export class TaskDuplicateService {
  constructor(
    private readonly taskLoaderService: TaskLoaderService,
    private readonly dayStateService: DayStateService,
    private readonly taskMutationService: TaskMutationService,
    private readonly sectionConfig: SectionConfigService,
  ) {}

  async duplicate(taskId: string, dateKey: string, now: Date, options: DuplicateOptions = {}): Promise<DuplicateResult> {
    if (options.time !== undefined && !isValidTime(options.time)) {
      throw new Error(`Invalid time: "${options.time}". Expected HH:mm.`);
    }
    if (options.slot !== undefined && !this.sectionConfig.isValidSlotKey(options.slot)) {
      const available = [...this.sectionConfig.getSlotKeys(), 'none'];
      throw new Error(`Invalid slot key: "${options.slot}". Use one of: ${available.join(', ')}`);
    }

    const instances = await this.taskLoaderService.loadTasksForDate(dateKey, now);
    const source = pickSource(instances.filter(inst => inst.task.taskId === taskId));
    if (!source) {
      const exists = await this.taskMutationService.findTaskByTaskId(taskId);
      throw new Error(exists
        ? `Task ${taskId} is not on the list for ${dateKey}. Pass --date with the day it is listed on.`
        : `Task not found: ${taskId}`);
    }

    const dayState = await this.dayStateService.loadDay(dateKey);
    const sourceEntry = source.isDuplicate === true
      ? dayState.duplicatedInstances.find(entry => entry.instanceId === source.instanceId)
      : undefined;
    // resolveDuplicateScheduleOptions: a duplicate of a duplicate keeps its times unless told otherwise.
    const scheduledTime = options.time ?? sourceEntry?.scheduledTime;
    const reminderTime = sourceEntry?.reminderTime;
    // resolveDuplicateSlotKey
    const slotKey = options.slot ??
      (options.time !== undefined ? this.sectionConfig.calculateSlotKeyFromTime(options.time) : undefined) ??
      source.slotKey;
    const createdMillis = now.getTime();
    const instanceId = generateDuplicateInstanceId(taskId, dateKey, now);
    const entry: DuplicatedInstance = {
      instanceId,
      originalPath: sourceEntry?.originalPath ?? source.task.filePath,
      slotKey,
      originalSlotKey: source.slotKey,
      timestamp: createdMillis,
      createdMillis,
      originalTaskId: sourceEntry?.originalTaskId ?? source.task.taskId,
      ...(scheduledTime !== undefined ? { scheduledTime } : {}),
      ...(reminderTime !== undefined ? { reminderTime } : {}),
    };
    const task = scheduledTime === undefined
      ? source.task
      : { ...source.task, scheduledTime: scheduledTime ?? undefined };
    const orders = duplicateOrders(instances, dayState, source, {
      task, instanceId, state: 'idle', slotKey, date: dateKey, createdMillis, isDuplicate: true,
    });

    await this.dayStateService.updateDay(dateKey, day => {
      if (!day.duplicatedInstances.some(existing => existing.instanceId === instanceId)) {
        day.duplicatedInstances.push(entry);
      }
      // TaskOrderManager.buildOrderMeta: each written key gets a later updatedAt than any it had.
      const meta = { ...day.ordersMeta };
      let cursor = now.getTime();
      for (const [key, order] of Object.entries(orders)) {
        const updatedAt = Math.max(cursor, (meta[key]?.updatedAt ?? -1) + 1);
        day.orders[key] = order;
        meta[key] = { order, updatedAt };
        cursor = updatedAt + 1;
      }
      day.ordersMeta = meta;
    });

    return {
      taskId,
      taskTitle: source.task.name,
      instanceId,
      sourceInstanceId: source.instanceId,
      date: dateKey,
      slotKey,
      scheduledTime: task.scheduledTime ?? null,
    };
  }
}
