/**
 * The name the plugin gives an AI run for a project whose instructions it
 * passes on (ProjectInstructionsProvider.displayName): the note name without
 * the title prefix, `title` not read.
 */
export function instructionsProjectName(basename: string, prefix: string): string {
  if (prefix && basename.startsWith(prefix)) {
    const rest = basename.slice(prefix.length).trimStart();
    if (rest) return rest;
  }
  return basename;
}

/**
 * The name people see for a project: its `title`, else its note name, without
 * the configured title prefix ("Project - "). Matches the plugin's projectName
 * (src/features/project/projectName.ts).
 */
export function projectName(basename: string, frontmatter: Record<string, unknown> | null | undefined, prefix: string): string {
  const raw = frontmatter?.title;
  const title = typeof raw === 'string' && raw.trim() ? raw.trim() : basename;
  return prefix && title.startsWith(prefix) ? title.slice(prefix.length).trimStart() : title;
}
