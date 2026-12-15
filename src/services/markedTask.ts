import { basename } from 'node:path';
import type { TaskData } from '../types/index.js';
import type { TaskLoaderService, TaskNote } from './TaskLoaderService.js';
import type { VaultService } from './VaultService.js';
import { sameMarker, tasksWithMarkerOnDay, type ExternalMarker } from './externalMarker.js';
import { FolderChangedError, ForeignLockError, LockBusyError, type LockTiming } from '../utils/fileLock.js';
import { TcoError } from '../utils/tcoError.js';
import { UnreadableError } from '../utils/unreadable.js';

/** The note a marked add finds on its day instead of writing one, and any more notes with the marker on that day. */
export interface MarkedTaskFound {
  task: TaskData;
  date: string;
  /** Further notes with the marker on the day (a sync that merged two devices' adds, a copied file), after `task` by path. */
  duplicates: TaskData[];
}

export interface DuplicateMarkerWarning {
  code: 'duplicate-external-marker';
  path: string;
  message: string;
}

const markerOptions = (marker: ExternalMarker): string => `--source ${marker.source} --source-id ${marker.id}`;

/** The day test of `tco list` (TaskLoaderService.isDueOn) for a note holding the marker; one it cannot evaluate stops the add. */
function isOnDay(loader: TaskLoaderService, task: TaskData, marker: ExternalMarker, dateKey: string, now: Date): boolean {
  try {
    return loader.isDueOn(task, dateKey, now);
  } catch (err) {
    if (err instanceof UnreadableError) throw new TcoError('io_error', `${err.what}, ${cannotTell(marker, dateKey)} ${err.fix}`);
    throw new TcoError('io_error', `tco cannot tell which day ${task.filePath} is on (${(err as Error).message}), and it holds ` +
      `${markerOptions(marker)}, so tco cannot tell whether that is already on ${dateKey}; nothing was written. Fix the ` +
      'note\'s frontmatter and run the command again.');
  }
}

const cannotTell = (marker: ExternalMarker, dateKey: string): string =>
  `so tco cannot tell whether ${markerOptions(marker)} is already on ${dateKey}; nothing was written.`;

/**
 * A key both readers read as the same string. YAML 1.1 (gray-matter) and 1.2 (Obsidian) turn other keys, such as a
 * date `2026-12-13` or a number `010`, into other strings from the same text; the keys that decide a day are plain names.
 */
const PLAIN_KEY = /^[A-Za-z_][A-Za-z0-9_-]*$/u;

/** Two readings of one frontmatter name the same top-level keys among the plain names. */
const sameKeys = (a: readonly string[], b: readonly string[]): boolean => {
  const plainA = new Set(a.filter(key => PLAIN_KEY.test(key)));
  const plainB = new Set(b.filter(key => PLAIN_KEY.test(key)));
  return plainA.size === plainB.size && [...plainA].every(key => plainB.has(key));
};

/**
 * Whether tco's task reader (gray-matter, which `TaskData` and the day come from) and Obsidian's (YAML 1.2, which
 * the marker comes from) read another set of top-level keys from a note holding this very marker: then the day
 * tco works out may not be the note's (a line `---other: 1` ends the block for gray-matter, and the target_date
 * after it is lost).
 */
const readApart = (note: TaskNote, marker: ExternalMarker): boolean =>
  note.kind !== 'unreadable' && note.marker.kind === 'marker' && sameMarker(note.marker.marker, marker) &&
  (note.kind === 'unparsed' || !sameKeys(note.keys, note.marker.keys));

/**
 * The notes that keep the lookup from telling whether the marker is there: one tco could not read, and one whose
 * marker it cannot read (Obsidian cannot read its frontmatter, which holds `external_` or an escape that can spell a key) or that
 * holds this very marker while tco's task reader reads its frontmatter apart from Obsidian (not at all, or other keys).
 */
function refuseUnsureNotes(notes: readonly TaskNote[], marker: ExternalMarker, dateKey: string): void {
  const nothing = cannotTell(marker, dateKey);
  const unreadable = notes.filter(note => note.kind === 'unreadable');
  if (unreadable.length > 0) {
    const reasons = unreadable.map(note => `${note.filePath} (${(note.error as Error).message})`).join(', ');
    throw new TcoError('io_error', `tco could not read ${reasons}, ${nothing} Make the note readable as UTF-8, or move it out of ` +
      'the task folder, and run the command again.');
  }
  const unsure = notes.filter(note => (note.kind !== 'unreadable' && note.marker.kind === 'undecidable') || readApart(note, marker));
  if (unsure.length > 0) {
    const paths = unsure.map(note => note.filePath).join(', ');
    throw new TcoError('io_error', `tco cannot read the frontmatter of ${paths} the way Obsidian does, and it may hold ` +
      `external_source and external_id, ${nothing} Fix the frontmatter (for example in Obsidian) and run the command again.`);
  }
}

/**
 * The first note by vault path holding `marker` on `dateKey`, the day as `tco list` decides it (also when the
 * day's list no longer shows it after `tco delete`). One task per marker per day: a note with the marker on
 * another day is not it, and is only read. Null when there is none. Throws, rather than answer null, when any read
 * it takes the answer from failed (the plugin's settings, the task folder's choice and listing, a note, its
 * frontmatter or its day), as that answer may be wrong.
 */
export async function findMarkedTask(
  loader: TaskLoaderService,
  marker: ExternalMarker,
  dateKey: string,
  now: Date,
): Promise<MarkedTaskFound | null> {
  let notes: TaskNote[];
  try {
    notes = await loader.readTaskNotes({ strict: true });
  } catch (err) {
    if (!(err instanceof UnreadableError)) throw err;
    throw new TcoError('io_error', `${err.what}, ${cannotTell(marker, dateKey)} ${err.fix}`);
  }
  refuseUnsureNotes(notes, marker, dateKey);
  const tasks = notes.flatMap(note => (note.kind === 'task' ? [note.task] : []));
  const [task, ...duplicates] = tasksWithMarkerOnDay(tasks, marker, candidate => isOnDay(loader, candidate, marker, dateKey, now));
  return task ? { task, date: dateKey, duplicates } : null;
}

/** A warning per further note with the marker; tco writes nothing and leaves them for a person to sort out. */
export function duplicateMarkerWarnings(found: MarkedTaskFound): DuplicateMarkerWarning[] {
  const marker = found.task.externalMarker;
  return found.duplicates.map(duplicate => ({
    code: 'duplicate-external-marker',
    path: duplicate.filePath,
    message: `${duplicate.filePath} also has external_source "${marker?.source}" and external_id "${marker?.id}"; ` +
      `tco answered with ${found.task.filePath}, the first by path, and changed none of them.`,
  }));
}

/**
 * The lock every marked add of a task folder takes for its look again, naming and write (a moment each): hidden by
 * its leading dot (Obsidian, the plugin and tco's own listings skip it), one name for every marker, so marked adds
 * into one folder go one at a time.
 */
export const ADD_LOCK_NAME = '.tco-add.lock';

/** The vault path of a file the lock looked at in the task folder (the lock or a breaker), as the messages show it. */
const inTaskFolder = (taskFolderPath: string, absPath: string): string => `${taskFolderPath}/${basename(absPath)}`;

/**
 * Why the add gave up waiting, as far as tco can tell: it says what it saw at the last look, and that it cannot
 * tell more (which program, whether a tco is still writing) where it cannot.
 */
function busyMessage(taskFolderPath: string, err: LockBusyError, marker: ExternalMarker): string {
  const lockPath = inTaskFolder(taskFolderPath, err.lockPath);
  const waited = `Waited ${Math.round(err.waitedMs / 1000)} seconds for ${lockPath}`;
  const after = `nothing was written for ${markerOptions(marker)}. Run the command again`;
  const holder = err.holder;
  if (holder.kind === 'changing') {
    return `${waited}, which was there at one look and gone or replaced at the next (tco cannot tell by which program); ${after}.`;
  }
  if (holder.kind === 'unopenable') {
    return `${waited}, which Windows would not let tco open (tco cannot tell which program has it open or is removing it); ${after}.`;
  }
  if (holder.kind === 'no-token') {
    return `${waited}, which held no whole token at the last look (tco cannot tell whether a tco is still writing it or ` +
      `was killed right after making it); ${after}. If no tco is running, remove the file by hand.`;
  }
  if (!holder.runs) {
    return `${waited}: the pid in it (${holder.pid}) no longer runs, but ${inTaskFolder(taskFolderPath, holder.breaker)} ` +
      'was there, which keeps it from being removed (tco cannot tell whether another tco is removing the lock or one ' +
      `was killed while it removed it); ${after}. If no tco is running, remove both files by hand.`;
  }
  if (holder.pid === process.pid) {
    return `${waited}, which holds a token with this tco's own pid (${holder.pid}): an earlier process that had the same ` +
      `pid left it, and tco does not take a lock from a pid that runs; ${after}. If no other tco is running, remove the ` +
      'file by hand.';
  }
  return `${waited}, which holds the token of process ${holder.pid}, and a process with that pid runs on this machine ` +
    '(tco cannot tell whether it is a tco adding a task to this folder or another process that got the pid of a tco ' +
    `that was killed); ${after}. If no tco is running, remove the file by hand.`;
}

/** Something at the lock path, or at a dead lock's breaker path, that tco does not make there: tco leaves it as it is. */
function foreignMessage(taskFolderPath: string, err: ForeignLockError, marker: ExternalMarker): string {
  const left = err.opened ? 'tco did not change or remove it' : 'tco did not open, change or remove it';
  return `${inTaskFolder(taskFolderPath, err.path)} is ${err.what}, which tco does not make there; ${left}, and nothing ` +
    `was written for ${markerOptions(marker)}. Check what it is and, if it is not needed, move it out of the task ` +
    'folder; then run the command again.';
}

/** What a write under the lock returns: at least the vault path of the note it wrote. */
interface Written { readonly filePath: string }

/** What a marked add came to: the task already on the day, or what `write` returned. */
export type MarkedOutcome<W> = { readonly found: MarkedTaskFound } | { readonly written: W };

/**
 * The task folder changed, or could not be looked at (pinFolder cannot tell which), while the add waited for its lock
 * (no outcome yet) or held it: then the lock is released only after the look again and the write, so what the add
 * came to is known and said.
 */
function folderChangedMessage(taskFolderPath: string, marker: ExternalMarker, outcome?: MarkedOutcome<Written>): string {
  const changed = `The task folder ${taskFolderPath} was moved, removed or replaced by a link, or could not be looked at, while this add`;
  if (!outcome) {
    return `${changed} waited for its lock, so tco made and removed no file there after that; nothing was written for ` +
      `${markerOptions(marker)}. Check the task folder, then run the command again.`;
  }
  const came = 'found' in outcome
    ? `found ${markerOptions(marker)} already on ${outcome.found.date} in ${outcome.found.task.filePath} and wrote nothing for it`
    : `wrote its task ${outcome.written.filePath} for ${markerOptions(marker)}`;
  return `${changed} held its lock, after the add ${came}, so tco did not remove ${taskFolderPath}/${ADD_LOCK_NAME}. ` +
    'Check the task folder, then run the command again (it answers with the task when it is there).';
}

/**
 * Look the marker up again and, when it is not on the day, `write`, while no other marked add into
 * `taskFolderPath` does so on this machine. Past the wait, look once more (the adds ahead may have added the
 * item); only then a conflict, writing nothing.
 */
export async function lookAgainAndWrite<W extends Written>(
  services: { vault: Pick<VaultService, 'withLockIn'>; taskLoaderService: TaskLoaderService },
  taskFolderPath: string,
  lookup: { marker: ExternalMarker; dateKey: string; now: Date },
  write: () => Promise<W>,
  timing?: LockTiming,
): Promise<MarkedOutcome<W>> {
  const { marker, dateKey, now } = lookup;
  const look = () => findMarkedTask(services.taskLoaderService, marker, dateKey, now);
  const underLock: { outcome?: MarkedOutcome<W> } = {};
  try {
    return await services.vault.withLockIn(taskFolderPath, ADD_LOCK_NAME, async (): Promise<MarkedOutcome<W>> => {
      const found = await look();
      underLock.outcome = found ? { found } : { written: await write() };
      return underLock.outcome;
    }, timing);
  } catch (err) {
    if (err instanceof ForeignLockError) throw new TcoError('conflict', foreignMessage(taskFolderPath, err, marker));
    if (err instanceof FolderChangedError) throw new TcoError('conflict', folderChangedMessage(taskFolderPath, marker, underLock.outcome));
    if (!(err instanceof LockBusyError)) throw err;
    const found = await look();
    if (found) return { found };
    throw new TcoError('conflict', busyMessage(taskFolderPath, err, marker));
  }
}
