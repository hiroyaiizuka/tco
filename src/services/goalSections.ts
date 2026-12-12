/**
 * The sections of a goal note an AI reads, as the TaskChute plugin's GoalPath.ts (v3.1.1) reads them.
 */

import { joinNote, splitNote } from '../utils/noteText.js';
import { TcoError } from '../utils/tcoError.js';

/** Heading names of the goal template's sections, in every language the plugin writes. */
export const PURPOSE_HEADINGS = ['目的', 'purpose'];
export const SUCCESS_LINE_HEADINGS = ['達成ライン', 'success line'];

const HEADING_RE = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const FRONTMATTER_OPEN = /^\uFEFF?---[ \t]*\r?\n/;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;

export interface GoalHeadingLine {
  index: number;
  level: number;
  text: string;
}

/**
 * The text under the first heading named one of `names` (any level, case
 * ignored), up to the next heading of the same or a higher level. '' when
 * there is no such section. Matches the plugin's extractSection exactly.
 */
export function extractSection(content: string, names: readonly string[]): string {
  const lines = content.split(/\r?\n/);
  const wanted = names.map(name => name.toLowerCase());
  let level = 0;
  const body: string[] = [];
  for (const line of lines) {
    const heading = line.match(HEADING_RE);
    if (level === 0) {
      if (heading && wanted.includes(heading[2].trim().toLowerCase())) level = heading[1].length;
      continue;
    }
    if (heading && heading[1].length <= level) break;
    body.push(line);
  }
  return body.join('\n').trim();
}

/** The purpose and success line in a goal note's whole text, read as the plugin reads them. */
export function goalSections(raw: string): { purpose: string; successLine: string } {
  // Obsidian decodes a note without its byte order mark, so the plugin never sees one.
  const text = raw.replace(/^\uFEFF/, '');
  return { purpose: extractSection(text, PURPOSE_HEADINGS), successLine: extractSection(text, SUCCESS_LINE_HEADINGS) };
}

/** How many goals an AI task's goal path holds: its own goal and the ones above it. */
export const GOAL_PATH_MAX_DEPTH = 3;

/** `goal`, then its parent, grandparent, …; stops at a loop or after `max` goals (GoalPath.ts collectGoalChain). */
export function collectGoalChain<T>(goal: T, parentOf: (goal: T) => T | null, max = GOAL_PATH_MAX_DEPTH): T[] {
  const chain: T[] = [];
  let current: T | null = goal;
  while (current && chain.length < max && !chain.includes(current)) {
    chain.push(current);
    current = parentOf(current);
  }
  return chain;
}

/**
 * Validates and normalizes `--purpose` / `--success-line` text.
 * Rejects NUL bytes and a leading `---` line (matching plugin AiProposal.ts).
 */
export function validateGoalSectionInput(option: string, raw: string): string {
  if (raw.includes('\0')) {
    throw new TcoError('invalid_argument', `${option} must not contain null bytes.`);
  }
  const trimmed = raw.replace(/\r\n/g, '\n').trim();
  if (trimmed !== '' && /^---\s*$/.test(trimmed.split('\n', 1)[0])) {
    throw new TcoError('invalid_argument', `${option} cannot start with "---".`);
  }
  return trimmed;
}

/**
 * Escapes lines that would read as ATX or setext headings so section text cannot
 * terminate its own section (matches plugin AiProposalApplier.sectionText).
 */
export function escapeGoalSectionText(value: string): string {
  return value.replace(/^( {0,3})#/gm, '$1\\#').replace(/^( {0,3})(=+|-+)[ \t]*$/gm, '$1\\$2');
}

/**
 * ATX headings in `lines`, ignoring headings inside fenced code blocks
 * (matches plugin AiProposalApplier.headingLines).
 */
export function headingLines(lines: readonly string[]): GoalHeadingLine[] {
  const found: GoalHeadingLine[] = [];
  let fence: string | null = null;
  for (const [index, line] of lines.entries()) {
    const marker = FENCE_RE.exec(line)?.[1];
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = null;
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    const heading = HEADING_RE.exec(line);
    if (heading) found.push({ index, level: heading[1].length, text: heading[2].trim() });
  }
  return found;
}

function replaceBodySection(
  body: string,
  names: readonly string[],
  fallback: string,
  normalizedValue: string,
  eol: string,
): string {
  const wanted = names.map(name => name.toLowerCase());
  const lines = body.split(/\r?\n/);
  const headings = headingLines(lines);
  const start = headings.find(heading => wanted.includes(heading.text.toLowerCase()));

  if (!start) {
    if (normalizedValue === '') return body;
    const text = escapeGoalSectionText(normalizedValue).replace(/\n/g, eol);
    if (body === '') return `## ${fallback}${eol}${eol}${text}${eol}`;
    const trimmedTail = body.replace(/(?:\r?\n)*$/, eol);
    return `${trimmedTail}${eol}## ${fallback}${eol}${eol}${text}${eol}`;
  }

  const end = headings.find(heading => heading.index > start.index && heading.level <= start.level);
  const deleteCount = (end?.index ?? lines.length) - start.index - 1;
  const replacement = normalizedValue === ''
    ? ['', '']
    : ['', ...escapeGoalSectionText(normalizedValue).split('\n'), ''];
  lines.splice(start.index + 1, deleteCount, ...replacement);
  return lines.join(eol);
}

/**
 * Replaces the first section headed by one of `names` (any `#` level, case ignored)
 * in a goal note's body, keeping frontmatter and BOM untouched byte for byte.
 * Empty `normalizedValue` clears an existing section (to match goalNoteTemplate's
 * blank lines) and does nothing when the section is absent.
 */
export function replaceGoalSection(
  raw: string,
  names: readonly string[],
  fallback: string,
  normalizedValue: string,
): string {
  if (FRONTMATTER_OPEN.test(raw)) {
    const parts = splitNote(raw);
    const nextBody = replaceBodySection(parts.body, names, fallback, normalizedValue, parts.eol);
    if (nextBody === parts.body) return raw;
    return joinNote({ ...parts, body: nextBody });
  }
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '';
  const body = raw.slice(bom.length);
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  const nextBody = replaceBodySection(body, names, fallback, normalizedValue, eol);
  if (nextBody === body) return raw;
  return bom + nextBody;
}
