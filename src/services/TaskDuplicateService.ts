import type { DuplicatedInstance, TaskInstance } from '../types/index.js';
import type { DayStateService } from './DayStateService.js';
import type { SectionConfigService } from './SectionConfigService.js';
import { canBeOf } from './notesOfRecords.js';
import { taskWithRows, type TaskLoaderService } from './TaskLoaderService.js';
import type { TaskMutationService } from './TaskMutationService.js';
import { applyOrders, boardState, duplicateOrders } from './TaskOrder.js';
import { withDuplicateOverrides } from './TaskStateService.js';
import { generateDuplicateInstanceId } from '../utils/id.js';
import { displayTitle } from '../utils/taskTitle.js';
import { isValidTime } from '../utils/date.js';
import { TcoError } from '../utils/tcoError.js';

export interface DuplicateOptions {
  /** HH:mm; the duplicate's own scheduled time (the plugin's scheduledTime override). */
  time?: string;
  slot?: string;
  /** The note whose rows alone are copied from, when another may have the same taskId. */
  filePath?: string;
}

export interface DuplicateResult {
  taskId: string;
  /** The name TaskChute shows (frontmatter title, else the file name). */
  title: string;
  instanceId: string;
  sourceInstanceId: string;
  date: string;
  slotKey: string;
  scheduledTime: string | null;
}

const STATE_RANK = { idle: 0, running: 1, done: 2 } as const;

/**
 * The row a duplicate copies: the task's own rows before its duplicates, an idle
 * row before a running one before a done one, and among equals the last listed.
 */
function pickSource(rows: TaskInstance[]): TaskInstance | undefined {
  const own = rows.filter(row => row.isDuplicate !== true);
  const group = own.length > 0 ? own : rows;
  return group.reduce<TaskInstance | undefined>(
    (best, row) => (!best || STATE_RANK[boardState(row.state)] <= STATE_RANK[boardState(best.state)] ? row : best),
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
      throw new TcoError('invalid_argument', `Invalid time: "${options.time}". Expected HH:mm.`);
    }
    if (options.slot !== undefined) this.sectionConfig.requireValidSlotKey(options.slot);

    const day = await this.taskLoaderService.loadDay(dateKey, now);
    const { instances, dayState } = day;
    const source = pickSource(options.filePath !== undefined
      ? taskWithRows(day, taskId, options.filePath)?.rows ?? []
      : instances.filter(inst => inst.task.taskId === taskId));
    if (!source) {
      const exists = await this.taskMutationService.findTaskByTaskId(taskId);
      if (exists) {
        throw new TcoError('conflict', `Task ${taskId} is not on the list for ${dateKey}. Pass --date with the day it is listed on.`);
      }
      throw new TcoError('not_found', `Task not found: ${taskId}`);
    }

    const sourceEntry = source.isDuplicate === true
      ? dayState.duplicatedInstances.find(entry => entry.instanceId === source.instanceId)
      : undefined;
    const loggedPath = sourceEntry?.originalPath ?? source.task.filePath;
    const isTaken = day.tasks.some(note => note.filePath === loggedPath && !canBeOf({ taskId }, note));
    // Obsidian shows a duplicate under the note at its path, so never under another task's that has the place now.
    const originalPath = isTaken ? day.tasks.find(note => note.taskId === taskId)?.filePath : loggedPath;
    if (originalPath === undefined) throw new TcoError('not_found', `Task not found: ${taskId}`);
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
      originalPath,
      slotKey,
      originalSlotKey: source.slotKey,
      timestamp: createdMillis,
      createdMillis,
      originalTaskId: sourceEntry?.originalTaskId ?? source.task.taskId,
      ...(scheduledTime !== undefined ? { scheduledTime } : {}),
      ...(reminderTime !== undefined ? { reminderTime } : {}),
    };
    const task = withDuplicateOverrides(source.task, entry);
    const orders = duplicateOrders(instances, dayState, this.sectionConfig.getSlotKeys(), source, {
      task, instanceId, state: 'idle', slotKey, date: dateKey, createdMillis, isDuplicate: true,
    });

    await this.dayStateService.updateDay(dateKey, day => {
      day.duplicatedInstances.push(entry);
      applyOrders(day, orders, now);
    });

    return {
      taskId,
      title: displayTitle(source.task),
      instanceId,
      sourceInstanceId: source.instanceId,
      date: dateKey,
      slotKey,
      scheduledTime: task.scheduledTime ?? null,
    };
  }
}
