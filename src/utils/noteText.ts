import yaml from 'js-yaml';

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
  if (!open) throw new Error('The note does not start with a frontmatter block ("---").');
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
  throw new Error('The note\'s frontmatter block has no closing "---".');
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

/** Where a top-level key's entry sits in `lines`: [start, end), trailing blank lines left out. */
function entrySpan(lines: string[], key: string): [number, number] | undefined {
  const start = lines.findIndex(line => keyOf(line) === key);
  if (start === -1) return undefined;
  let end = start + 1;
  while (end < lines.length && continues(lines[end])) end++;
  while (end > start + 1 && withoutEol(lines[end - 1]).trim() === '') end--;
  return [start, end];
}

// YAML 1.1's printable set, as js-yaml checks it when loading.
const PRINTABLE = /^[\x20-\x7E\x85\xA0-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]*$/u;

/** `key: value` as one YAML line, quoted the way `tco add` writes it (js-yaml's dump). */
function entryLine(key: string, value: unknown, eol: string): string {
  const line = yaml.safeDump({ [key]: value }, { lineWidth: -1 }).replace(/\n$/, '');
  // js-yaml 3 writes a character outside the BMP (an emoji) as a \U escape; single quotes keep it as typed
  // when every character is one YAML prints as is.
  if (typeof value === 'string' && /\\U[0-9A-F]{8}/.test(line) && PRINTABLE.test(value)) {
    return `${key}: '${value.replace(/'/g, '\'\'')}'${eol}`;
  }
  return line + eol;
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
    const replacement = value === undefined ? [] : [entryLine(key, value, eol)];
    if (span) {
      next.splice(span[0], span[1] - span[0], ...replacement);
    } else {
      next.push(...replacement);
    }
  }
  return next;
}
