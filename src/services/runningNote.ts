import type { TaskLoaderService } from './TaskLoaderService.js';
import type { FoundTask, TaskMutationService } from './TaskMutationService.js';
import type { VaultService } from './VaultService.js';
import { extractObsidianTaskId } from './taskParentLinks.js';
import { classifyError, TcoError } from '../utils/tcoError.js';
import { isMissing } from '../utils/unreadable.js';

/** The note a running timer points at, and why tco could not read it, if it could not. */
export interface TimerNote {
  taskPath: string;
  error?: unknown;
  isAnothers?: boolean; // another task's note is there now
}

export interface TimerNoteServices {
  vault: Pick<VaultService, 'isSameFile'>;
  taskMutationService: Pick<TaskMutationService, 'findTasksByTaskId'>;
}

/** Whether the timer's note is the one at `path`; undefined when it is gone, or the disk cannot compare them. */
export function isTimedNote(vault: TimerNoteServices['vault'], { taskPath, error, isAnothers }: TimerNote, path: string): boolean | undefined {
  if (error !== undefined || isAnothers) return undefined;
  try {
    return vault.isSameFile(taskPath, path);
  } catch {
    return undefined;
  }
}

/**
 * The note a command given `running` goes by: the first with the timers' taskId, as by the taskId itself; undefined
 * without one. Refused when a timer points at another file, however many notes have the taskId: one whose taskId line
 * is gone is not among them, nor is one tco cannot read. A timer whose note is gone, or that the disk cannot compare,
 * tells nothing: the only note is taken for its note, and of several none is. The plugin takes the first note in its
 * own order, including notes with a legacy taskchuteId, so several matches always rule out sending it the taskId.
 * `taken` is the note of a command that goes by another than the first.
 */
export async function noteOfTimers(
  { vault, taskMutationService }: TimerNoteServices, taskId: string, timers: readonly TimerNote[],
  plugin?: { loader: TaskLoaderService; instead: string }, taken?: string,
): Promise<FoundTask | undefined> {
  const doNot = `Do not run the command again with the taskId or title:, which may take another note.${plugin ? ` ${plugin.instead}` : ''}`;
  const unread = timers.find(({ error }) => error !== undefined && !isMissing(error));
  if (unread) {
    throw new TcoError('io_error', `The running timer points at ${unread.taskPath}, which tco could not read, so it did nothing: ` +
      `another note may have the same taskId. ${doNot} ${classifyError(unread.error).message}`);
  }

  const notes = plugin
    ? (await plugin.loader.loadTaskNotes(true)).flatMap(({ filePath, frontmatter, read }) =>
        read && extractObsidianTaskId(frontmatter) === taskId ? [{ taskId, filePath, frontmatter, read }] : [])
    : await taskMutationService.findTasksByTaskId(taskId);
  if (notes.length === 0 && !timers.some(({ isAnothers }) => isAnothers)) return undefined;
  const [first] = notes;
  const takenPath = taken ?? first.filePath;
  const pluginChooses = plugin !== undefined && notes.length > 1;
  const refused = timers.find(timer => !(isTimedNote(vault, timer, takenPath) ?? (notes.length === 1 && takenPath === first.filePath))) ?? (pluginChooses ? timers[0] : undefined);
  if (refused) {
    const shared = notes.length > 1 ? `${notes.length} notes have the same taskId, ${taskId}: ${notes.map(note => note.filePath).join(', ')}. ` : '';
    const instead = pluginChooses
      ? 'Obsidian may find another by the taskId, so tco did nothing'
      : refused.isAnothers ? 'another task\'s note is there now, so tco did nothing' : `tco would take ${takenPath} by its taskId, so it did nothing`;
    throw new TcoError('conflict', `${shared}The running timer points at ${refused.taskPath}, but ${instead}. ${doNot}`);
  }
  return first;
}
