import { isDeepStrictEqual } from 'node:util';
import { loadFrontmatter } from './noteText.js';

/**
 * The AI-task part of a task note, written exactly as the plugin's add-task
 * modal writes it (TaskCreationService.createTaskFile), so the plugin reads it
 * back (AiTaskFrontmatterReader.readAiTaskConfig, PromptExtractor.extractPromptSection)
 * as given. tco only writes this data; the plugin runs the task.
 */

/** The AI CLIs a task can run (the plugin's AI_TASK_HOSTS), the `ai_task_host` values. */
export const AI_TASK_HOSTS = ['claude', 'codex', 'cursor'] as const;
export type AiTaskHost = (typeof AI_TASK_HOSTS)[number];

export function isAiTaskHost(value: string): value is AiTaskHost {
  return (AI_TASK_HOSTS as readonly string[]).includes(value);
}

export const PROMPT_START_MARKER = '<!-- taskchute-ai-prompt:start -->';
export const PROMPT_END_MARKER = '<!-- taskchute-ai-prompt:end -->';

export interface AiTaskSpec {
  host: AiTaskHost;
  /** argv tokens, each written as one list item; none writes no `ai_task_args`. */
  args: string[];
  /** Written when given; the plugin reads a relative one against the vault. */
  cwd?: string;
  /** A vault path of an existing recipe note (see recipeReference.ts). */
  recipePath?: string;
}

/**
 * Split a shell-like argument string into argv tokens, honoring single and
 * double quotes, as the plugin reads a string `ai_task_args`
 * (AiTaskFrontmatterReader.tokenizeArgString). A quoted empty string is a
 * token; an unterminated quote runs to the end.
 */
export function tokenizeArgString(input: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | '\'' | null = null;
  let sawQuote = false;
  const flush = (): void => {
    if (current.length > 0 || sawQuote) tokens.push(current);
    current = '';
    sawQuote = false;
  };
  for (const char of input) {
    if (quote !== null) {
      if (char === quote) quote = null;
      else current += char;
    } else if (char === '"' || char === '\'') {
      quote = char;
      sawQuote = true;
    } else if (/\s/.test(char)) {
      flush();
    } else {
      current += char;
    }
  }
  flush();
  return tokens;
}

/** A YAML double-quoted scalar, as the plugin's toYamlQuoted writes it. */
export function toYamlQuoted(value: string): string {
  return JSON.stringify(value).replace(
    /[\u007F-\u009F\u2028\u2029]/gu,
    character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

/** The `[[…]]` link a task's `recipe` holds (RecipeReferencePolicy.createRecipeReferenceLink). */
export function createRecipeReferenceLink(recipePath: string): string {
  return `[[${recipePath}]]`;
}

/** The frontmatter lines after the note's other keys, in the plugin's order, without line ends. */
export function aiTaskFrontmatterLines(spec: AiTaskSpec): string[] {
  const lines = ['ai_task: true', `ai_task_host: ${spec.host}`];
  if (spec.args.length > 0) {
    lines.push('ai_task_args:', ...spec.args.map(arg => `  - ${toYamlQuoted(arg)}`));
  }
  if (spec.cwd !== undefined) lines.push(`ai_task_cwd: ${toYamlQuoted(spec.cwd)}`);
  if (spec.recipePath !== undefined) lines.push(`recipe: ${toYamlQuoted(createRecipeReferenceLink(spec.recipePath))}`);
  return lines;
}

/**
 * aiTaskFrontmatterLines, read back as YAML before anything is written: throws
 * unless the lines hold exactly the spec. Returns the lines and what they hold.
 */
export function checkedAiTaskFrontmatter(spec: AiTaskSpec): { lines: string[]; frontmatter: Record<string, unknown> } {
  const lines = aiTaskFrontmatterLines(spec);
  const expected: Record<string, unknown> = { ai_task: true, ai_task_host: spec.host };
  if (spec.args.length > 0) expected.ai_task_args = spec.args;
  if (spec.cwd !== undefined) expected.ai_task_cwd = spec.cwd;
  if (spec.recipePath !== undefined) expected.recipe = createRecipeReferenceLink(spec.recipePath);
  const frontmatter = loadFrontmatter(lines.map(line => `${line}\n`));
  if (!isDeepStrictEqual(frontmatter, expected)) {
    throw new Error('tco could not write these AI task fields so that they read back as given; nothing was written.');
  }
  return { lines, frontmatter };
}

/**
 * Up to three spaces, then any backslashes, then a hash: a line the plugin's
 * extractor would read as a heading (ending the Prompt section) or unescape.
 */
const HASH_LEADING_PROMPT_LINE = /^ {0,3}\\*#/;

/** One more backslash before such a line's hash; the extractor strips exactly one. */
export function escapePromptLine(line: string): string {
  return HASH_LEADING_PROMPT_LINE.test(line) ? line.replace(/^( {0,3})/, '$1\\') : line;
}

/**
 * The note's text after the frontmatter: the H1, then a `## Prompt` section
 * whose markers hold the prompt line by line (CRLF read as LF). A prompt of
 * only whitespace writes the markers alone, as the plugin does.
 */
export function aiTaskBody(name: string, prompt: string): string {
  const lines = ['', `# ${name}`, '', '## Prompt', '', PROMPT_START_MARKER];
  if (prompt.trim().length > 0) lines.push(...prompt.split(/\r?\n/).map(escapePromptLine));
  lines.push(PROMPT_END_MARKER, '');
  return lines.join('\n');
}

/** The prompt as the plugin reads it back from aiTaskBody: LF line ends, '' for only whitespace. */
export function storedPrompt(prompt: string): string {
  return prompt.trim().length > 0 ? prompt.replace(/\r\n/g, '\n') : '';
}
