import type { ServiceContainer } from '../cli.js';
import { extractErrorWarnings } from '../services/aiControlExchange.js';
import { validateRunId } from '../services/aiControlProtocol.js';
import { parseTaskSelector, resolveTaskSelector } from '../services/taskSelector.js';
import { formatOutput } from '../utils/output.js';
import { classifyError, failCommand, UsageError } from '../utils/tcoError.js';

export interface AiStopCommandOptions {
  json: boolean;
  run?: string;
  timer?: boolean;
  help?: string;
}

/** The plugin finds the note of a taskId, and the timer --timer stops, by itself: only a runId names one run. */
const BY_RUN = 'If you know the runId, "tco ai stop --run <runId>" stops that AI run alone; leave out --timer, which goes by the taskId even then. ' +
  'If you do not, stop it in Obsidian.';

/** Stop an AI task's AI run (or its timer + AI run with --timer) via obsidian://taskchute. */
export async function aiStopCommand(
  services: ServiceContainer,
  taskId: string | undefined,
  options: AiStopCommandOptions = { json: false },
  now: Date = new Date(),
): Promise<void> {
  try {
    const hasTask = taskId !== undefined;
    const hasRun = options.run !== undefined;
    if (hasTask === hasRun) {
      throw new UsageError(
        hasTask
          ? 'Specify either <taskId> or --run <runId>, not both.'
          : 'Specify either <taskId> or --run <runId>.',
      );
    }

    if (taskId !== undefined) parseTaskSelector(taskId);
    const validatedRunId = options.run !== undefined ? validateRunId(options.run) : undefined;
    const resolvedTaskId = taskId !== undefined
      ? (await resolveTaskSelector(services, taskId, { scope: 'task', changesTask: true, pluginInstead: BY_RUN, now })).taskId
      : undefined;

    const result = await services.aiControlService.stop({
      taskId: resolvedTaskId,
      runId: validatedRunId,
      timer: options.timer ?? false,
    });

    if (options.json) {
      console.log(formatOutput({
        success: true,
        action: 'ai-stop',
        op: result.op,
        requestId: result.requestId,
        taskId: result.taskId,
        runId: result.runId,
        timer: result.timer,
        alreadyStopped: result.alreadyStopped,
        reason: result.reason,
        runs: result.runs,
        timers: result.timers,
        handledAt: result.handledAt,
        ...(result.warnings && result.warnings.length > 0 ? { warnings: result.warnings } : {}),
      }, true));
      return;
    }

    const label = result.taskId ?? result.runId ?? 'AI task';
    const lines = [
      result.alreadyStopped
        ? `${label} was not running.`
        : result.timer
          ? `Stopped timer and AI run for ${label}.`
          : `Stopped AI run for ${label}.`,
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
