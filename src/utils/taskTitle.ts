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
