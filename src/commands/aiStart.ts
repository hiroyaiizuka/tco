import type { ServiceContainer } from '../cli.js';
import { parseTaskSelector, resolveTaskSelector } from '../services/taskSelector.js';
import { formatOutput } from '../utils/output.js';
import { failCommand } from '../utils/tcoError.js';

export interface AiStartOptions {
  json: boolean;
}

/** Start an AI task immediately in the running Obsidian via obsidian://taskchute?op=start-ai. */
export async function aiStartCommand(
  services: ServiceContainer,
  taskId: string,
  options: AiStartOptions = { json: false },
  now: Date = new Date(),
): Promise<void> {
  try {
    parseTaskSelector(taskId);
    const { taskId: resolvedTaskId } = await resolveTaskSelector(services, taskId, { scope: 'task', now });
    const result = await services.aiControlService.start(resolvedTaskId);

    if (options.json) {
      console.log(formatOutput({
        success: true,
        action: 'ai-start',
        requestId: result.requestId,
        taskId: result.taskId,
        title: result.title,
        filePath: result.filePath,
        runId: result.runId,
        status: result.status,
        alreadyRunning: result.alreadyRunning,
        queued: result.queued,
        reason: result.reason,
        runs: result.runs,
        handledAt: result.handledAt,
      }, true));
      return;
    }

    const runSuffix = result.runId ? ` (run ${result.runId})` : '';
    if (result.alreadyRunning) {
      console.log(`${result.title} is already running${runSuffix}.`);
    } else if (result.queued) {
      console.log(`Queued AI task ${result.title}${runSuffix}.`);
    } else {
      console.log(`Started AI task ${result.title}${runSuffix}.`);
    }
  } catch (err) {
    failCommand(err, { json: options.json });
  }
}
