import type { FileCreated, TaskData } from '../types/index.js';
import type { VaultService } from './VaultService.js';
import { formatDate } from '../utils/date.js';
import { isPluginTaskFile } from '../utils/taskFile.js';
import { isMissing, UnreadableError } from '../utils/unreadable.js';

/**
 * The birth time of a note the plugin lists on the day its file was made (shouldShowNonRoutineTask): a task to the
 * plugin (isTaskFile) that is not a routine and has no target_date, nor a createdMillis, which tco reads first. A
 * failed stat gives nothing, as the plugin then lists the note on no day; a strict lookup keeps the error, unless the
 * note was removed after its read (as one removed before it, it is on no day).
 */
export async function readFileCreated(
  vault: Pick<VaultService, 'birthtimeMs'>,
  task: TaskData,
  raw: string,
  strict: boolean,
): Promise<FileCreated | undefined> {
  const data = task.frontmatter;
  if (task.isRoutine || data.target_date || Number.isFinite(task.createdMillis) || !isPluginTaskFile(raw, data)) return undefined;
  try {
    return { birthtimeMs: await vault.birthtimeMs(task.filePath) };
  } catch (err) {
    if (!strict || isMissing(err)) return undefined;
    const what = `tco could not read when ${task.filePath} was made (${(err as Error).message}); with no target_date, ` +
      'that is the day the plugin lists it on';
    return { error: new UnreadableError(what, 'Check that the note is there and readable, and run the command again.') };
  }
}

/** The note's createdMillis, else its file's birth time as the plugin reads it; throws the error a strict read kept. */
export function createdDay(task: TaskData): string | undefined {
  if (typeof task.createdMillis === 'number' && Number.isFinite(task.createdMillis)) {
    return formatDate(new Date(task.createdMillis));
  }
  const made = task.fileCreated;
  if (!made) return undefined;
  if ('error' in made) throw made.error;
  // Obsidian's adapter.stat reports Math.round(birthtimeMs), which can carry the last half millisecond into the next day.
  return formatDate(new Date(Math.round(made.birthtimeMs)));
}
