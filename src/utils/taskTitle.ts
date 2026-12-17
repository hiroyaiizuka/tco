import type { TaskLogEntry } from '../types/index.js';
import { text } from './logKeys.js';

/** A task note's name: its file name without .md (TaskData.name). */
export function taskNoteName(filePath: string): string {
  return filePath.slice(filePath.lastIndexOf('/') + 1).replace(/\.md$/, '');
}

/**
 * The name TaskChute shows for a task: the frontmatter `title`, trimmed, when it
 * is a non-empty string, else the file name (the plugin's resolveTaskDisplayTitle,
 * src/utils/taskDisplayTitle.ts). `name` stays the file name everywhere else.
 */
export function displayTitle(task: { frontmatter: Record<string, unknown>; name: string }): string {
  return text(task.frontmatter.title) ?? task.name;
}

export function titleFromPath(path: string | undefined): string | undefined {
  const filename = path?.split('/').pop();
  if (!filename) return undefined;
  return filename.endsWith('.md') ? filename.slice(0, -3) : filename;
}

/** The task's title as an execution recorded it: taskTitle, legacy taskName, or the note's file name. */
export function executionTitle(entry: TaskLogEntry): string | undefined {
  return text(entry.taskTitle) ?? text(entry.taskName) ?? titleFromPath(text(entry.taskPath));
}
