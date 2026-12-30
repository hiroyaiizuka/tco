import type { TaskData } from '../types/index.js';
import { configuredProjectLabel } from './ProjectNoteSyncService.js';
import type { TaskLoaderService } from './TaskLoaderService.js';
import { text } from '../utils/logKeys.js';
import { frontMatterYaml } from '../utils/obsidianFrontmatter.js';
import { isValidTaskId } from '../utils/security.js';
import { UNPARSED } from '../utils/unreadable.js';

/** A note without an id at the old path could be the timed note with its id removed, or another note. */
export function missingRecordedId(record: { taskId?: unknown }, data: Record<string, unknown>): boolean {
  return data !== UNPARSED && !!text(record.taskId) && !text(data.taskId);
}

export async function movedCommentNote(
  loader: TaskLoaderService, taskId: string, withoutId?: Record<string, unknown>,
): Promise<TaskData | 'uncertain' | null> {
  if (!isValidTaskId(taskId)) return null;
  const notes = await loader.readTaskNotes({ strict: true }).catch(() => null);
  if (!notes) return 'uncertain';
  const matches: TaskData[] = [];
  for (const note of notes) {
    if (note.kind === 'unreadable') return 'uncertain';
    if (note.kind === 'unparsed') {
      const again = await loader.readTask(note.filePath).catch(() => null);
      if (!again || again.task) return 'uncertain';
      const yaml = frontMatterYaml(again.read.content) ?? again.read.content;
      // Only rule a note out. YAML escapes can spell the id without its literal text.
      if (yaml.includes(taskId) || yaml.includes('\\')) return 'uncertain';
      continue;
    }
    if (note.task.taskId === taskId) matches.push(note.task);
  }
  if (!withoutId && matches.length === 1) return matches[0];
  return configuredProjectLabel(withoutId) || matches.some(task => configuredProjectLabel(task.frontmatter)) ? 'uncertain' : null;
}
