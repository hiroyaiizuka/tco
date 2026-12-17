import type { TaskData } from '../types/index.js';
import { createdDay } from './taskCreatedDay.js';
import { isValidTaskId } from '../utils/security.js';

/** One entry of the `candidates` an `ambiguous` error carries. `date` is the day of a running timer, never a planned one. */
export interface TaskCandidate {
  taskId: string;
  title: string;
  filePath?: string;
  instanceId?: string;
  date?: string;
}

/** A task an error names, by the title it was found under. */
export interface NamedTask {
  task: TaskData;
  title: string;
  /** No note of it is in the task folder: `task` is what the log or the day's state says. */
  gone?: boolean;
}

export const hasUsableTaskId = (task: TaskData): task is TaskData & { taskId: string } => !!task.taskId && isValidTaskId(task.taskId);

/** What tells a task from another of the same name: the day it is planned for, or why it has none. */
function plannedDay({ task, gone }: NamedTask): string {
  if (gone) return 'tco finds no note of it';
  if (task.isRoutine) return 'a routine';
  if (task.targetDate) return `planned for ${task.targetDate}`;
  const made = createdDay(task);
  return made ? `no planned day, made on ${made}` : 'no planned day';
}

export function describeTasks(tasks: readonly NamedTask[]): string {
  const described = tasks.map(named => {
    const { task, title } = named;
    const taskId = hasUsableTaskId(task) ? task.taskId : task.taskId ? 'a taskId tco cannot use' : 'no taskId';
    return `"${title}" (${taskId}, ${task.filePath}, ${plannedDay(named)})`;
  }).join(', ');
  return tasks.every(({ task }) => hasUsableTaskId(task))
    ? described
    : `${described}. A task without a taskId tco can use is not in "candidates", so do not take the one left there without a look at each path above`;
}

/** The tasks a command can be given again, by their taskId, as the error's `candidates`. */
export function candidateDetails(tasks: readonly NamedTask[]): { candidates: TaskCandidate[] } {
  return {
    candidates: tasks.flatMap(({ task, title }) => (hasUsableTaskId(task) ? [{ taskId: task.taskId, title, filePath: task.filePath }] : [])),
  };
}
