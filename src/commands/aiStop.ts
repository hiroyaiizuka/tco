import type { ServiceContainer } from '../cli.js';
import { validateRunId } from '../services/aiControlProtocol.js';
import { parseTaskSelector, resolveTaskSelector } from '../services/taskSelector.js';
import { formatOutput } from '../utils/output.js';
import { failCommand, UsageError } from '../utils/tcoError.js';

export interface AiStopCommandOptions {
  json: boolean;
  run?: string;
  timer?: boolean;
  help?: string;
}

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
      ? (await resolveTaskSelector(services, taskId, { scope: 'task', now })).taskId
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
      }, true));
      return;
    }

    const label = result.taskId ?? result.runId ?? 'AI task';
    if (result.alreadyStopped) {
      console.log(`${label} was not running.`);
    } else if (result.timer) {
      console.log(`Stopped timer and AI run for ${label}.`);
    } else {
      console.log(`Stopped AI run for ${label}.`);
    }
  } catch (err) {
    failCommand(err, { json: options.json, help: options.help });
  }
}
