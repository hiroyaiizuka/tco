import { basename } from 'node:path';
import type { TaskData } from '../types/index.js';
import type { TaskLoaderService, TaskNote } from './TaskLoaderService.js';
import type { VaultService } from './VaultService.js';
import { sameMarker, tasksWithMarkerOnDay, type ExternalMarker } from './externalMarker.js';
import { ForeignLockError, LockBusyError, type LockTiming } from '../utils/fileLock.js';
import { TcoError } from '../utils/tcoError.js';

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
    throw new TcoError('io_error', `tco cannot tell which day ${task.filePath} is on (${(err as Error).message}), and it holds ` +
      `${markerOptions(marker)}, so tco cannot tell whether that is already on ${dateKey}; nothing was written. Fix the ` +
      'note\'s frontmatter and run the command again.');
  }
}

/**
 * The notes that keep the lookup from telling whether the marker is there: one tco could not read, and one whose
 * marker it cannot read (Obsidian cannot read its frontmatter and a line of it starts with a marker key) or whose
 * frontmatter only Obsidian reads while it holds this very marker.
 */
function refuseUnsureNotes(notes: readonly TaskNote[], marker: ExternalMarker, dateKey: string): void {
  const nothing = `so tco cannot tell whether ${markerOptions(marker)} is already on ${dateKey}; nothing was written.`;
  const unreadable = notes.filter(note => note.kind === 'unreadable');
  if (unreadable.length > 0) {
    const reasons = unreadable.map(note => `${note.filePath} (${(note.error as Error).message})`).join(', ');
    throw new TcoError('io_error', `tco could not read ${reasons}, ${nothing} Make the note readable, or move it out of ` +
      'the task folder, and run the command again.');
  }
  const unsure = notes.filter(note => note.kind !== 'unreadable' && (note.marker.kind === 'undecidable' ||
    (note.kind === 'unparsed' && note.marker.kind === 'marker' && sameMarker(note.marker.marker, marker))));
  if (unsure.length > 0) {
    const paths = unsure.map(note => note.filePath).join(', ');
    throw new TcoError('io_error', `tco cannot read the frontmatter of ${paths} the way Obsidian does, and it may hold ` +
      `external_source and external_id, ${nothing} Fix the frontmatter (for example in Obsidian) and run the command again.`);
  }
}

/**
 * The first note by vault path holding `marker` on `dateKey`, the day as `tco list` decides it (also when the
 * day's list no longer shows it after `tco delete`). One task per marker per day: a note with the marker on
 * another day is not it, and is only read. Null when there is none. Throws, rather than answer null, when a note
 * it could not read may hold the marker.
 */
export async function findMarkedTask(
  loader: TaskLoaderService,
  marker: ExternalMarker,
  dateKey: string,
  now: Date,
): Promise<MarkedTaskFound | null> {
  const notes = await loader.readTaskNotes();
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

function busyMessage(lockPath: string, err: LockBusyError, marker: ExternalMarker): string {
  const waited = `Waited ${Math.round(err.waitedMs / 1000)} seconds for ${lockPath}`;
  const after = `nothing was written for ${markerOptions(marker)}. Run the command again`;
  const holder = err.holder;
  if (holder.kind === 'changing') return `${waited}, which another tco took or released as tco looked at it; ${after}.`;
  if (holder.kind === 'unopenable') {
    return `${waited}, which Windows would not let tco open (another program has it open, or a tco was removing it); ` +
      `${after}.`;
  }
  if (holder.kind === 'no-token') {
    return `${waited}, which holds no whole token (a tco made it a moment ago, or was killed right after making it); ` +
      `${after}. If no tco is running, remove the file by hand.`;
  }
  if (!holder.runs) {
    const breaker = `${lockPath.slice(0, lockPath.lastIndexOf('/') + 1)}${basename(holder.breaker)}`;
    return `${waited}: its holder (process ${holder.pid}) no longer runs, but ${breaker} was there (another tco ` +
      `removing the lock, or one killed while it removed it); ${after}. If no tco is running, remove both files by hand.`;
  }
  return `${waited}, which process ${holder.pid} holds: it runs on this machine (another tco adding a task to this ` +
    `folder, or a process that reuses the pid of a tco that was killed); ${after}. If no tco is running, remove the ` +
    'file by hand.';
}

/** What a marked add came to: the task already on the day, or what `write` returned. */
export type MarkedOutcome<W> = { readonly found: MarkedTaskFound } | { readonly written: W };

/**
 * Look the marker up again and, when it is not on the day, `write`, while no other marked add into
 * `taskFolderPath` does so on this machine. Past the wait, look once more (the adds ahead may have added the
 * item); only then a conflict, writing nothing.
 */
export async function lookAgainAndWrite<W>(
  services: { vault: Pick<VaultService, 'withLockIn'>; taskLoaderService: TaskLoaderService },
  taskFolderPath: string,
  lookup: { marker: ExternalMarker; dateKey: string; now: Date },
  write: () => Promise<W>,
  timing?: LockTiming,
): Promise<MarkedOutcome<W>> {
  const { marker, dateKey, now } = lookup;
  const look = () => findMarkedTask(services.taskLoaderService, marker, dateKey, now);
  const lockPath = `${taskFolderPath}/${ADD_LOCK_NAME}`;
  try {
    return await services.vault.withLockIn(taskFolderPath, ADD_LOCK_NAME, async (): Promise<MarkedOutcome<W>> => {
      const found = await look();
      return found ? { found } : { written: await write() };
    }, timing);
  } catch (err) {
    if (err instanceof ForeignLockError) {
      throw new TcoError('conflict', `${lockPath} is ${err.what}, not a lock tco made; tco did not read, change or remove ` +
        `it, and nothing was written for ${markerOptions(marker)}. If no tco is running, remove it by hand and run the ` +
        'command again.');
    }
    if (!(err instanceof LockBusyError)) throw err;
    const found = await look();
    if (found) return { found };
    throw new TcoError('conflict', busyMessage(lockPath, err, marker));
  }
}
