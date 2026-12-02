import type { ServiceContainer } from '../cli.js';
import { formatOutput } from '../utils/output.js';
import { isValidTaskId } from '../utils/security.js';

/** Remove an AI task's link to a human task (its whole obsidian_sync); a task without one is left as it is. */
export async function aiUnlinkCommand(
  services: ServiceContainer,
  taskId: string,
  options: { json: boolean } = { json: false },
): Promise<void> {
  try {
    if (!isValidTaskId(taskId)) {
      throw new Error(`Invalid taskId format: "${taskId}". Expected "tc-task-<id>".`);
    }
    const result = await services.aiLinkService.unlink(taskId);
    if (options.json) {
      console.log(formatOutput({
        success: true, action: 'ai-unlink', taskId, linked: null, matchedHumanTasks: [], changed: result.changed,
        ...(result.warnings.length > 0 ? { warning: result.warnings.join(' ') } : {}),
      }, true));
    } else if (!result.changed) {
      console.log(`${result.title} has no link to a human task (obsidian_sync); nothing to change.`);
    } else {
      console.log([
        result.previous
          ? `Unlinked ${result.title} from the human task "${result.previous.taskTitle}".`
          : `Removed ${result.title}'s obsidian_sync, which the plugin could not read as a link.`,
        ...result.warnings.map(warning => `Warning: ${warning}`),
      ].join('\n'));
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
