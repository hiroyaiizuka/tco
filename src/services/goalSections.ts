/**
 * The sections of a goal note an AI reads, as the TaskChute plugin's GoalPath.ts (3.2.0-beta.15) reads them.
 */

import { GOAL_TEMPLATE_HEADINGS } from './goalConfig.js';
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
 * ignored), up to the next heading of the same or a higher level; a heading
 * inside fenced code is part of the text. '' when there is no such section.
 * Matches the plugin's extractSection exactly.
 */
export function extractSection(content: string, names: readonly string[]): string {
  const lines = content.split(/\r?\n/);
  const wanted = names.map(name => name.toLowerCase());
  const headings = headingLines(lines);
  const start = headings.find(heading => wanted.includes(heading.text.toLowerCase()));
  if (!start) return '';
  const end = headings.find(heading => heading.index > start.index && heading.level <= start.level);
  return lines.slice(start.index + 1, end?.index ?? lines.length).join('\n').trim();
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

// Reject NUL bytes and control characters other than \t, \n, \r.
// eslint-disable-next-line no-control-regex
const GOAL_LOG_CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const LOG_PROTECTED_SECTIONS = new Set(
  [...PURPOSE_HEADINGS, ...SUCCESS_LINE_HEADINGS].map(name => name.toLowerCase()),
);
const ENGLISH_PROTECTED_SECTIONS = new Set(['purpose', 'success line']);

/**
 * Validates and normalizes goal log text, collapsing internal newlines to
 * single spaces to match plugin AiProposalApplier.logLines.
 */
export function normalizeGoalLogText(raw: string): string {
  if (GOAL_LOG_CONTROL_RE.test(raw)) {
    throw new TcoError('invalid_argument', 'Log text must not contain control characters.');
  }
  const trimmed = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (trimmed === '') {
    throw new TcoError('invalid_argument', 'Log text must not be empty.');
  }
  return trimmed.replace(/\s*\n\s*/g, ' ');
}

/** Formats one dated bullet line, optionally ending with a full-width parenthesized task wikilink. */
export function formatGoalLogLine(dateKey: string, normalizedText: string, taskWikilink?: string | null): string {
  return taskWikilink
    ? `- ${dateKey} ${normalizedText}（${taskWikilink}）`
    : `- ${dateKey} ${normalizedText}`;
}

export interface AppendGoalLogResult {
  content: string;
  addedNotesHeading: boolean;
}

/**
 * Appends `entryLine` to the end of a goal note, matching plugin
 * AiProposalApplier.appendLog byte for byte. If the note ends in a purpose or
 * success-line section, inserts a `## メモ` (or `## Notes` for English headings)
 * heading first so later section rewrites cannot erase the log entry.
 */
export function appendGoalLog(raw: string, entryLine: string): AppendGoalLogResult {
  let body: string;
  let eol: string;
  if (FRONTMATTER_OPEN.test(raw)) {
    const parts = splitNote(raw);
    body = parts.body;
    eol = parts.eol;
  } else {
    body = raw.replace(/^\uFEFF/, '');
    eol = body.includes('\r\n') ? '\r\n' : '\n';
  }

  const last = headingLines(body.split(/\r?\n/)).pop()?.text.toLowerCase();
  const addedNotesHeading = last !== undefined && LOG_PROTECTED_SECTIONS.has(last);
  const notesHeading = last !== undefined && ENGLISH_PROTECTED_SECTIONS.has(last)
    ? 'Notes'
    : GOAL_TEMPLATE_HEADINGS.notes;
  const headingBlock = addedNotesHeading ? `${eol}## ${notesHeading}${eol}` : '';
  const content = `${raw.replace(/(?:\r?\n)*$/, eol)}${headingBlock}${eol}${entryLine}${eol}`;
  return { content, addedNotesHeading };
}
