import { randomUUID } from 'node:crypto';

/** Generate a unique task ID in the format tc-task-<uuid> */
export function generateTaskId(): string {
  return `tc-task-${randomUUID()}`;
}

/** Generate a unique instance ID for a task on a given date */
export function generateInstanceId(taskId: string, dateKey: string): string {
  return `${taskId}::${dateKey}`;
}

/**
 * A duplicate's instance ID: the base `taskId::date`, then `::dup-` and a part
 * unique to this duplicate, so it never equals the base row's ID and reads as a duplicate.
 */
export function generateDuplicateInstanceId(taskId: string, dateKey: string, now: Date): string {
  return `${generateInstanceId(taskId, dateKey)}::dup-${now.getTime().toString(36)}-${randomUUID().slice(0, 8)}`;
}
