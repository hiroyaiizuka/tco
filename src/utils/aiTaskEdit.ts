import { isAiTask } from './aiTask.js';
import {
  aiTaskArgsLines, aiTaskCwdLine, PROMPT_END_MARKER, PROMPT_START_MARKER, promptLines, storedPrompt, type AiTaskHost,
} from './aiTaskNote.js';
import { extractPrompt, PROMPT_HEADING_LINE, promptSectionSpan } from './aiTaskRead.js';
import { WrittenAs } from './noteText.js';
import { TcoError } from './tcoError.js';

/**
 * Changing the AI-task part of an existing note by the rules of the plugin's
 * own editor (AiTaskEditService): the AI keys' lines and the text between the
 * prompt markers, nothing else.
 */

/** What `tco edit` changes in the AI part. A missing field is left alone; `null` removes it. */
export type AiEdit =
  | { kind: 'to-human' } |
  {
    kind: 'set';
    /** --ai: a human task becomes an AI task; without it the note must already be one. */
    toAi: boolean;
    host?: AiTaskHost;
    args?: string[] | null;
    cwd?: string | null;
    prompt?: string;
  };

/** The keys that make a note an AI task (AI_ONLY_KEYS): turning it back into a human task drops these and nothing else. */
export const AI_ONLY_KEYS = ['ai_task', 'ai_task_host', 'ai_task_args', 'ai_task_cwd', 'obsidian_sync'] as const;

/** The plugin's AiTaskPromptMarkersError: one marker without the other, or the end before the start. */
class AiTaskPromptMarkersError extends TcoError {
  constructor() {
    super('conflict', `The note's prompt markers are incomplete (${PROMPT_START_MARKER} and ${PROMPT_END_MARKER} must both be there, in that order); nothing was written.`);
    this.name = 'AiTaskPromptMarkersError';
  }
}

/** Whether the edit switches the note between human and AI task. */
export function changesType(edit: AiEdit, before: Record<string, unknown>): boolean {
  return edit.kind === 'to-human' ? isAiTask(before) : edit.toAi && !isAiTask(before);
}

/**
 * The frontmatter writes of an AI edit, for editKeys. Becoming an AI task
 * writes the keys the plugin's save writes (host defaults to claude, args and
 * cwd only when given); turning back removes AI_ONLY_KEYS (convertToHuman).
 */
export function aiFrontmatterUpdates(edit: AiEdit, before: Record<string, unknown>): Array<[string, unknown]> {
  if (edit.kind === 'to-human') {
    return isAiTask(before) ? AI_ONLY_KEYS.map(key => [key, undefined]) : [];
  }
  if (!edit.toAi && !isAiTask(before)) {
    throw new TcoError('ai_task', 'The note is not an AI task (ai_task: true); add --ai to make it one.');
  }
  const converting = changesType(edit, before);
  const updates: Array<[string, unknown]> = [];
  if (converting) updates.push(['ai_task', true]);
  if (converting || edit.host !== undefined) updates.push(['ai_task_host', edit.host ?? 'claude']);
  const args = converting ? edit.args ?? null : edit.args;
  if (args !== undefined) updates.push(['ai_task_args', args === null ? undefined : new WrittenAs(args, aiTaskArgsLines(args))]);
  const cwd = converting ? edit.cwd ?? null : edit.cwd;
  if (cwd !== undefined) updates.push(['ai_task_cwd', cwd === null ? undefined : new WrittenAs(cwd, [aiTaskCwdLine(cwd)])]);
  return updates;
}

interface Line {
  text: string;
  /** '\n', '\r\n', or '' for a last line without one. */
  end: string;
}

function toLines(body: string): Line[] {
  return (body.match(/[^\n]*\n|[^\n]+$/g) ?? []).map(line => {
    const end = line.endsWith('\r\n') ? '\r\n' : line.endsWith('\n') ? '\n' : '';
    return { text: line.slice(0, line.length - end.length), end };
  });
}

/** [start, end] marker lines as the plugin's updatePrompt finds them; throws when only one is found. */
function markers(lines: Line[]): [number, number] | undefined {
  const start = lines.findIndex(line => line.text === PROMPT_START_MARKER);
  const end = lines.findIndex((line, index) => index > start && line.text === PROMPT_END_MARKER);
  if ((start >= 0) !== (end >= 0)) throw new AiTaskPromptMarkersError();
  return start >= 0 ? [start, end] : undefined;
}

/**
 * The body with `prompt` written as the plugin's updatePrompt writes it: between
 * the markers; else in a marked block right after a `## Prompt` heading (the old
 * text under it stays, the markers win when read); else in a new Prompt section
 * at the end. Lines outside keep their bytes; new lines take `eol`. Throws
 * unless the plugin's reader then reads `prompt` back (markers outside the
 * Prompt section, say).
 */
export function writePrompt(body: string, prompt: string, eol: string): string {
  // The plugin's editor ends the block at the first end marker and its reader at the last,
  // so a marker line in the prompt would leave old text behind on the next edit.
  const promptText = prompt.split(/\r?\n/);
  if (promptText.some(line => line === PROMPT_START_MARKER || line === PROMPT_END_MARKER)) {
    throw new TcoError('invalid_argument', `The prompt must not contain a line that is a prompt marker (${PROMPT_START_MARKER} or ${PROMPT_END_MARKER}); nothing was written.`);
  }
  // Written before a line end, the carriage return would read back as part of it.
  if (promptText.some(line => line.endsWith('\r'))) {
    throw new TcoError('invalid_argument', 'The prompt must not have a line ending in a lone carriage return (\\r); nothing was written.');
  }
  const written = placePrompt(body, prompt, eol);
  if ((extractPrompt(written).prompt ?? '') !== storedPrompt(prompt)) {
    const lines = toLines(body).map(line => line.text);
    const section = promptSectionSpan(lines);
    if (section && lines.slice(...section).filter(line => line === PROMPT_END_MARKER).length > 1) {
      throw new TcoError('conflict', `The note has more than one ${PROMPT_END_MARKER} line, so the plugin would read past the one tco replaces up to; ` +
        'rewrite the Prompt section with --body. Nothing was written.');
    }
    throw new TcoError('io_error', 'tco could not write the prompt so that the plugin reads it back as given; nothing was written.');
  }
  return written;
}

function placePrompt(body: string, prompt: string, eol: string): string {
  const lines = toLines(body);
  const block = (texts: string[]): Line[] => texts.map(text => ({ text, end: eol }));
  const found = markers(lines);
  if (found) {
    const [start, end] = found;
    // Replacing between markers the reader does not see could take a heading and text with it (an empty prompt reads back the same).
    const section = promptSectionSpan(lines.map(line => line.text));
    if (!section || start < section[0] || end >= section[1]) {
      throw new TcoError('conflict', 'The note\'s prompt markers are not both inside its "## Prompt" section, where the plugin reads them; ' +
        'put a "## Prompt" heading right above them, or rewrite the body with --body. Nothing was written.');
    }
    lines.splice(start + 1, end - start - 1, ...block(promptLines(prompt)));
    return join(lines);
  }
  const heading = lines.findIndex(line => PROMPT_HEADING_LINE.test(line.text));
  if (heading >= 0) {
    if (lines[heading].end === '') lines[heading].end = eol;
    lines.splice(heading + 1, 0, ...block([PROMPT_START_MARKER, ...promptLines(prompt), PROMPT_END_MARKER]));
    return join(lines);
  }
  const ended = body === '' || body.endsWith('\n') ? body : body + eol;
  return ended + join(block(['', '## Prompt', '', PROMPT_START_MARKER, ...promptLines(prompt), PROMPT_END_MARKER]));
}

/**
 * The body after an AI edit. --prompt writes the prompt; becoming an AI task
 * without one adds an empty Prompt section when the body has no Prompt heading. Broken markers refuse either way, as the
 * plugin's save does.
 */
export function aiBody(edit: AiEdit, before: Record<string, unknown>, body: string, eol: string): string {
  if (edit.kind === 'to-human') return body;
  if (edit.prompt !== undefined) return writePrompt(body, edit.prompt, eol);
  if (!changesType(edit, before)) return body;
  const lines = toLines(body);
  markers(lines);
  // Markers without a Prompt heading are refused by writePrompt: the plugin would read no prompt there.
  return lines.some(line => PROMPT_HEADING_LINE.test(line.text)) ? body : writePrompt(body, '', eol);
}

function join(lines: Line[]): string {
  return lines.map(line => line.text + line.end).join('');
}
