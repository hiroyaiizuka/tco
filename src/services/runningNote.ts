import type { FoundTask, TaskMutationService } from './TaskMutationService.js';
import type { VaultService } from './VaultService.js';
import { classifyError, TcoError } from '../utils/tcoError.js';
import { isMissing } from '../utils/unreadable.js';

/** The note a running timer points at, and why tco could not read it, if it could not. */
export interface TimerNote {
  taskPath: string;
  error?: unknown;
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
 * and it ends the error.
 */
export async function noteOfTimers(
  { vault, taskMutationService }: TimerNoteServices, taskId: string, timers: readonly TimerNote[], pluginInstead?: string,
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
  const isFirst = ({ taskPath, error }: TimerNote): boolean | undefined => {
    if (error !== undefined) return undefined;
    try {
      return vault.isSameFile(taskPath, first.filePath);
    } catch {
      return undefined;
    }
  };
  const pluginChooses = pluginInstead !== undefined && notes.length > 1;
  const refused = timers.find(timer => !(isFirst(timer) ?? notes.length === 1)) ?? (pluginChooses ? timers[0] : undefined);
  if (refused) {
    const shared = notes.length > 1 ? `${notes.length} notes have the same taskId, ${taskId}: ${notes.map(note => note.filePath).join(', ')}. ` : '';
    const taken = pluginChooses
      ? 'Obsidian may find another by the taskId, so tco did nothing'
      : `tco would take ${first.filePath} by its taskId, so it did nothing`;
    throw new TcoError('conflict', `${shared}The running timer points at ${refused.taskPath}, but ${taken}. ${doNot}`);
  }
  return first;
}
