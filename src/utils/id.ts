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
