import type { ServiceContainer } from '../cli.js';
import { resolveTaskSelector } from '../services/taskSelector.js';
import { formatOutput } from '../utils/output.js';
import { failCommand } from '../utils/tcoError.js';

/** Remove an AI task's link to a human task (its whole obsidian_sync); a task without one is left as it is. */
export async function aiUnlinkCommand(
  services: ServiceContainer,
  taskId: string,
  options: { json: boolean } = { json: false },
  now: Date = new Date(),
): Promise<void> {
  try {
    const { taskId: resolvedTaskId, chosen } = await resolveTaskSelector(services, taskId, { scope: 'task', changesTask: true, now });
    const result = await services.aiLinkService.unlink(resolvedTaskId, chosen);
    if (options.json) {
      console.log(formatOutput({
        success: true, action: 'ai-unlink', taskId: resolvedTaskId, linked: null, matchedHumanTasks: [], changed: result.changed,
        ...(result.warnings.length > 0 ? { warning: result.warnings.join(' ') } : {}),
        ...(result.dayWritten ? { warnings: [result.dayWritten] } : {}),
      }, true));
    } else if (!result.changed) {
      console.log(`${result.title} has no link to a human task (obsidian_sync); nothing to change.`);
    } else {
      console.log([
        result.previous
          ? `Unlinked ${result.title} from the human task "${result.previous.taskTitle}".`
          : `Removed ${result.title}'s obsidian_sync, which the plugin could not read as a link.`,
        ...[...result.warnings, ...(result.dayWritten ? [result.dayWritten.message] : [])].map(warning => `Warning: ${warning}`),
      ].join('\n'));
    }
  } catch (err) {
    failCommand(err, { json: options.json });
  }
}
