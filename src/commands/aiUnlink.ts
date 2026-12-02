import type { ServiceContainer } from '../cli.js';
import { formatOutput } from '../utils/output.js';
import { aiLinkOutput, checkTaskId, failAiLink } from './aiLink.js';

/** Remove an AI task's link to a human task (its whole obsidian_sync); a task without one is left as it is. */
export async function aiUnlinkCommand(
  services: ServiceContainer,
  taskId: string,
  options: { json: boolean } = { json: false },
): Promise<void> {
  try {
    checkTaskId(taskId);
    const result = await services.aiLinkService.unlink(taskId);
    if (options.json) {
      console.log(formatOutput(aiLinkOutput('ai-unlink', result), true));
    } else if (!result.changed) {
      console.log(`${result.title} has no link to a human task (obsidian_sync); nothing to change.`);
    } else {
      console.log(result.previous
        ? `Unlinked ${result.title} from the human task "${result.previous.taskTitle}".`
        : `Removed ${result.title}'s obsidian_sync, which the plugin could not read as a link.`);
    }
  } catch (err) {
    failAiLink(err, options.json);
  }
}
