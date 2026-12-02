/** The plugin's isTaskFile: a `#task` anywhere in the file, `task` in tags, or a truthy estimatedMinutes. */
export function isPluginTaskFile(raw: string, frontmatter: Record<string, unknown>): boolean {
  if (raw.includes('#task')) return true;
  const tags = frontmatter.tags;
  if (Array.isArray(tags) ? tags.includes('task') : tags === 'task') return true;
  return Boolean(frontmatter.estimatedMinutes);
}
