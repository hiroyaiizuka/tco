/**
 * The TaskChute plugin's own AI-task code, copied as is (taskchute-for-obsidian,
 * 3.0.8): what its add-task modal writes and how it reads that back. tco's
 * notes are checked against these, not against tco's code.
 *
 * - pluginTaskFile: TaskCreationService.createTaskFile's note text
 * - readAiTaskConfig: AiTaskFrontmatterReader.readAiTaskConfig
 * - extractPromptSection: PromptExtractor.extractPromptSection (no heading cache, the regex path)
 */

const AI_TASK_HOSTS = ['claude', 'codex', 'cursor', 'antigravity'] as const;
type AiTaskHost = (typeof AI_TASK_HOSTS)[number];

const EXACT_PROMPT_START_MARKER = '<!-- taskchute-ai-prompt:start -->';
const EXACT_PROMPT_END_MARKER = '<!-- taskchute-ai-prompt:end -->';

export interface PluginAiTaskOptions {
  host: AiTaskHost;
  args?: string[];
  cwd?: string;
  prompt: string;
  /** Already resolved by TaskRecipeAssignmentService.resolve. */
  recipePath?: string;
}

function toYamlQuoted(value: string): string {
  return JSON.stringify(value).replace(
    /[\u007F-\u009F\u2028\u2029]/gu,
    character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

const HASH_LEADING_PROMPT_LINE = /^ {0,3}\\*#/;

function escapePromptLine(line: string): string {
  return HASH_LEADING_PROMPT_LINE.test(line) ? line.replace(/^( {0,3})/, '$1\\') : line;
}

/** TaskCreationService.createTaskFile's content for these arguments. */
export function pluginTaskFile(
  taskName: string,
  dateStr: string,
  taskId: string,
  scheduledTime: string | undefined,
  options: { reminderTime?: string; aiTask?: PluginAiTaskOptions } = {},
): string {
  const frontmatterLines = ['---', `target_date: "${dateStr}"`, `taskId: "${taskId}"`, 'tags:', '  - task'];
  if (scheduledTime) frontmatterLines.push(`scheduled_time: "${scheduledTime}"`);
  if (options.reminderTime) frontmatterLines.push(`reminder_time: "${options.reminderTime}"`);

  const aiTask = options.aiTask;
  if (aiTask) {
    frontmatterLines.push('ai_task: true');
    frontmatterLines.push(`ai_task_host: ${aiTask.host}`);
    if (aiTask.args && aiTask.args.length > 0) {
      frontmatterLines.push('ai_task_args:');
      for (const arg of aiTask.args) frontmatterLines.push(`  - ${toYamlQuoted(arg)}`);
    }
    const cwd = aiTask.cwd?.trim();
    if (cwd) frontmatterLines.push(`ai_task_cwd: ${toYamlQuoted(cwd)}`);
    if (typeof aiTask.recipePath === 'string') {
      frontmatterLines.push(`recipe: ${toYamlQuoted(`[[${aiTask.recipePath}]]`)}`);
    }
  }
  frontmatterLines.push('---');

  const bodyLines = ['', `# ${taskName}`, ''];
  if (aiTask) {
    const prompt = aiTask.prompt.trim().length > 0 ? aiTask.prompt : '';
    bodyLines.push('## Prompt', '', EXACT_PROMPT_START_MARKER);
    if (prompt.length > 0) bodyLines.push(...prompt.split(/\r?\n/).map(escapePromptLine));
    bodyLines.push(EXACT_PROMPT_END_MARKER, '');
  }
  return [...frontmatterLines, ...bodyLines].join('\n');
}

function normalizeHost(value: unknown): AiTaskHost {
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    const match = AI_TASK_HOSTS.find(host => host === normalized);
    if (match) return match;
  }
  return 'claude';
}

function tokenizeArgString(input: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | '\'' | null = null;
  let sawQuote = false;
  const flushToken = (): void => {
    if (current.length > 0 || sawQuote) tokens.push(current);
    current = '';
    sawQuote = false;
  };
  for (const char of input) {
    if (quote !== null) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === '"' || char === '\'') {
      quote = char;
      sawQuote = true;
      continue;
    }
    if (/\s/.test(char)) {
      flushToken();
      continue;
    }
    current += char;
  }
  flushToken();
  return tokens;
}

function normalizeArgs(value: unknown): string[] {
  if (typeof value === 'string') return tokenizeArgString(value);
  if (Array.isArray(value)) return value.filter((entry): entry is string => typeof entry === 'string');
  return [];
}

function normalizeCwd(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

export function readAiTaskConfig(
  frontmatter: Record<string, unknown> | null | undefined,
): { host: AiTaskHost; args: string[]; cwd: string | undefined } | null {
  if (!frontmatter || typeof frontmatter !== 'object') return null;
  if (frontmatter['ai_task'] !== true) return null;
  return {
    host: normalizeHost(frontmatter['ai_task_host']),
    args: normalizeArgs(frontmatter['ai_task_args']),
    cwd: normalizeCwd(frontmatter['ai_task_cwd']),
  };
}

const PROMPT_HEADING_LINE = /^##[ \t]+prompt[ \t]*#*[ \t]*$/i;
const STOP_HEADING_LINE = /^ {0,3}#{1,2}[ \t]+\S/;
const ESCAPED_HASH_LINE = /^ {0,3}\\+#/;

function unescapePromptLine(line: string): string {
  return ESCAPED_HASH_LINE.test(line) ? line.replace(/^( {0,3})\\/, '$1') : line;
}

function toBody(lines: string[], start: number, end: number): string | null {
  const bodyLines = lines.slice(start, end);
  const exactStart = bodyLines.indexOf(EXACT_PROMPT_START_MARKER);
  const exactEnd = bodyLines.lastIndexOf(EXACT_PROMPT_END_MARKER);
  if (exactStart >= 0 && exactEnd > exactStart) {
    const exactBody = bodyLines.slice(exactStart + 1, exactEnd).map(unescapePromptLine).join('\n');
    return exactBody.trim().length > 0 ? exactBody : null;
  }
  const body = bodyLines.map(unescapePromptLine).join('\n').trim();
  return body.length > 0 ? body : null;
}

export function extractPromptSection(content: string): string | null {
  const lines = content.split(/\r?\n/);
  const headingLine = lines.findIndex(line => PROMPT_HEADING_LINE.test(line));
  if (headingLine < 0) return null;
  let endLine = lines.length;
  for (let index = headingLine + 1; index < lines.length; index += 1) {
    if (STOP_HEADING_LINE.test(lines[index])) {
      endLine = index;
      break;
    }
  }
  return toBody(lines, headingLine + 1, endLine);
}
