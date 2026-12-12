import type { ServiceContainer } from '../cli.js';
import { commentView } from '../utils/dayComments.js';
import { formatDate, resolveDate } from '../utils/date.js';
import { formatOutput } from '../utils/output.js';
import { isValidTaskId } from '../utils/security.js';

interface CommentOptions {
  json: boolean;
  date?: string;
  /** The day's comment; no taskId then. */
  day?: string;
  /** The running duplicate to comment on (default: the task's own timer). */
  instance?: string;
}

/**
 * `tco comment <taskId> <text...>`: a comment on a running task, on the day its timer runs;
 * words left unquoted are joined with spaces.
 * `tco comment --day <text>`: the day's comment, on the day it is sent unless --date says otherwise.
 */
export async function commentCommand(
  services: ServiceContainer,
  taskId: string | undefined,
  words: string[],
  options: CommentOptions = { json: false },
  now: Date = new Date(),
): Promise<void> {
  try {
    const dateKey = options.date ? resolveDate(options.date) : formatDate(now);
    let result;
    if (options.day !== undefined) {
      if (taskId !== undefined) throw new Error('Pass either <taskId> <text> or --day <text>, not both. Quote a --day comment that has spaces.');
      if (options.instance !== undefined) throw new Error('--instance names a running task; a --day comment has none.');
      result = await services.commentService.commentOnDay(dateKey, options.day, now);
    } else {
      if (taskId === undefined || words.length === 0) {
        throw new Error('Usage: tco comment <taskId> <text>, or tco comment --day <text>.');
      }
      if (!isValidTaskId(taskId)) {
        throw new Error(`Invalid taskId format: "${taskId}". Expected "tc-task-<id>".`);
      }
      result = await services.commentService.commentOnRunning(taskId, dateKey, words.join(' '), now, options.instance);
    }

    if (options.json) {
      console.log(formatOutput({
        success: true,
        action: 'comment',
        ...(result.taskId ? { taskId: result.taskId, instanceId: result.instanceId } : {}),
        date: result.date,
        comment: commentView(result.comment),
        ...(result.warnings.length > 0 ? { warnings: result.warnings } : {}),
      }, true));
    } else {
      const lines = [
        result.taskId
          ? `Commented on ${result.taskId} (${result.date})`
          : `Added a comment for ${result.date}`,
        ...result.warnings.map(warning => `Warning: ${warning.message}`),
      ];
      console.log(lines.join('\n'));
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (options.json) {
      console.log(formatOutput({ success: false, error: msg }, true));
    } else {
      console.error(`Error: ${msg}`);
    }
    process.exit(1);
  }
}
