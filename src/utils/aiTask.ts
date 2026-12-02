/**
 * An AI task is a note whose frontmatter `ai_task` is the boolean true, as the
 * plugin reads it (AiTaskFrontmatterReader.readAiTaskConfig): the string "true"
 * or 1 is a human task. tco only reads and writes its data; the plugin runs it.
 */
export function isAiTask(frontmatter: Record<string, unknown> | null | undefined): boolean {
  return frontmatter?.ai_task === true;
}

/** The `warning` of `tco start --timer-only` on an AI task; the refusal says the same and adds the way past it. */
export const AI_TASK_START_WARNING = 'Starting only the timer makes the plugin reset it to idle and skips today\'s automatic run. ' +
  'Run the AI with ▶ in Obsidian or, later, `tco ai schedule <taskId>` (not yet available).';

export const AI_TASK_STOP_WARNING = 'The AI run (the terminal in the pane) is still running. Stop it with ■ or the tab\'s × in Obsidian.';

/** `tco start` on an AI task without --timer-only: refused before anything is written. */
export class AiTaskStartRefused extends Error {
  readonly reason = 'ai-task';

  constructor(title: string) {
    super(`${title} is an AI task. ${AI_TASK_START_WARNING} Use --timer-only to start the timer anyway.`);
    this.name = 'AiTaskStartRefused';
  }
}
