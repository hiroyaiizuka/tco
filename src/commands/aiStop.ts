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

const BY_RUN = 'If you know the runId, "tco ai stop --run <runId>" stops that AI run alone, but in a goal or project session it also ends every timer of its note. ' +
  'Leave out --timer when notes share a taskId. ' +
  'If you do not know the runId, stop it in Obsidian.';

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
    const run = result.runs[0];
    const alreadyStoppedMessage = hasRun && result.timer && run?.status === 'stopping' && run.cliEndedAt == null
      ? `Run ${run.runId} is stopping. No need to resend the stop request. The AI may still be running.`
      : `${label} was not running.`;
    const lines = [
      result.alreadyStopped
        ? alreadyStoppedMessage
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
