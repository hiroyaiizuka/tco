/**
 * An AI task is a note whose frontmatter `ai_task` is the boolean true, as the
 * plugin reads it (AiTaskFrontmatterReader.readAiTaskConfig): the string "true"
 * or 1 is a human task. tco only reads and writes its data; the plugin runs it.
 */
export function isAiTask(frontmatter: Record<string, unknown> | null | undefined): boolean {
  return frontmatter?.ai_task === true;
}

/** The `warning` of `tco start --timer-only` on an AI task; the refusal says the same and adds the way past it. */
export const AI_TASK_START_WARNING = '計測だけ始めるとプラグインが idle に戻し、その日の自動実行も止まる。' +
  'AI を動かすには Obsidian の ▶ か、今後入る `tco ai schedule <taskId>`（まだ無い）';

export const AI_TASK_STOP_WARNING = 'AI の実行（ペインのターミナル）は止まっていない。止めるのは Obsidian の ■ かタブの ×';

/** `tco start` on an AI task without --timer-only: refused before anything is written. */
export class AiTaskStartRefused extends Error {
  readonly reason = 'ai-task';

  constructor(title: string) {
    super(`${title} は AI タスク。${AI_TASK_START_WARNING}。計測だけでよければ --timer-only`);
    this.name = 'AiTaskStartRefused';
  }
}
