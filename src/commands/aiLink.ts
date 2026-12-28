import type { ServiceContainer } from '../cli.js';
import type { AiLinkMatchType } from '../services/AiLinkService.js';
import { parseTaskSelector, resolveTaskSelector } from '../services/taskSelector.js';
import { formatOutput } from '../utils/output.js';
import { isSafeString, MAX_TASK_NAME_LENGTH } from '../utils/security.js';
import { failCommand, TcoError } from '../utils/tcoError.js';

const AI_LINK_MATCH_TYPES: readonly AiLinkMatchType[] = ['exact', 'contains'];

interface AiLinkOptions {
  json: boolean;
  to?: string;
  match?: string;
}

/** --to trimmed, as the plugin keeps the title, and NFC, as Obsidian names files; --match exact (the default) or contains. Checked before the vault is read. */
function linkRequest(options: AiLinkOptions): { taskTitle: string; matchType: AiLinkMatchType } {
  const taskTitle = options.to?.normalize('NFC').trim() ?? '';
  if (taskTitle === '') throw new TcoError('invalid_argument', '--to must name the human task (its display name); it must not be empty.');
  if (!isSafeString(taskTitle)) throw new TcoError('invalid_argument', '--to must not contain control characters.');
  if (taskTitle.length > MAX_TASK_NAME_LENGTH) {
    throw new TcoError('invalid_argument', `--to is too long (${taskTitle.length} chars). Maximum is ${MAX_TASK_NAME_LENGTH} characters.`);
  }
  const match = options.match ?? 'exact';
  const matchType = AI_LINK_MATCH_TYPES.find(type => type === match);
  if (!matchType) throw new TcoError('invalid_argument', `Invalid --match: "${match}". Use ${AI_LINK_MATCH_TYPES.join(' or ')}.`);
  return { taskTitle, matchType };
}

/** Link an AI task to a human task by its display name (obsidian_sync): the plugin starts the AI when that task starts. */
export async function aiLinkCommand(
  services: ServiceContainer,
  taskId: string,
  options: AiLinkOptions = { json: false },
  now: Date = new Date(),
): Promise<void> {
  try {
    parseTaskSelector(taskId);
    const { taskTitle, matchType } = linkRequest(options);
    const { taskId: resolvedTaskId, chosen } = await resolveTaskSelector(services, taskId, { scope: 'task', changesTask: true, now });
    const result = await services.aiLinkService.link(resolvedTaskId, taskTitle, matchType, chosen);
    if (options.json) {
      console.log(formatOutput({
        success: true,
        action: 'ai-link',
        taskId: resolvedTaskId,
        linked: result.linked,
        matchedHumanTasks: result.matchedHumanTasks,
        changed: result.changed,
        ...(result.warnings.length > 0 ? { warning: result.warnings.join(' ') } : {}),
        ...(result.dayWritten ? { warnings: [result.dayWritten] } : {}),
      }, true));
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
    if (result.dayWritten) lines.push(`Warning: ${result.dayWritten.message}`);
    console.log(lines.join('\n'));
  } catch (err) {
    failCommand(err, { json: options.json });
  }
}
