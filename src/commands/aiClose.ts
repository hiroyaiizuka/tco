import type { ServiceContainer } from '../cli.js';
import { extractErrorWarnings } from '../services/aiControlExchange.js';
import { AI_REQUEST_SCOPES, validateRunId, type AiRequestScope } from '../services/aiControlProtocol.js';
import { parseTaskSelector, resolveTaskSelector } from '../services/taskSelector.js';
import { formatOutput } from '../utils/output.js';
import { classifyError, failCommand, UsageError } from '../utils/tcoError.js';

export interface AiCloseCommandOptions {
  json: boolean;
  run?: string;
  scope?: string;
  help?: string;
}

const BY_RUN = 'If you know the runId, "tco ai close --run <runId>" closes that tab alone. If you do not, close it in Obsidian.';

/** Close finished AI run tabs in Obsidian via obsidian://taskchute?op=close-ai-tabs. */
export async function aiCloseCommand(
  services: ServiceContainer,
  taskId: string | undefined,
  options: AiCloseCommandOptions = { json: false },
  now: Date = new Date(),
): Promise<void> {
  try {
    if (taskId !== undefined && options.run !== undefined) {
      throw new UsageError('Specify at most one of <taskId> or --run <runId>, not both.');
    }

    const rawScope = options.scope ?? 'task';
    const scope = AI_REQUEST_SCOPES.find(candidate => candidate === rawScope) as AiRequestScope | undefined;
    if (!scope) {
      throw new UsageError(`Invalid --scope: "${rawScope}". Use ${AI_REQUEST_SCOPES.join(' or ')}.`);
    }

    if (taskId !== undefined) parseTaskSelector(taskId);
    const validatedRunId = options.run !== undefined ? validateRunId(options.run) : undefined;
    const resolvedTaskId = taskId !== undefined
      ? (await resolveTaskSelector(services, taskId, { scope: 'task', changesTask: true, pluginInstead: BY_RUN, now })).taskId
      : undefined;

    const result = await services.aiControlService.close({
      taskId: resolvedTaskId,
      runId: validatedRunId,
      scope,
    });

    if (options.json) {
      console.log(formatOutput({
        success: true,
        action: 'ai-close',
        scope: result.scope,
        requestId: result.requestId,
        taskId: result.taskId,
        runId: result.runId,
        closedCount: result.closedCount,
        runs: result.runs,
        handledAt: result.handledAt,
        ...(result.warnings && result.warnings.length > 0 ? { warnings: result.warnings } : {}),
      }, true));
      return;
    }

    const lines = [
      result.closedCount === 0
        ? 'No finished AI tabs to close.'
        : `Closed ${result.closedCount} AI tab${result.closedCount === 1 ? '' : 's'}.`,
      ...(result.warnings ?? []).map(warning => `Warning: ${warning}`),
    ];
    console.log(lines.join('\n'));
  } catch (err) {
    const warnings = extractErrorWarnings(err);
    const humanMessage = warnings.length > 0
      ? [`Error: ${classifyError(err).message}`, ...warnings.map(warning => `Warning: ${warning}`)].join('\n')
      : undefined;
    failCommand(err, { json: options.json, help: options.help, humanMessage });
  }
}
