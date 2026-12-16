import type { ServiceContainer } from '../cli.js';
import { extractErrorWarnings } from '../services/aiControlExchange.js';
import { parseTaskSelector, resolveTaskSelector } from '../services/taskSelector.js';
import { formatOutput } from '../utils/output.js';
import { classifyError, failCommand } from '../utils/tcoError.js';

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
    const { taskId: resolvedTaskId } = await resolveTaskSelector(services, taskId, {
      scope: 'task',
      changesTask: true,
      pluginInstead: 'Press ▶ on the note you mean in Obsidian.',
      now,
    });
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
        ...(result.warnings && result.warnings.length > 0 ? { warnings: result.warnings } : {}),
      }, true));
      return;
    }

    const runSuffix = result.runId ? ` (run ${result.runId})` : '';
    const lines = [
      result.alreadyRunning
        ? `${result.title} is already running${runSuffix}.`
        : result.queued
          ? `Queued AI task ${result.title}${runSuffix}.`
          : `Started AI task ${result.title}${runSuffix}.`,
      ...(result.warnings ?? []).map(warning => `Warning: ${warning}`),
    ];
    console.log(lines.join('\n'));
  } catch (err) {
    const warnings = extractErrorWarnings(err);
    const humanMessage = warnings.length > 0
      ? [`Error: ${classifyError(err).message}`, ...warnings.map(warning => `Warning: ${warning}`)].join('\n')
      : undefined;
    failCommand(err, { json: options.json, humanMessage });
  }
}
