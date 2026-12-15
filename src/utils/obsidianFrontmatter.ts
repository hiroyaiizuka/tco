/**
 * Obsidian's own frontmatter rewrite and path normalizing, for notes tco makes
 * the way the TaskChute plugin makes them through Obsidian's API. Copied from
 * Obsidian's app.js (1.16.0): FileManager.processFrontMatter, its frontmatter
 * finder, parseYaml / stringifyYaml (the `yaml` package), and normalizePath.
 * plugin-e2e compares the bytes with those of the Obsidian it pins (1.13.7).
 */
import { parse, stringify } from 'yaml';
import { TcoError } from './tcoError.js';

type Frontmatter = Record<string, unknown>;

const OPENING = /^---\r?\n/;
const CLOSING = /---(?:\r?\n|$)/g;
const NARROW_SPACES = /\u00A0|\u202F/g;

interface Block {
  /** Where the YAML starts (after the opening line), where the closing `---` starts, and where the body starts. */
  from: number;
  to: number;
  bodyStart: number;
  yaml: string;
}

/** The frontmatter block: `---` on the first line, up to the next `---` that starts a line. */
function findBlock(text: string): Block | null {
  const opening = text.match(OPENING);
  if (!opening) return null;
  const from = opening[0].length;
  for (const closing of text.slice(from).matchAll(CLOSING)) {
    const to = from + closing.index;
    if (text.charAt(to - 1) === '\n') return { from, to, bodyStart: to + closing[0].length, yaml: text.slice(from, to) };
  }
  return null;
}

/** parseYaml: YAML 1.2's core schema, so an unquoted date stays a string. Throws TcoError('io_error') on YAML it cannot read. */
function parseYaml(yaml: string): unknown {
  try {
    return parse(yaml, { logLevel: 'error' });
  } catch (err) {
    throw new TcoError('io_error', err instanceof Error ? err.message : String(err), { cause: err });
  }
}

/** stringifyYaml, as processFrontMatter writes the block back. */
function stringifyYaml(value: unknown): string {
  return stringify(value, null, { nullStr: '', lineWidth: 0, aliasDuplicateObjects: false });
}

/**
 * FileManager.processFrontMatter on `text`: reads the block, lets `fn` change
 * it, and writes it back with Obsidian's YAML writer (keys in the order read,
 * new keys last). A note without a block gets one at its head; a block left
 * with no keys is removed. Throws when the block is not YAML Obsidian reads.
 */
export function processFrontMatter(text: string, fn: (frontmatter: Frontmatter) => void): string {
  const block = findBlock(text);
  let frontmatter = (block ? parseYaml(block.yaml) : {}) as Frontmatter;
  if (!frontmatter || typeof frontmatter !== 'object') frontmatter = {};
  fn(frontmatter);
  if (Object.keys(frontmatter).length === 0) return block ? text.slice(block.bodyStart) : text;
  const yaml = stringifyYaml(frontmatter);
  return block ? text.slice(0, block.from) + yaml + text.slice(block.to) : `---\n${yaml}---\n${text}`;
}

/** Whether Obsidian recognizes a YAML frontmatter block at the start of `text`. */
export function hasObsidianFrontMatter(text: string): boolean {
  return findBlock(text) !== null;
}

/** The YAML of the frontmatter block Obsidian recognizes at the start of `text`, or null without one. */
export function frontMatterYaml(text: string): string | null {
  return findBlock(text)?.yaml ?? null;
}

/** Where the body starts after Obsidian's frontmatter block: 0 when `text` opens none, null when it opens one it does not close. */
export function frontMatterBodyStart(text: string): number | null {
  if (!OPENING.test(text)) return 0;
  return findBlock(text)?.bodyStart ?? null;
}

/** The frontmatter as Obsidian's metadata cache reads it; `{}` without a block. Throws on YAML it cannot read. */
export function readFrontMatter(text: string): Frontmatter {
  const block = findBlock(text);
  const frontmatter = block ? parseYaml(block.yaml) : null;
  return frontmatter && typeof frontmatter === 'object' && !Array.isArray(frontmatter) ? frontmatter as Frontmatter : {};
}

/** normalizePath: one `/` between parts, none at either end, narrow spaces as spaces, NFC. */
export function obsidianNormalizePath(path: string): string {
  const folded = path.replace(/([\\/])+/g, '/').replace(/(^\/+|\/+$)/g, '');
  return (folded === '' ? '/' : folded).replace(NARROW_SPACES, ' ').normalize('NFC');
}
