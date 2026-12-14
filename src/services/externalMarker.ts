import type { ExternalMarker, TaskData } from '../types/index.js';
import { editKeys } from '../utils/noteText.js';
import { TcoError } from '../utils/tcoError.js';

export type { ExternalMarker } from '../types/index.js';

/** The frontmatter keys of a task's external marker (the same keys for every source). */
export const EXTERNAL_SOURCE_KEY = 'external_source';
export const EXTERNAL_ID_KEY = 'external_id';

export const MAX_SOURCE_LENGTH = 64;
export const MAX_SOURCE_ID_LENGTH = 1024;

/** One spelling per source: `gcal`, never `GCal` or `g cal`, so the same item always compares equal. */
const SOURCE_RE = /^[a-z0-9][a-z0-9-]*$/;
/** C0 and C1 controls, and the two line breaks YAML 1.1 knows besides \n and \r. */
const CONTROL_RE = /[\p{Cc}\u2028\u2029]/u;

/**
 * The marker `tco add --source <source> --source-id <id>` asks for, or null when neither is given.
 * The id is kept as given, byte for byte: tco does not guess its shape, so it is only refused when
 * writing it would change it (blank, control characters, space at either end) or it is too long.
 */
export function markerFromOptions(source: string | undefined, sourceId: string | undefined): ExternalMarker | null {
  if (source === undefined && sourceId === undefined) return null;
  if (source === undefined || sourceId === undefined) {
    throw new TcoError('invalid_argument', '--source and --source-id go together: give both or neither.');
  }
  if (source.length > MAX_SOURCE_LENGTH || !SOURCE_RE.test(source)) {
    throw new TcoError('invalid_argument', `Invalid --source "${source}": use lowercase letters, digits and "-" ` +
      `(starting with a letter or digit, at most ${MAX_SOURCE_LENGTH} characters), e.g. gcal.`);
  }
  if (sourceId.trim() === '') throw new TcoError('invalid_argument', '--source-id must not be empty.');
  if (CONTROL_RE.test(sourceId)) throw new TcoError('invalid_argument', '--source-id must not contain control characters.');
  if (sourceId !== sourceId.trim()) {
    throw new TcoError('invalid_argument', '--source-id must not start or end with a space (a full-width space, NBSP or U+FEFF too); pass the id exactly as the source gives it.');
  }
  if (sourceId.length > MAX_SOURCE_ID_LENGTH) {
    throw new TcoError('invalid_argument', `--source-id is too long (${sourceId.length} chars). Maximum is ${MAX_SOURCE_ID_LENGTH} characters.`);
  }
  return { source, id: sourceId };
}

/**
 * The marker in a frontmatter as Obsidian reads it: both keys hold strings.
 * Anything else (one key alone, a hand-written `external_id: 12345` that YAML reads as a number) is no marker.
 */
export function markerOfFrontmatter(frontmatter: Record<string, unknown>): ExternalMarker | null {
  const source = frontmatter[EXTERNAL_SOURCE_KEY];
  const id = frontmatter[EXTERNAL_ID_KEY];
  return typeof source === 'string' && typeof id === 'string' ? { source, id } : null;
}

/** The marker's two frontmatter lines (no line ends), quoted so that each reads back as the same string. */
export function markerFrontmatterLines(marker: ExternalMarker): string[] {
  const { lines } = editKeys([], {}, [[EXTERNAL_SOURCE_KEY, marker.source], [EXTERNAL_ID_KEY, marker.id]], '\n');
  return lines.map(line => line.replace(/\n$/, ''));
}

/**
 * The notes holding exactly this marker that are on the day (`isOnDay`), by vault path in ascending order: the
 * first one is the answer. One task per marker per day, so the same marker on another day is another task.
 */
export function tasksWithMarkerOnDay(tasks: readonly TaskData[], marker: ExternalMarker, isOnDay: (task: TaskData) => boolean): TaskData[] {
  return tasks
    .filter(task => task.externalMarker?.source === marker.source && task.externalMarker.id === marker.id)
    .filter(task => isOnDay(task))
    .sort((a, b) => (a.filePath < b.filePath ? -1 : a.filePath > b.filePath ? 1 : 0));
}
