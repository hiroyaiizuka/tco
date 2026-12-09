import { PROMPT_END_MARKER, PROMPT_START_MARKER, isAiTaskHost, tokenizeArgString, type AiTaskHost } from './aiTaskNote.js';
import { isObject } from './object.js';
import { isAiTask } from './aiTask.js';
import { normalizeRecipeReference } from './recipeReference.js';

/**
 * An AI task note read the way the plugin reads it: the frontmatter as
 * AiTaskFrontmatterReader.readAiTaskConfig and ObsidianTaskLinkConfig do, the
 * prompt as PromptExtractor.extractPromptSection does without Obsidian's
 * heading cache (its regex path). Reads only.
 */

export interface AiTaskLink {
  enabled: boolean;
  taskTitle: string;
  matchType: 'exact' | 'contains';
}

export interface AiTaskView {
  host: AiTaskHost;
  args: string[];
  cwd: string | null;
  /** The recipe note's vault path the `recipe` reference names. */
  recipe: string | null;
  prompt: string | null;
  /** The prompt was read between the start and end markers. */
  promptMarkers: boolean;
  linked: AiTaskLink | null;
}

/** The host the plugin runs: `ai_task_host` trimmed and lowercased when it is one it knows, else null. */
export function knownAiTaskHost(value: unknown): AiTaskHost | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return isAiTaskHost(normalized) ? normalized : null;
}

/** The host the plugin runs an AI task note with: its `ai_task_host` when known, else claude. */
export function aiTaskHost(frontmatter: Record<string, unknown>): AiTaskHost {
  return knownAiTaskHost(frontmatter.ai_task_host) ?? 'claude';
}

/** Array entries are argv tokens as written (non-strings dropped); a string is split like a shell. */
function readArgs(value: unknown): string[] {
  if (typeof value === 'string') return tokenizeArgString(value);
  if (Array.isArray(value)) return value.filter((entry): entry is string => typeof entry === 'string');
  return [];
}

/**
 * `obsidian_sync` when it has the shape the plugin keeps (isObsidianTaskLinkConfig),
 * enabled or not, with its title trimmed; null when missing or malformed.
 */
export function readAiTaskLink(frontmatter: Record<string, unknown>): AiTaskLink | null {
  const config = frontmatter.obsidian_sync;
  if (!isObject(config)) return null;
  const { enabled, taskTitle, matchType } = config;
  if (typeof enabled !== 'boolean' || typeof taskTitle !== 'string' || taskTitle.trim().length === 0) return null;
  if (matchType !== 'exact' && matchType !== 'contains') return null;
  return { enabled, taskTitle: taskTitle.trim(), matchType };
}

export const PROMPT_HEADING_LINE = /^##[ \t]+prompt[ \t]*#*[ \t]*$/i;
const STOP_HEADING_LINE = /^ {0,3}#{1,2}[ \t]+\S/;
const ESCAPED_HASH_LINE = /^ {0,3}\\+#/;

/** The inverse of escapePromptLine: one backslash off a hash-leading line. */
function unescapePromptLine(line: string): string {
  return ESCAPED_HASH_LINE.test(line) ? line.replace(/^( {0,3})\\/, '$1') : line;
}

/** [first, end) of the lines under the first `## Prompt` heading, up to the next H1/H2, as the plugin's reader finds them. */
export function promptSectionSpan(lines: readonly string[]): [number, number] | undefined {
  const heading = lines.findIndex(line => PROMPT_HEADING_LINE.test(line));
  if (heading < 0) return undefined;
  const stop = lines.findIndex((line, index) => index > heading && STOP_HEADING_LINE.test(line));
  return [heading + 1, stop < 0 ? lines.length : stop];
}

/**
 * The body of the note's first `## Prompt` section, up to the next H1/H2:
 * between the markers when the section holds a start marker and a later end
 * marker, else the whole section trimmed. null when there is no section or it is blank.
 */
export function extractPrompt(content: string): { prompt: string | null; markers: boolean } {
  const lines = content.split(/\r?\n/);
  const span = promptSectionSpan(lines);
  if (!span) return { prompt: null, markers: false };
  const section = lines.slice(...span);

  const start = section.indexOf(PROMPT_START_MARKER);
  const end = section.lastIndexOf(PROMPT_END_MARKER);
  if (start >= 0 && end > start) {
    const prompt = section.slice(start + 1, end).map(unescapePromptLine).join('\n');
    return { prompt: prompt.trim().length > 0 ? prompt : null, markers: true };
  }
  const prompt = section.map(unescapePromptLine).join('\n').trim();
  return { prompt: prompt.length > 0 ? prompt : null, markers: false };
}

/**
 * The plugin's AiTaskEditService refuses to edit the prompt of a note whose
 * markers are incomplete: a start marker with no end marker after it, or an
 * end marker with no start marker before it, anywhere in the note.
 */
export function promptMarkersBroken(content: string): boolean {
  const lines = content.split(/\r?\n/);
  const start = lines.indexOf(PROMPT_START_MARKER);
  const end = lines.findIndex((line, index) => index > start && line === PROMPT_END_MARKER);
  return (start >= 0) !== (end >= 0);
}

/** The recipe note's vault path the note's `recipe` reference names, or null. */
export function readRecipe(frontmatter: Record<string, unknown>): string | null {
  const recipe = frontmatter.recipe;
  return typeof recipe === 'string' ? normalizeRecipeReference(recipe) ?? null : null;
}

/** The AI part of a task note, or null for a human task. `content` is the whole file. */
export function readAiTaskView(frontmatter: Record<string, unknown>, content: string): AiTaskView | null {
  if (!isAiTask(frontmatter)) return null;
  const cwd = frontmatter.ai_task_cwd;
  const { prompt, markers } = extractPrompt(content);
  return {
    host: aiTaskHost(frontmatter),
    args: readArgs(frontmatter.ai_task_args),
    cwd: typeof cwd === 'string' && cwd.trim().length > 0 ? cwd : null,
    recipe: readRecipe(frontmatter),
    prompt,
    promptMarkers: markers,
    linked: readAiTaskLink(frontmatter),
  };
}
