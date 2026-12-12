import { isDeepStrictEqual } from 'node:util';
import yaml from 'js-yaml';
import { asWrittenSchema } from './yamlAsWritten.js';
import { isObject } from './object.js';
import { TcoError } from './tcoError.js';

/**
 * A note split at its frontmatter, byte for byte: joinNote(splitNote(raw)) === raw.
 * Each frontmatter line keeps its own line end, so lines tco does not edit stay as written.
 */
export interface NoteParts {
  /** The opening `---` line with its line end. */
  open: string;
  /** The YAML lines between the delimiters, each with its line end. */
  lines: string[];
  /** The closing `---` line, with its line end when the file has one. */
  close: string;
  /** Everything after the closing line. */
  body: string;
  /** The line end of the opening line, used for lines tco writes. */
  eol: string;
}

// gray-matter (and so every other tco command) reads a note that starts with a BOM; keep it in `open`.
const OPEN_RE = /^\uFEFF?---[ \t]*(\r?\n)/;
const CLOSE_RE = /^---[ \t]*\r?\n?$/;

export function splitNote(raw: string): NoteParts {
  const open = raw.match(OPEN_RE);
  if (!open) throw new TcoError('io_error', 'The note does not start with a frontmatter block ("---").');
  const lines: string[] = [];
  let pos = open[0].length;
  while (pos < raw.length) {
    const newline = raw.indexOf('\n', pos);
    const end = newline === -1 ? raw.length : newline + 1;
    const line = raw.slice(pos, end);
    if (CLOSE_RE.test(line)) {
      return { open: open[0], lines, close: line, body: raw.slice(end), eol: open[1] };
    }
    lines.push(line);
    pos = end;
  }
  throw new TcoError('io_error', 'The note\'s frontmatter block has no closing "---".');
}

/** A body after a closing line that ends the file starts on a line of its own. */
export function joinNote(parts: NoteParts): string {
  const close = parts.body !== '' && !parts.close.endsWith('\n') ? parts.close + parts.eol : parts.close;
  return parts.open + parts.lines.join('') + close + parts.body;
}

function withoutEol(line: string): string {
  return line.replace(/\r?\n$/, '');
}

// A top-level `key:` line: a quoted key (`"k":v` needs no space), or a plain one that does not start like a sequence, comment or indicator.
const KEY_RE = /^(?:("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')[ \t]*:|([^\s#'"?:\-[\]{},&*!|>%@`][^:]*?)[ \t]*:(?=[ \t]|$))/;

function keyOf(line: string): string | undefined {
  const match = withoutEol(line).match(KEY_RE);
  if (!match) return undefined;
  const key = match[1] ?? match[2];
  if (key.startsWith('\'')) return key.slice(1, -1).replace(/''/g, '\'');
  if (key.startsWith('"')) {
    try {
      return JSON.parse(key) as string;
    } catch {
      return undefined;
    }
  }
  return key;
}

/** A line that belongs to the entry above it: blank, indented, or a column-0 `- ` item of its sequence. */
function continues(line: string): boolean {
  const text = withoutEol(line);
  return text.trim() === '' || /^[ \t]/.test(text) || /^-(?:[ \t]|$)/.test(text);
}

function blankOrComment(line: string): boolean {
  const text = withoutEol(line).trim();
  return text === '' || text.startsWith('#');
}

/** The value is all on the key's line: the lines below it add nothing (comments, not a block scalar's text). */
function valueOnKeyLine(entry: string[]): boolean {
  if (entry.length === 1) return true;
  if (!entry.slice(1).every(blankOrComment)) return false;
  try {
    const load = (text: string): unknown => yaml.safeLoad(text, { schema: asWrittenSchema() });
    return isDeepStrictEqual(load(entry[0]), load(entry.join('')));
  } catch {
    return false;
  }
}

/**
 * Where a top-level key's entry sits in `lines`: [start, end) to replace it,
 * [start, removeEnd) to remove it; trailing blank lines are left out of both.
 * Indented comments under a value that sits on the key's line are not the
 * value's: a rewrite keeps them, a removal takes them with the key.
 */
function entrySpan(lines: string[], key: string): { start: number; end: number; removeEnd: number } | undefined {
  const start = lines.findIndex(line => keyOf(line) === key);
  if (start === -1) return undefined;
  let removeEnd = start + 1;
  while (removeEnd < lines.length && continues(lines[removeEnd])) removeEnd++;
  while (removeEnd > start + 1 && withoutEol(lines[removeEnd - 1]).trim() === '') removeEnd--;
  const end = valueOnKeyLine(lines.slice(start, removeEnd)) ? start + 1 : removeEnd;
  return { start, end, removeEnd };
}

/**
 * A value written as these exact lines (no line ends) instead of js-yaml's dump,
 * for keys the plugin quotes its own way (the AI task's `ai_task_args`, `ai_task_cwd`).
 * `value` is what the lines read back as; editKeys checks that they do.
 */
export class WrittenAs {
  constructor(readonly value: unknown, readonly lines: readonly string[]) {}
}

function plain(value: unknown): unknown {
  return value instanceof WrittenAs ? value.value : value;
}

// YAML 1.1's printable set, as js-yaml checks it when loading.
const PRINTABLE = /^[\x20-\x7E\x85\xA0-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]*$/u;

// A plain scalar YAML 1.2's core schema reads as null, a boolean or a number (`0o17`, `+.5`, `01.5`, ...).
const CORE_NON_STRING = new RegExp('^(?:~|null|Null|NULL|true|True|TRUE|false|False|FALSE' +
  '|[-+]?[0-9]+|0o[0-7]+|0x[0-9a-fA-F]+' +
  '|[-+]?(?:\\.[0-9]+|[0-9]+(?:\\.[0-9]*)?)(?:[eE][-+]?[0-9]+)?|[-+]?\\.(?:inf|Inf|INF)|\\.(?:nan|NaN|NAN))$');

/**
 * `key: value` as YAML lines in the note's line ends, quoted the way `tco add` writes it (js-yaml's dump).
 * A sequence or a map takes more than one line (`key:` then `  - item` or `  sub: value`);
 * a map's entries are written one by one, so a string in it is quoted as a top-level one.
 */
function entryLines(key: string, value: unknown, eol: string): string[] {
  if (value instanceof WrittenAs) return value.lines.map(line => line + eol);
  const dumped = yaml.safeDump({ [key]: value }, { lineWidth: -1 }).replace(/\n$/, '');
  if (isObject(value) && Object.keys(value).length > 0) {
    const nested = Object.entries(value).flatMap(([subKey, subValue]) => entryLines(subKey, subValue, eol));
    return [dumped.split('\n')[0] + eol, ...nested.map(line => `  ${line}`)];
  }
  if (typeof value === 'string') {
    // `key: ` as js-yaml writes the key (quoted when it has to be).
    const prefix = yaml.safeDump({ [key]: '' }).replace(/''\n$/, '');
    // js-yaml 3 writes a character outside the BMP (an emoji) as a \U escape; single quotes keep it as typed
    // when every character is one YAML prints as is.
    const emoji = /\\U[0-9A-F]{8}/.test(dumped) && PRINTABLE.test(value);
    // js-yaml 3 quotes what YAML 1.1 would not read as a string, but leaves plain a few that YAML 1.2 (Obsidian) would.
    const coreNonString = dumped === prefix + value && CORE_NON_STRING.test(value);
    if (emoji || coreNonString) return [`${prefix}'${value.replace(/'/g, '\'\'')}'${eol}`];
  }
  return dumped.split('\n').map(line => line + eol);
}

/**
 * Set or remove top-level keys, touching only their own lines: a key with a
 * value replaces its entry in place (or goes after the last line when absent),
 * `undefined` removes its entry. Every other line stays as written.
 */
export function setTopLevelKeys(
  lines: string[],
  updates: ReadonlyArray<readonly [string, unknown]>,
  eol: string,
): string[] {
  const next = [...lines];
  for (const [key, value] of updates) {
    const span = entrySpan(next, key);
    if (!span) {
      if (value !== undefined) next.push(...entryLines(key, value, eol));
    } else if (value === undefined) {
      next.splice(span.start, span.removeEnd - span.start);
    } else {
      // Comments kept under a one-line value would fall inside a value written over several lines.
      const replacement = entryLines(key, value, eol);
      next.splice(span.start, (replacement.length === 1 ? span.end : span.removeEnd) - span.start, ...replacement);
    }
  }
  return next;
}

/** The frontmatter as written (see asWrittenSchema): an unquoted date or HH:mm stays the string in the file. */
export function loadFrontmatter(lines: string[]): Record<string, unknown> {
  let loaded: unknown;
  try {
    loaded = yaml.safeLoad(lines.join(''), { schema: asWrittenSchema() });
  } catch (err) {
    throw new TcoError('io_error', err instanceof Error ? err.message : String(err), { cause: err });
  }
  if (loaded === undefined || loaded === null) return {};
  if (typeof loaded !== 'object' || Array.isArray(loaded)) throw new TcoError('io_error', 'The note\'s frontmatter is not a key: value map.');
  return loaded as Record<string, unknown>;
}

const NOT_WRITTEN = 'tco could not change these fields without touching the rest of the frontmatter; nothing was written.';

/**
 * setTopLevelKeys for the keys whose value differs from `before` (a key already
 * holding its value, or already absent, keeps its line as written), then a check
 * that the result holds exactly the requested values, every other key unchanged
 * and in its place, and new keys at the end. Throws NOT_WRITTEN when the line edit
 * misread the layout (a merge key, a flow mapping over several lines, ...).
 */
export function editKeys(
  lines: string[],
  before: Record<string, unknown>,
  updates: ReadonlyArray<readonly [string, unknown]>,
  eol: string,
): { lines: string[]; after: Record<string, unknown> } {
  const changes = updates.filter(([key, value]) =>
    (value === undefined ? Object.hasOwn(before, key) : !isDeepStrictEqual(before[key], plain(value))));
  const next = setTopLevelKeys(lines, changes, eol);
  let after: Record<string, unknown>;
  try {
    after = loadFrontmatter(next);
  } catch {
    throw new TcoError('io_error', NOT_WRITTEN);
  }
  const requested = new Map(changes.map(([key, value]) => [key, plain(value)]));
  const kept = Object.keys(before).filter(key => !requested.has(key) || requested.get(key) !== undefined);
  const added = changes.filter(([key, value]) => value !== undefined && !Object.hasOwn(before, key)).map(([key]) => key);
  const ok = isDeepStrictEqual(Object.keys(after), [...kept, ...added]) &&
    Object.keys(after).every(key => isDeepStrictEqual(after[key], requested.has(key) ? requested.get(key) : before[key]));
  if (!ok) throw new TcoError('io_error', NOT_WRITTEN);
  return { lines: next, after };
}

/**
 * The note with `updates` written into its frontmatter by editKeys: every line
 * and byte outside the changed entries stays as written. A note without a
 * frontmatter block gets one in front of its text. `undefined` removes a key.
 */
export function setFrontmatterKeys(raw: string, updates: ReadonlyArray<readonly [string, unknown]>): string {
  const hasBlock = OPEN_RE.test(raw);
  const bom = !hasBlock && raw.startsWith('\uFEFF') ? '\uFEFF' : '';
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const note = hasBlock
    ? splitNote(raw)
    : { open: `${bom}---${eol}`, lines: [], close: `---${eol}`, body: raw.slice(bom.length), eol };
  const { lines } = editKeys(note.lines, loadFrontmatter(note.lines), updates, note.eol);
  if (!hasBlock && lines.length === 0) return raw;
  return joinNote({ ...note, lines });
}
