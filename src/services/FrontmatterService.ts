import matter from 'gray-matter';
import yaml from 'js-yaml';
import type { VaultService } from './VaultService.js';
import { EXTERNAL_ID_KEY, EXTERNAL_SOURCE_KEY, markerOfFrontmatter, type ExternalMarker } from './externalMarker.js';
import { hasObsidianFrontMatter, readFrontMatter } from '../utils/obsidianFrontmatter.js';
import { asWrittenSchema } from '../utils/yamlAsWritten.js';
import { editKeys, joinNote, loadFrontmatter, setFrontmatterKeys } from '../utils/noteText.js';
import { TcoError } from '../utils/tcoError.js';

/**
 * FrontmatterService - Parse and serialize YAML frontmatter.
 * Handles the gray-matter sexagesimal issue where HH:mm values
 * (e.g., "09:55") are parsed as numbers (595).
 */
export class FrontmatterService {
  constructor(private readonly vault: VaultService) {}

  /** Parse frontmatter from a vault-relative markdown file */
  async parseFrontmatter(vaultRelativePath: string): Promise<{
    data: Record<string, unknown>;
    content: string;
  }> {
    const raw = await this.vault.readFile(vaultRelativePath);
    return this.parseString(raw);
  }

  /** Parse frontmatter from a raw string */
  parseString(raw: string): {
    data: Record<string, unknown>;
    content: string;
  } {
    const result = matter(raw);
    const data = normalizeSexagesimal(cloneData(result.data));
    // The plugin reads `title: 10:30` or `title: 2026-02-26` as the string written; keep that string.
    if (typeof data.title === 'number' || data.title instanceof Date) {
      const written = this.readAsWritten(raw).data.title;
      if (typeof written === 'string') data.title = written;
    }
    return { data, content: result.content };
  }

  private readAsWritten(raw: string): { data: Record<string, unknown>; content: string } {
    const result = matter(raw, {
      engines: { yaml: text => yaml.safeLoad(text, { schema: asWrittenSchema() }) as object },
    });
    const loaded: unknown = result.data;
    const data = loaded && typeof loaded === 'object' && !Array.isArray(loaded) ? { ...loaded as Record<string, unknown> } : {};
    return { data, content: result.content };
  }

  /**
   * A note's text as written, for showing it: an unquoted date or HH:mm in the
   * frontmatter stays the string in the file (see asWrittenSchema).
   */
  noteFromText(raw: string): { frontmatter: Record<string, unknown>; body: string } {
    const { data, content } = this.readAsWritten(raw);
    return { frontmatter: data, body: noteBody(content) };
  }

  /**
   * The note's external marker as Obsidian reads the frontmatter (YAML 1.2), given `data` as parseString read the
   * same text. An unquoted `2026-12-14` or `123_456` stays that string and `12345` is a number, as the plugin sees
   * them, so a marker keeps its meaning after the plugin rewrites the block and drops the quotes YAML 1.2 does not
   * need. A block Obsidian cannot read is read as written; one neither reads has no marker (the task is still
   * listed). The one reader behind tco list, tco show and tco add's lookup.
   */
  externalMarkerOf(raw: string, data: Record<string, unknown>): ExternalMarker | null {
    if (!Object.hasOwn(data, EXTERNAL_SOURCE_KEY) || !Object.hasOwn(data, EXTERNAL_ID_KEY)) return null;
    try {
      return markerOfFrontmatter(hasObsidianFrontMatter(raw) ? readFrontMatter(raw) : this.readAsWritten(raw).data);
    } catch {
      return this.markerAsWritten(raw);
    }
  }

  private markerAsWritten(raw: string): ExternalMarker | null {
    try {
      return markerOfFrontmatter(this.readAsWritten(raw).data);
    } catch {
      return null;
    }
  }

  /**
   * Set (or, with `undefined`, remove) top-level frontmatter keys, rewriting
   * only their own lines: every other line stays byte for byte as written.
   * Re-serializing the whole block (gray-matter) turned an unquoted date the
   * plugin wrote (`target_date: 2026-02-26`) into `2026-02-26T00:00:00.000Z`,
   * and the plugin's string compare then dropped the task from its day.
   * Writes nothing when every key already holds its value.
   *
   * Returns an undo that puts the note back byte for byte. It throws, leaving
   * the note alone, when the note changed after this write.
   */
  async updateFrontmatter(
    vaultRelativePath: string,
    updates: Record<string, unknown>,
  ): Promise<() => Promise<void>> {
    const raw = await this.vault.readFile(vaultRelativePath);
    const next = setFrontmatterKeys(raw, Object.entries(updates));
    if (next === raw) return async () => {};
    await this.vault.writeFile(vaultRelativePath, next);
    return async () => {
      if (await this.vault.readFile(vaultRelativePath) !== next) {
        throw new TcoError('conflict', 'the note changed after tco wrote it, so tco left it as it is');
      }
      await this.vault.writeFile(vaultRelativePath, raw);
    };
  }

  /**
   * Create a new markdown file with frontmatter, each key written as updateFrontmatter writes it,
   * then `verbatimLines` (without line ends) exactly as given, for keys whose spelling the plugin fixes (aiTaskNote.ts).
   * Never replaces a file: throws when one already sits at the path.
   */
  async createFile(
    vaultRelativePath: string,
    frontmatter: Record<string, unknown>,
    bodyContent: string,
    verbatimLines: readonly string[] = [],
  ): Promise<void> {
    const body = bodyContent.endsWith('\n') ? bodyContent : `${bodyContent}\n`;
    const { lines: keyLines } = editKeys([], {}, Object.entries(frontmatter), '\n');
    const extraLines = verbatimLines.map(line => `${line}\n`);
    const twice = Object.keys(loadFrontmatter(extraLines)).filter(key => Object.hasOwn(frontmatter, key));
    if (twice.length > 0) throw new TcoError('invalid_argument', `${twice.join(', ')} would be written twice; nothing was written.`);
    const lines = [...keyLines, ...extraLines];
    const created = await this.vault.createFile(vaultRelativePath, joinNote({ open: '---\n', lines, close: '---\n', body, eol: '\n' }));
    if (!created) throw new TcoError('conflict', `${vaultRelativePath} already exists; nothing was written.`);
  }
}

/**
 * gray-matter caches its result per input string and hands back the same
 * object, so mutating `data` would change what the next parse of that text
 * returns. Work on a copy; tco only ever sets top-level keys.
 */
function cloneData(data: unknown): Record<string, unknown> {
  return { ...(data as Record<string, unknown> | undefined) };
}

/**
 * Normalize sexagesimal values in frontmatter.
 * YAML spec interprets "09:55" as base-60 number = 9*60+55 = 595.
 * gray-matter uses js-yaml which does this conversion.
 *
 * We detect known time fields and convert numbers back to HH:mm strings.
 */
const TIME_FIELDS = new Set([
  'scheduled_time',
  'reminder_time',
  '開始時刻',
]);

function normalizeSexagesimal(data: Record<string, unknown>): Record<string, unknown> {
  for (const key of TIME_FIELDS) {
    const value = data[key];
    if (typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value >= 0 && value < 1440) {
      const hh = String(Math.floor(value / 60)).padStart(2, '0');
      const mm = String(value % 60).padStart(2, '0');
      data[key] = `${hh}:${mm}`;
    }
  }
  return data;
}

/** A note's text after the frontmatter, with LF line ends and exactly one final newline ("" when there is none). */
export function noteBody(content: string): string {
  const trimmed = content.replace(/\r\n/g, '\n').replace(/\n+$/, '');
  return trimmed === '' ? '' : `${trimmed}\n`;
}

/**
 * Normalize a reminder_time value to HH:mm string.
 * Handles both string and number (YAML sexagesimal) values.
 */
export function normalizeReminderTime(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const match = value.match(/^(\d{1,2}):(\d{2})$/);
    if (!match) return undefined;
    const h = parseInt(match[1], 10);
    const m = parseInt(match[2], 10);
    if (h < 0 || h > 23 || m < 0 || m > 59) return undefined;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }
  if (typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value >= 0 && value < 1440) {
    const hh = String(Math.floor(value / 60)).padStart(2, '0');
    const mm = String(value % 60).padStart(2, '0');
    return `${hh}:${mm}`;
  }
  return undefined;
}
