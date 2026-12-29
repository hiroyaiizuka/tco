import type { TaskData } from '../types/index.js';
import type { TaskLoaderService } from './TaskLoaderService.js';
import { isValidTaskId } from '../utils/security.js';

/** A single readable match is not unique if another note could not be checked. */
export async function movedCommentNote(loader: TaskLoaderService, taskId: string): Promise<TaskData | 'uncertain' | null> {
  if (!isValidTaskId(taskId)) return null;
  const notes = await loader.readTaskNotes({ strict: true }).catch(() => null);
  if (!notes) return 'uncertain';
  let match: TaskData | null = null;
  for (const note of notes) {
    if (note.kind !== 'task') return 'uncertain';
    if (note.task.taskId !== taskId) continue;
    if (match) return 'uncertain';
    match = note.task;
  }
  return match;
}
