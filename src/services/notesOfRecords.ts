import type { TaskData, TaskLogEntry } from '../types/index.js';
import { text } from '../utils/logKeys.js';

/** What a run in the log or a row of the day says of its task. */
export type TaskRecord = Pick<TaskLogEntry, 'taskPath' | 'taskId'>;

/** Whether the record may be of the note: not when each has a taskId and they differ, nor when a taskId record meets a non-task file. */
export function canBeOf(record: { readonly taskId?: unknown }, note: Pick<TaskData, 'taskId' | 'notATask'>): boolean {
  const recorded = text(record.taskId);
  return !recorded || (!note.notATask && (!note.taskId || recorded === note.taskId));
}

/** Whether another task's note is now at a path this task was saved with: the plugin goes by that path. */
export function isAnothersPlace(path: string, taskId: string | undefined, notes: readonly TaskData[]): boolean {
  return notes.some(note => note.filePath === path && !canBeOf({ taskId }, note));
}

/**
 * The one note each record is of, in the records' order; undefined when no note is. It is the note at the record's
 * path, unless other notes have the record's taskId and this one does not (renamed since, and its old path taken): then
 * the first of them. A note with another taskId is never the record's.
 */
export function notesOfRecords(records: readonly TaskRecord[], notes: readonly TaskData[]): Array<TaskData | undefined> {
  const firstBy = (keyOf: (note: TaskData) => string | undefined): Map<string | undefined, TaskData> =>
    new Map([...notes].reverse().map(note => [keyOf(note), note]));
  const byPath = firstBy(note => note.filePath);
  const byTaskId = firstBy(note => note.taskId);

  return records.map(record => {
    const taskId = text(record.taskId);
    const atPath = byPath.get(text(record.taskPath));
    if (!taskId || atPath?.taskId === taskId) return atPath;
    return byTaskId.get(taskId) ?? (atPath && canBeOf(record, atPath) ? atPath : undefined);
  });
}
