import type { FileCreated, TaskData } from '../types/index.js';
import type { VaultFileSnapshot, VaultService } from './VaultService.js';
import { formatDate } from '../utils/date.js';
import { readGrayMatter } from '../utils/grayMatter.js';
import { setFrontmatterKeys } from '../utils/noteText.js';
import { isPluginTaskFile } from '../utils/taskFile.js';
import { isMissing, UnreadableError } from '../utils/unreadable.js';

type DayFields = Pick<TaskData, 'filePath' | 'frontmatter' | 'isRoutine' | 'createdMillis'>;

/**
 * A note the plugin lists on the day its file was made (shouldShowNonRoutineTask): a task to the plugin (isTaskFile)
 * that is not a routine and has no target_date, nor a createdMillis, which tco reads first.
 */
function isOnFileDay(task: DayFields, raw: string): boolean {
  const data = task.frontmatter;
  return !task.isRoutine && !data.target_date && !Number.isFinite(task.createdMillis) && isPluginTaskFile(raw, data);
}

/**
 * The birth time of a note isOnFileDay. A failed stat gives nothing, as the plugin then lists the note on no day; a
 * strict lookup keeps the error, unless the note was removed after its read (as one removed before it, it is on no day).
 */
export async function readFileCreated(
  vault: Pick<VaultService, 'birthtimeMs'>,
  task: DayFields,
  raw: string,
  strict: boolean,
): Promise<FileCreated | undefined> {
  if (!isOnFileDay(task, raw)) return undefined;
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
export function createdDay(task: Pick<TaskData, 'createdMillis' | 'fileCreated'>): string | undefined {
  if (typeof task.createdMillis === 'number' && Number.isFinite(task.createdMillis)) {
    return formatDate(new Date(task.createdMillis));
  }
  const made = task.fileCreated;
  if (!made) return undefined;
  if ('error' in made) throw made.error;
  // Obsidian's adapter.stat reports Math.round(birthtimeMs), which can carry the last half millisecond into the next day.
  return formatDate(new Date(Math.round(made.birthtimeMs)));
}

/** The target_date a rewrite put into a note that had none, to be told to the user (rewriteTaskNote). */
export interface TargetDateWarning {
  code: 'target-date-written';
  path: string;
  message: string;
  targetDate: string;
}

/**
 * Write a task's note, `next` over the version `read`. Where the rewrite would move the task to today's list (LEV-534),
 * the day it was on goes into target_date with the same write, and what to tell the user of it is returned.
 */
export async function rewriteTaskNote(
  vault: Pick<VaultService, 'birthtimeMs' | 'writeFileIfUnchanged'>, filePath: string, next: string, read: VaultFileSnapshot,
): Promise<TargetDateWarning | undefined> {
  const targetDate = next === read.content ? undefined : await dayLostByRewrite(vault, filePath, read.content, next);
  await vault.writeFileIfUnchanged(filePath, targetDate ? setFrontmatterKeys(next, [['target_date', targetDate]]) : next, read);
  if (!targetDate) return undefined;
  const message = `tco wrote target_date ${targetDate} into ${filePath}, so that the task stays on the list of ${targetDate}. ` +
    'The note had no target_date, which puts a task on the day its file was made, and on this OS this change makes the file new: ' +
    'the task would have moved to today\'s list.';
  return { code: 'target-date-written', path: filePath, message, targetDate };
}

/**
 * The day a task is on by its file's birth time before the rewrite, when it is by the new file's after it and that is
 * another day. macOS keeps the birth time (VaultService's carryBirthTime). None for a time tco cannot read (0: the disk
 * keeps none).
 */
async function dayLostByRewrite(
  vault: Pick<VaultService, 'birthtimeMs'>, filePath: string, before: string, next: string,
): Promise<string | undefined> {
  if (process.platform === 'darwin' || !isOnFileDay(dayFields(filePath, next), next)) return undefined;
  const made = await readFileCreated(vault, dayFields(filePath, before), before, false);
  if (!made || 'error' in made || made.birthtimeMs <= 0) return undefined;
  const day = createdDay({ fileCreated: made });
  // The disk's clock dates the new file, not the `now` a command was given.
  return day === formatDate(new Date()) ? undefined : day;
}

function dayFields(filePath: string, raw: string): DayFields {
  const frontmatter = readGrayMatter(raw).data as Record<string, unknown>;
  return { filePath, frontmatter, isRoutine: frontmatter.isRoutine === true, createdMillis: frontmatter.createdMillis as number | undefined };
}
