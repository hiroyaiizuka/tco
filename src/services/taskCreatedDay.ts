import type { FileCreated, TaskData } from '../types/index.js';
import type { VaultFileSnapshot, VaultService } from './VaultService.js';
import { formatDate } from '../utils/date.js';
import { readGrayMatter } from '../utils/grayMatter.js';
import { loadFrontmatter, setFrontmatterKeys, splitNote } from '../utils/noteText.js';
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
  vault: Pick<VaultService, 'birthtimeMs' | 'planned' | 'writeFileIfUnchanged'>, filePath: string, next: string, read: VaultFileSnapshot,
): Promise<TargetDateWarning | undefined> {
  const dated = await withDayKept(vault, filePath, read.content, next);
  await vault.writeFileIfUnchanged(filePath, dated?.text ?? next, read);
  if (!dated) return undefined;
  const { targetDate } = dated;
  const message = `tco ${vault.planned ? 'would write' : 'wrote'} target_date ${targetDate} into ${filePath}, ` +
    `so that the task's day stays ${targetDate}. A task without target_date is on the day its file was made, and on this OS ` +
    'this change makes the file new: without target_date, the task\'s day would become today.';
  return { code: 'target-date-written', path: filePath, message, targetDate };
}

/**
 * `next` with the day the task is on by its file's birth time, when it is by the new file's after the rewrite and that is
 * another day. macOS keeps the birth time (VaultService's carryBirthTime). None for a time tco cannot read (0: the disk
 * keeps none), and none unless the lists' reading (gray-matter, which a line `---other: 1` ends) and the one tco writes
 * by both find no day in `next`, and the lists' then finds this one.
 */
async function withDayKept(
  vault: Pick<VaultService, 'birthtimeMs'>, filePath: string, before: string, next: string,
): Promise<{ text: string; targetDate: string } | undefined> {
  if (process.platform === 'darwin' || next === before) return undefined;
  try {
    const readings = [readGrayMatter(next).data, loadFrontmatter(splitNote(next).lines)];
    if (!readings.every(data => isOnFileDay(dayFields(filePath, data), next))) return undefined;
    const made = await readFileCreated(vault, dayFields(filePath, readGrayMatter(before).data), before, false);
    if (!made || 'error' in made || made.birthtimeMs <= 0) return undefined;
    const targetDate = createdDay({ fileCreated: made });
    // The disk's clock dates the new file, not the `now` a command was given.
    if (!targetDate || targetDate === formatDate(new Date())) return undefined;
    const text = setFrontmatterKeys(next, [['target_date', targetDate]]);
    return dayFields(filePath, readGrayMatter(text).data).frontmatter.target_date === targetDate ? { text, targetDate } : undefined;
  } catch {
    // A frontmatter that takes no line (a flow map, keys all indented, `...` at its end), or that gray-matter cannot read.
    return undefined;
  }
}

function dayFields(filePath: string, data: unknown): DayFields {
  const frontmatter = data as Record<string, unknown>;
  return { filePath, frontmatter, isRoutine: frontmatter.isRoutine === true, createdMillis: frontmatter.createdMillis as number | undefined };
}
