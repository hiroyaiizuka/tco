/**
 * The goal path and project instructions the TaskChute plugin puts at the head
 * of an AI task's first prompt, written character for character as the plugin
 * writes them in Japanese. Copied from taskchute-for-obsidian at commit
 * 247a40dd (v3.1.1):
 *
 * - src/features/ai-task/services/AiTaskInitialPrompt.ts: buildGoalPathBlock,
 *   buildProjectInstructionsBlock, and the join in composeAiTaskInitialPromptWithContext
 * - src/i18n/locales/ja.ts: goals.pathPrompt
 * - src/i18n/index.ts: applyVariables
 *
 * Left out: the progress request (askForProgress) and the run's own request
 * and execution contract, which the plugin adds when it starts a run.
 */

/** Longest instructions text passed inline; the rest is left in the note. */
export const PROJECT_INSTRUCTIONS_LIMIT = 4000;
/** Longest goal path passed inline; past it, the top goals are shortened first. */
export const GOAL_PATH_LIMIT = 3000;
/** What a shortened purpose or success line keeps. */
const GOAL_FIELD_SHORT = 160;
const BLOCK_SEPARATOR = '\n\n---\n\n';

/** goals.pathPrompt in ja.ts. */
const PATH_PROMPT = {
  heading: 'ゴールの道筋',
  introTask: 'このタスクは、下のゴールに向けたものです。いちばん上のゴールから、このタスクのゴールまで順に並べています。作業中は常に意識し、詳しく知りたいときはゴールのノートを読んでください。',
  purpose: '目的：{value}',
  successLine: '達成ライン：{value}',
  note: 'ノート：{value}',
};

export interface GoalPathEntryForPrompt {
  name: string;
  purpose: string;
  successLine: string;
  /** Absolute path of the goal note, so the AI can read the rest itself. */
  notePath: string;
}

export interface ProjectInstructionsForPrompt {
  projectName: string;
  text: string;
  /** Absolute path of the instructions note, named when the text is cut. */
  notePath: string;
}

/** The plugin's i18n fills `{value}` with String.replace, so `$&`, `$$` and the like in a value are read as patterns. */
function applyVariables(message: string, vars: Record<string, string>): string {
  return Object.keys(vars).reduce((acc, variable) => {
    const pattern = new RegExp(`\\{${variable}\\}`, 'g');
    return acc.replace(pattern, vars[variable]);
  }, message);
}

export function buildProjectInstructionsBlock(instructions: ProjectInstructionsForPrompt): string | null {
  const text = instructions.text.trim();
  if (!text) return null;
  const chars = Array.from(text);
  const truncated = chars.length > PROJECT_INSTRUCTIONS_LIMIT;
  const shown = truncated ? chars.slice(0, PROJECT_INSTRUCTIONS_LIMIT).join('') : text;
  const lines = [
    '# Project instructions',
    '',
    `Standing instructions for the project "${instructions.projectName}". Follow them throughout this task.`,
    '',
    shown,
  ];
  if (truncated) {
    lines.push('', `[The instructions were cut at ${PROJECT_INSTRUCTIONS_LIMIT} characters. Read the rest in: ${instructions.notePath}]`);
  }
  return lines.join('\n');
}

/**
 * The goal path, top-level goal first. Over GOAL_PATH_LIMIT, the goals are
 * shortened from the top down, first to a short purpose and success line,
 * then to the name and note alone, so the task's own goal stays whole the
 * longest.
 */
export function buildGoalPathBlock(entries: readonly GoalPathEntryForPrompt[]): string | null {
  if (entries.length === 0) return null;
  const fields = entries.map(entry => ({
    purpose: entry.purpose.trim(),
    successLine: entry.successLine.trim(),
  }));
  const render = (): string => {
    const lines = [`# ${PATH_PROMPT.heading}`, '', PATH_PROMPT.introTask];
    entries.forEach((entry, index) => {
      lines.push('', `## ${index + 1}. ${entry.name}`);
      if (fields[index].purpose) lines.push('', applyVariables(PATH_PROMPT.purpose, { value: fields[index].purpose }));
      if (fields[index].successLine) lines.push('', applyVariables(PATH_PROMPT.successLine, { value: fields[index].successLine }));
      if (entry.notePath) lines.push('', applyVariables(PATH_PROMPT.note, { value: entry.notePath }));
    });
    return lines.join('\n');
  };
  let text = render();
  for (const step of ['short', 'none'] as const) {
    for (let index = 0; index < fields.length && Array.from(text).length > GOAL_PATH_LIMIT; index += 1) {
      const field = fields[index];
      field.purpose = shorten(field.purpose, step);
      field.successLine = shorten(field.successLine, step);
      text = render();
    }
  }
  return text;
}

function shorten(value: string, step: 'short' | 'none'): string {
  if (step === 'none') return '';
  const chars = Array.from(value);
  return chars.length > GOAL_FIELD_SHORT ? `${chars.slice(0, GOAL_FIELD_SHORT).join('')}…` : value;
}

/** What the plugin puts ahead of the task's own request: the goal path, then the project instructions. '' when neither. */
export function composeContextPrompt(input: {
  goalPath: readonly GoalPathEntryForPrompt[];
  projectInstructions: ProjectInstructionsForPrompt | null;
}): string {
  const blocks = [
    buildGoalPathBlock(input.goalPath),
    input.projectInstructions ? buildProjectInstructionsBlock(input.projectInstructions) : null,
  ];
  return blocks.filter((block): block is string => block !== null).join(BLOCK_SEPARATOR);
}
