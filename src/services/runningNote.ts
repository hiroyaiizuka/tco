import type { FoundTask, TaskMutationService } from './TaskMutationService.js';
import type { VaultService } from './VaultService.js';
import { classifyError, TcoError } from '../utils/tcoError.js';
import { isMissing } from '../utils/unreadable.js';

/** The note a running timer points at, why tco could not read it, if it could not, and whether another task's note is there now. */
export interface TimerNote {
  taskPath: string;
  error?: unknown;
  isAnothers?: boolean;
}

export interface TimerNoteServices {
  vault: Pick<VaultService, 'isSameFile'>;
  taskMutationService: Pick<TaskMutationService, 'findTasksByTaskId'>;
}

/**
 * The note a command given `running` goes by: the first with the timers' taskId, as by the taskId itself; undefined
 * without one. Refused when a timer points at another file, however many notes have the taskId: one whose taskId line
 * is gone is not among them, nor is one tco cannot read. A timer whose note is gone, or that the disk cannot compare,
 * tells nothing: the only note is taken for its note, and of several none is. `pluginInstead` is for a command that
 * hands the taskId to the plugin, which takes the first note in an order of its own: several notes are always refused,
 * and it ends the error. `taken` is the note of a command that goes by another than the first.
 */
export async function noteOfTimers(
  { vault, taskMutationService }: TimerNoteServices, taskId: string, timers: readonly TimerNote[], pluginInstead?: string, taken?: string,
): Promise<FoundTask | undefined> {
  const doNot = `Do not run the command again with the taskId or title:, which may take another note.${pluginInstead ? ` ${pluginInstead}` : ''}`;
  const unread = timers.find(({ error }) => error !== undefined && !isMissing(error));
  if (unread) {
    throw new TcoError('io_error', `The running timer points at ${unread.taskPath}, which tco could not read, so it did nothing: ` +
      `another note may have the same taskId. ${doNot} ${classifyError(unread.error).message}`);
  }

  const notes = await taskMutationService.findTasksByTaskId(taskId);
  if (notes.length === 0) return undefined;
  const [first] = notes;
  const takenPath = taken ?? first.filePath;
  const isTaken = ({ taskPath, error, isAnothers }: TimerNote): boolean | undefined => {
    if (error !== undefined || isAnothers) return undefined;
    try {
      return vault.isSameFile(taskPath, takenPath);
    } catch {
      return undefined;
    }
  };
  const pluginChooses = pluginInstead !== undefined && notes.length > 1;
  const refused = timers.find(timer => !(isTaken(timer) ?? (notes.length === 1 && takenPath === first.filePath))) ?? (pluginChooses ? timers[0] : undefined);
  if (refused) {
    const shared = notes.length > 1 ? `${notes.length} notes have the same taskId, ${taskId}: ${notes.map(note => note.filePath).join(', ')}. ` : '';
    const instead = pluginChooses
      ? 'Obsidian may find another by the taskId, so tco did nothing'
      : `tco would take ${takenPath} by its taskId, so it did nothing`;
    throw new TcoError('conflict', `${shared}The running timer points at ${refused.taskPath}, but ${instead}. ${doNot}`);
  }
  return first;
}
