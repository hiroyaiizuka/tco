import type { ExternalMarker, TaskData } from '../types/index.js';
import { hasTaggedOpening } from '../utils/grayMatter.js';
import { editKeys } from '../utils/noteText.js';
import { frontMatterYaml, readFrontMatter } from '../utils/obsidianFrontmatter.js';
import { TcoError } from '../utils/tcoError.js';
import { grayMatterEnd } from '../utils/utf8.js';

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
  const codePoints = Array.from(sourceId).length;
  if (codePoints > MAX_SOURCE_ID_LENGTH) {
    throw new TcoError('invalid_argument', `--source-id is too long (${codePoints} characters, counted as Unicode code points). ` +
      `Maximum is ${MAX_SOURCE_ID_LENGTH}.`);
  }
  return { source, id: sourceId };
}

/**
 * A marked add's task name must make a note tco and the plugin list: an empty name or one starting with "."
 * makes a hidden note (`.md`, `.x.md`) that the next add of the item would not find, so it would add it again.
 */
export function checkMarkedTaskName(name: string): void {
  if (name !== '' && !name.startsWith('.')) return;
  throw new TcoError('invalid_argument', `A task added with --source and --source-id needs a name that does not start with "." ` +
    `and is not empty: "${name}" would make a hidden note that tco list and the plugin skip, so the next add of the ` +
    'same item would add it again. Give the task a visible name; nothing was written.');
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

/**
 * A note's marker: there (with the frontmatter's top-level keys, as Obsidian reads them), not there, or
 * undecidable: Obsidian cannot read the frontmatter, and it holds `external_` or an escape that can spell a key,
 * so the note may hold a marker, in any form YAML allows a key, that neither tco nor the plugin can see; tco's
 * task reader finds a marker key at the top level where Obsidian finds neither (they found other blocks); or the
 * note opens a frontmatter whose end neither reader finds, and holds such a key anywhere.
 */
export type MarkerReading =
  | { readonly kind: 'marker'; readonly marker: ExternalMarker; readonly keys: readonly string[] } |
  { readonly kind: 'none' } |
  { readonly kind: 'undecidable' };

const NO_MARKER: MarkerReading = { kind: 'none' };
/**
 * An escape that can spell a key: one that makes a character (`\x5f`, `\u005F`, `\U0000005F`), or a backslash at
 * the end of a line, which joins `"exter\` and `nal_source"` on the next line. Other backslashes spell no key.
 */
const KEY_ESCAPE = /\\(?:x[0-9A-Fa-f]{2}|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8}|\r?$)/mu;

const UNDECIDABLE: MarkerReading = { kind: 'undecidable' };

const isMarkerKey = (key: string): boolean => key === EXTERNAL_SOURCE_KEY || key === EXTERNAL_ID_KEY;

const mayHoldKey = (text: string): boolean => text.includes('external_') || KEY_ESCAPE.test(text);

/** A first line that opens a frontmatter for tco's task reader (gray-matter): `---`, not `----`. */
const OPENS_FRONTMATTER = /^---(?!-)/u;

/**
 * The marker in a note's text, read only as Obsidian reads the frontmatter (YAML 1.2, utils/obsidianFrontmatter.ts),
 * after a leading BOM. An unquoted `123_456` or `0b101` is that string, `12345` or `0o17` a number (no marker),
 * as the plugin sees them after it rewrites the block without the quotes YAML 1.2 does not need.
 * The one reader behind tco list, tco show and tco add's lookup. `taskKeys` are the top-level keys tco's task
 * reader (gray-matter) read from the same text, or null when it could not read the frontmatter. With a marker key
 * among them where Obsidian reads neither (a delimiter line `--- ` with a space after it is one for gray-matter,
 * none for Obsidian), the note is undecidable. Their values never make a marker. When neither reader reads a
 * frontmatter the note opens (its closing line cut to `--`, or gone), where it ends is unknown, so a key anywhere
 * in the note may be in it. A first line `---yaml` opens none for either reader, but a key written up to the next
 * `---` was meant for one.
 */
export function readExternalMarker(raw: string, taskKeys: readonly string[] | null = []): MarkerReading {
  const text = raw.startsWith('\uFEFF') ? raw.slice(1) : raw;
  const yaml = frontMatterYaml(text);
  if (hasTaggedOpening(text)) return mayHoldKey(text.slice(0, grayMatterEnd(text) ?? text.length)) ? UNDECIDABLE : NO_MARKER;
  if (taskKeys === null && yaml === null) return OPENS_FRONTMATTER.test(text) && mayHoldKey(text) ? UNDECIDABLE : NO_MARKER;
  const noKeyForObsidian = taskKeys?.some(isMarkerKey) ? UNDECIDABLE : NO_MARKER;
  // A key can be spelled with an escape ("external\x5fsource"): only a block with neither `external_` nor a
  // backslash cannot hold one, and only that one goes unread.
  if (yaml === null || (!yaml.includes('external_') && !yaml.includes('\\'))) return noKeyForObsidian;
  let frontmatter;
  try {
    frontmatter = readFrontMatter(text);
  } catch {
    return mayHoldKey(yaml) ? UNDECIDABLE : noKeyForObsidian;
  }
  const marker = markerOfFrontmatter(frontmatter);
  if (marker) return { kind: 'marker', marker, keys: Object.keys(frontmatter) };
  return Object.keys(frontmatter).some(isMarkerKey) ? NO_MARKER : noKeyForObsidian;
}

export const sameMarker = (a: ExternalMarker, b: ExternalMarker): boolean => a.source === b.source && a.id === b.id;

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
