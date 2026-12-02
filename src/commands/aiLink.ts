import type { ServiceContainer } from '../cli.js';
import type { AiLinkMatchType, AiLinkResult } from '../services/AiLinkService.js';
import { formatOutput } from '../utils/output.js';
import { isSafeString, isValidTaskId, MAX_TASK_NAME_LENGTH } from '../utils/security.js';

export const AI_LINK_MATCH_TYPES: readonly AiLinkMatchType[] = ['exact', 'contains'];

interface AiLinkOptions {
  json: boolean;
  to?: string;
  match?: string;
}

export function checkTaskId(taskId: string): void {
  if (!isValidTaskId(taskId)) {
    throw new Error(`Invalid taskId format: "${taskId}". Expected "tc-task-<id>".`);
  }
}

/** The `--json` body of `tco ai link` and `tco ai unlink`. */
export function aiLinkOutput(action: 'ai-link' | 'ai-unlink', result: AiLinkResult): Record<string, unknown> {
  return {
    success: true,
    action,
    taskId: result.taskId,
    linked: result.linked,
    matchedHumanTasks: result.matchedHumanTasks,
    changed: result.changed,
    ...(result.warnings.length > 0 ? { warning: result.warnings.join(' ') } : {}),
  };
}

export function failAiLink(err: unknown, json: boolean): void {
  const msg = err instanceof Error ? err.message : String(err);
  if (json) {
    console.log(formatOutput({ success: false, error: msg }, true));
  } else {
    console.error(`Error: ${msg}`);
  }
  process.exit(1);
}

/** --to trimmed, as the plugin keeps the title; --match exact (default) or contains. Checked before the vault is read. */
function linkRequest(options: AiLinkOptions): { taskTitle: string; matchType: AiLinkMatchType } {
  const taskTitle = options.to?.trim() ?? '';
  if (taskTitle === '') throw new Error('--to must name the human task (its display name); it must not be empty.');
  if (!isSafeString(taskTitle)) throw new Error('--to must not contain control characters.');
  if (taskTitle.length > MAX_TASK_NAME_LENGTH) {
    throw new Error(`--to is too long (${taskTitle.length} chars). Maximum is ${MAX_TASK_NAME_LENGTH} characters.`);
  }
  const match = options.match ?? 'exact';
  const matchType = AI_LINK_MATCH_TYPES.find(type => type === match);
  if (!matchType) throw new Error(`Invalid --match: "${match}". Use ${AI_LINK_MATCH_TYPES.join(' or ')}.`);
  return { taskTitle, matchType };
}

/** Link an AI task to a human task by its display name (obsidian_sync): the plugin starts the AI when that task starts. */
export async function aiLinkCommand(
  services: ServiceContainer,
  taskId: string,
  options: AiLinkOptions = { json: false },
): Promise<void> {
  try {
    checkTaskId(taskId);
    const { taskTitle, matchType } = linkRequest(options);
    const result = await services.aiLinkService.link(taskId, taskTitle, matchType);
    if (options.json) {
      console.log(formatOutput(aiLinkOutput('ai-link', result), true));
      return;
    }
    const how = matchType === 'exact' ? `named "${taskTitle}"` : `whose name contains "${taskTitle}"`;
    const lines = [result.changed
      ? `Linked ${result.title} to the human task ${how}.`
      : `${result.title} is already linked to the human task ${how}.`];
    if (result.matchedHumanTasks.length > 0) {
      lines.push('Matching human tasks:', ...result.matchedHumanTasks.map(task => `  ${task.title}${task.taskId ? ` (${task.taskId})` : ''}`));
    }
    for (const warning of result.warnings) lines.push(`Warning: ${warning}`);
    console.log(lines.join('\n'));
  } catch (err) {
    failAiLink(err, options.json);
  }
}
