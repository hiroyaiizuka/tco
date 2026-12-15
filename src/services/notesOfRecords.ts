import type { TaskData, TaskLogEntry } from '../types/index.js';

/** What a run in the log or a row of the day says of its task. */
export type TaskRecord = Pick<TaskLogEntry, 'taskPath' | 'taskId'>;

/**
 * The one note each record is of, in the records' order; undefined when no note is. It is the note at the record's
 * path, unless only other notes have the record's taskId (renamed since, and its old path taken): then the first of them.
 */
export function notesOfRecords(records: readonly TaskRecord[], notes: readonly TaskData[]): Array<TaskData | undefined> {
  const firstBy = (keyOf: (note: TaskData) => string | undefined): Map<string | undefined, TaskData> =>
    new Map([...notes].reverse().map(note => [keyOf(note), note]));
  const byPath = firstBy(note => note.filePath);
  const byTaskId = firstBy(note => note.taskId);

  return records.map(record => {
    const atPath = byPath.get(record.taskPath);
    if (!record.taskId || atPath?.taskId === record.taskId) return atPath;
    return byTaskId.get(record.taskId) ?? atPath;
  });
}
