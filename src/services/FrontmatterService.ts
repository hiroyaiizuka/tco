import yaml from 'js-yaml';
import type { VaultFileSnapshot, VaultService } from './VaultService.js';
import { readGrayMatter } from '../utils/grayMatter.js';
import { asWrittenSchema } from '../utils/yamlAsWritten.js';
import { rewriteTaskNote, type TargetDateWarning } from './taskCreatedDay.js';
import { editKeys, joinNote, loadFrontmatter, setFrontmatterKeys } from '../utils/noteText.js';
import { TcoError } from '../utils/tcoError.js';

/**
 * FrontmatterService - Parse and serialize YAML frontmatter.
 * Handles the gray-matter sexagesimal issue where HH:mm values
 * (e.g., "09:55") are parsed as numbers (595).
 */
export class FrontmatterService {
  constructor(private readonly vault: VaultService) {}

  /** Parse frontmatter from a vault-relative markdown file; `read` is the version read. */
  async parseFrontmatter(vaultRelativePath: string): Promise<{
    data: Record<string, unknown>;
    content: string;
    read: VaultFileSnapshot;
  }> {
    const read = await this.vault.readNote(vaultRelativePath);
    return { ...this.parseString(read.content), read };
  }

  /** Parse frontmatter from a raw string */
  parseString(raw: string): {
    data: Record<string, unknown>;
    content: string;
  } {
    const result = readGrayMatter(raw);
    const data = normalizeSexagesimal(cloneData(result.data));
    // The plugin reads `title: 10:30` or `title: 2026-02-26` as the string written; keep that string.
    if (typeof data.title === 'number' || data.title instanceof Date) {
      const written = this.readAsWritten(raw).data.title;
      if (typeof written === 'string') data.title = written;
    }
    return { data, content: result.content };
  }

  private readAsWritten(raw: string): { data: Record<string, unknown>; content: string } {
    const { data: loaded, content } = readGrayMatter(raw, text => yaml.safeLoad(text, { schema: asWrittenSchema() }) as object);
    const data = loaded && typeof loaded === 'object' && !Array.isArray(loaded) ? { ...loaded as Record<string, unknown> } : {};
    return { data, content };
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
   * Set (or, with `undefined`, remove) top-level frontmatter keys of a task's note, rewriting
   * only their own lines: every other line stays byte for byte as written.
   * Re-serializing the whole block (gray-matter) turned an unquoted date the
   * plugin wrote (`target_date: 2026-02-26`) into `2026-02-26T00:00:00.000Z`,
   * and the plugin's string compare then dropped the task from its day.
   * Writes nothing when every key already holds its value, and fails when the note is not the version `read` any more.
   * Returns what to tell of a target_date written to keep the task on its day (rewriteTaskNote).
   */
  async updateFrontmatter(
    vaultRelativePath: string,
    updates: Record<string, unknown>,
    read: VaultFileSnapshot,
  ): Promise<TargetDateWarning | undefined> {
    return rewriteTaskNote(this.vault, vaultRelativePath, setFrontmatterKeys(read.content, Object.entries(updates)), read);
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
