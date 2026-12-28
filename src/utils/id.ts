import { randomUUID } from 'node:crypto';
import { TcoError } from './tcoError.js';

/** Generate a unique task ID in the format tc-task-<uuid> */
export function generateTaskId(): string {
  return `tc-task-${randomUUID()}`;
}

/** Generate a unique instance ID for a task on a given date */
export function generateInstanceId(taskId: string, dateKey: string): string {
  return `${taskId}::${dateKey}`;
}

/**
 * Whether the form of an instanceId alone tells that it is the task's own row's, no duplicate's: tco's `<taskId>::<date>` or
 * Obsidian's `…_<date>_base`, whatever the date, for a run moved while it ran, or started from the board of another day, keeps its id.
 * From 3.1.9 the plugin adds a `2` to it as often as another run has the id (RunningTasksService.giveFreeIds): `_base2`, `_base22`.
 */
export function isOwnRowId(instanceId: string, taskId: string): boolean {
  return /_\d{4}-\d{2}-\d{2}_base2*$/u.test(instanceId) ||
    (/\d{4}-\d{2}-\d{2}$/u.test(instanceId) && instanceId === generateInstanceId(taskId, instanceId.slice(-10)));
}

/**
 * A duplicate's instance ID, `<taskId>_<date>_dup-<time>-<random>`: the plugin's
 * `<path>_<date>_…` shape (TaskChuteView.generateInstanceId) with the taskId for
 * the path. It must hold no `::`, since a duplicate's order key is
 * `<instanceId>::<slot>` and the plugin reads the slot after the first `::`
 * (migrateDayStateSlotKeys drops an order whose slot it does not know).
 */
export function generateDuplicateInstanceId(taskId: string, dateKey: string, now: Date): string {
  return `${taskId}_${dateKey}_dup-${now.getTime().toString(36)}-${randomUUID().slice(0, 8)}`;
}

/** `--instance <instanceId>`: the ID with surrounding spaces taken off; an empty one is refused. */
export function parseInstanceIdOption(value: string): string {
  const id = value.trim();
  if (!id) throw new TcoError('invalid_argument', 'An instanceId cannot be empty.');
  return id;
}
