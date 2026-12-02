/**
 * An AI task is a note whose frontmatter `ai_task` is the boolean true, as the
 * plugin reads it (AiTaskFrontmatterReader.readAiTaskConfig): the string "true"
 * or 1 is a human task. tco only reads and writes its data; the plugin runs it.
 */
export function isAiTask(frontmatter: Record<string, unknown> | null | undefined): boolean {
  return frontmatter?.ai_task === true;
}

/**
 * The one line under a note tco made an AI task: tco wrote the data only. The
 * plugin runs it, and only with Pro, which tco does not check. `changedType`
 * (tco edit --ai): the plugin's own type change skips today's automatic run in
 * a device-local ledger tco cannot reach, so a time already past may run at once.
 */
export function aiTaskNotice(host: string, time: string | undefined, changedType = false): string {
  const now = changedType ? ' (right away if the task is on today and that time has passed)' : '';
  const auto = time ? `, or the plugin runs it at ${time} while Obsidian is open${now}` : '';
  return `  AI task (${host}): tco does not start it. Run it with ▶ in TaskChute in Obsidian ` +
    `(turn on AI tasks in the Pro settings)${auto}.`;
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
