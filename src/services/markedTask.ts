import { createHash } from 'node:crypto';
import type { TaskData } from '../types/index.js';
import type { TaskLoaderService } from './TaskLoaderService.js';
import type { VaultService } from './VaultService.js';
import { tasksWithMarkerOnDay, type ExternalMarker } from './externalMarker.js';
import { LockBusyError, type LockTiming } from '../utils/fileLock.js';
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

/** The day test of `tco list` (TaskLoaderService.isDueOn); a note whose frontmatter it cannot evaluate is not on the day. */
function isDueSafely(loader: TaskLoaderService, task: TaskData, dateKey: string, now: Date): boolean {
  try {
    return loader.isDueOn(task, dateKey, now);
  } catch {
    return false;
  }
}

/**
 * The first note by vault path holding `marker` on `dateKey`, the day as `tco list` decides it (also when the
 * day's list no longer shows it after `tco delete`). One task per marker per day: a note with the marker on
 * another day is not it, and is only read. Null when there is none.
 */
export async function findMarkedTask(
  loader: TaskLoaderService,
  marker: ExternalMarker,
  dateKey: string,
  now: Date,
): Promise<MarkedTaskFound | null> {
  const tasks = await loader.loadTaskNotes();
  const [task, ...duplicates] = tasksWithMarkerOnDay(tasks, marker, candidate => isDueSafely(loader, candidate, dateKey, now));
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
 * The lock file every add of one marker shares: in the task folder, hidden by its leading dot (Obsidian, the
 * plugin and tco's own listings skip it), named by the marker alone, so adds of it under any name wait for each
 * other. Adds of one marker for two days wait for each other too; that costs a moment, never a second note.
 */
const MARKER_LOCK_NAME = /^\.tco-add-[0-9a-f]{32}\.lock$/u;

export function markerLockPath(taskFolderPath: string, marker: ExternalMarker): string {
  const hash = createHash('sha256').update(JSON.stringify([marker.source, marker.id])).digest('hex').slice(0, 32);
  return `${taskFolderPath}/.tco-add-${hash}.lock`;
}

/**
 * Run `fn` while no other tco on this machine runs it for the same marker. A holder past the wait is a conflict:
 * another tco is adding the same item right now (or one that stopped left the lock, removed once stale).
 * `fn` calls `assertHeld` right before it writes: a conflict, writing nothing, when this tco was paused so long
 * that another took the lock over (and may have added the item). Then the locks of other markers that killed tcos
 * left behind are removed: one of an item never added again is otherwise never looked at.
 */
export async function withMarkerLock<T>(
  vault: Pick<VaultService, 'withLock' | 'sweepLeftLocks'>,
  taskFolderPath: string,
  marker: ExternalMarker,
  fn: (assertHeld: () => Promise<void>) => Promise<T>,
  timing?: LockTiming,
): Promise<T> {
  const lockPath = markerLockPath(taskFolderPath, marker);
  try {
    return await vault.withLock(lockPath, async lock => {
      try {
        return await fn(async () => {
          if (await lock.stillHeld()) return;
          throw new TcoError('conflict', `This tco was paused while it held ${lockPath} for --source ${marker.source} ` +
            `--source-id ${marker.id}, and another tco took the lock over; nothing was written. Run the command again: ` +
            'it answers with the task if the other tco added it.');
        });
      } finally {
        await vault.sweepLeftLocks(taskFolderPath, name => MARKER_LOCK_NAME.test(name) && `${taskFolderPath}/${name}` !== lockPath, timing);
      }
    }, timing);
  } catch (err) {
    if (!(err instanceof LockBusyError)) throw err;
    throw new TcoError('conflict', `Another tco is adding the same external item (--source ${marker.source} --source-id ` +
      `${marker.id}) and has held ${lockPath} for over ${Math.round(err.timing.waitMs / 1000)} seconds; nothing was written. ` +
      'Run the command again when that tco is done. Do not remove the lock file by hand while a tco may hold it: one a tco left when it stopped ' +
      `is removed by the next tco, once nobody has refreshed it for ${Math.round(err.timing.staleMs / 1000)} seconds.`);
  }
}
