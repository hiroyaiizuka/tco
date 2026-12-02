/**
 * The name TaskChute shows for a task: the frontmatter `title`, trimmed, when it
 * is a non-empty string, else the file name (the plugin's resolveTaskDisplayTitle,
 * src/utils/taskDisplayTitle.ts). `name` stays the file name everywhere else.
 */
export function displayTitle(task: { frontmatter: Record<string, unknown>; name: string }): string {
  const title = task.frontmatter.title;
  if (typeof title === 'string' && title.trim() !== '') return title.trim();
  return task.name;
}
