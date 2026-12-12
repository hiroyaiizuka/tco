import { TcoError } from './tcoError.js';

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
 * plugin runs it, and only with Pro, which tco does not check.
 */
export function aiTaskNotice(host: string, time: string | undefined): string {
  const auto = time ? `, or the plugin runs it at ${time} while Obsidian is open` : '';
  return `  AI task (${host}): tco does not start it. Run it with ▶ in TaskChute in Obsidian ` +
    `(turn on AI tasks in the Pro settings)${auto}.`;
}

const TIMER_ONLY_EFFECT = 'Starting only the timer makes the plugin reset it to idle and skips today\'s automatic run.';

/**
 * The `warning` of `tco start --timer-only` on an AI task. Only ▶ is left then: the row has a
 * run today, so `tco ai schedule` refuses it, and the automatic run is skipped for the day.
 */
export const AI_TASK_START_WARNING = `${TIMER_ONLY_EFFECT} Run the AI with ▶ in Obsidian.`;

/** The one line of `tco ai schedule` (its `note`, its human output and its help): tco writes the time, the plugin runs it. */
export const AI_SCHEDULE_NOTE = 'If Obsidian is open and Pro is enabled, the plugin starts it within 60 seconds, once a day. tco does not start it.';

/** The `warning` of `tco ai schedule` on a routine: it has one scheduled_time for every day it is due. */
export const AI_SCHEDULE_ROUTINE_WARNING = 'This time becomes the routine\'s time on every day it is due, not only today.';

/** In the help of `tco ai schedule`: a routine cannot be put on today alone (the plugin has no per-day time for it yet). */
export const AI_SCHEDULE_ROUTINE_ONLY_TODAY = 'There is no way to run a routine only today until the plugin\'s entry point (LEV-459) lands.';

export const AI_TASK_STOP_WARNING = 'The AI run (the terminal in the pane) is still running. Stop it with ■ or the tab\'s × in Obsidian.';

/** `tco start` on an AI task without --timer-only: refused before anything is written. */
export class AiTaskStartRefused extends TcoError {
  readonly reason = 'ai-task';

  constructor(title: string) {
    super(
      'ai_task',
      `${title} is an AI task. ${TIMER_ONLY_EFFECT} Run the AI with ▶ in Obsidian or schedule it with ` +
      '`tco ai schedule <taskId>`. Use --timer-only to start the timer anyway.',
      { details: { reason: 'ai-task', isAiTask: true } },
    );
    this.name = 'AiTaskStartRefused';
  }
}
