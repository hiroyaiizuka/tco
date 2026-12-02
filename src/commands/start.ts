import type { ServiceContainer } from '../cli.js';
import { formatDate, resolveDate } from '../utils/date.js';
import { formatOutput } from '../utils/output.js';
import { isValidTaskId } from '../utils/security.js';
import { AI_TASK_START_WARNING, AiTaskStartRefused } from '../utils/aiTask.js';

interface StartOptions {
  json: boolean;
  date?: string;
  instance?: string;
  timerOnly?: boolean;
}

export async function startCommand(
  services: ServiceContainer,
  taskId: string,
  options: StartOptions = { json: false },
  now: Date = new Date(),
): Promise<void> {
  try {
    if (!isValidTaskId(taskId)) {
      throw new Error(`Invalid taskId format: "${taskId}". Expected "tc-task-<id>".`);
    }
    const boardDate = options.date ? resolveDate(options.date) : formatDate(now);
    const result = await services.taskExecutionService.start(taskId, boardDate, now, options.instance, options.timerOnly === true);
    // Only an AI task's timer started now changes the output: --timer-only is what let it start.
    const timerOnlyStart = result.isAiTask && !result.alreadyRunning;
    const aiNote = timerOnlyStart ? { timerOnly: true, warning: AI_TASK_START_WARNING } : {};

    if (options.json) {
      console.log(formatOutput({
        success: true,
        action: 'start',
        taskId: result.taskId,
        title: result.title,
        instanceId: result.instanceId,
        date: result.date,
        startTime: result.startTime,
        slotKey: result.slotKey,
        alreadyRunning: result.alreadyRunning,
        ...aiNote,
      }, true));
    } else {
      const line = result.alreadyRunning
        ? `Already running: ${result.title} (since ${result.startTime.slice(0, 5)} on ${result.date})`
        : `Started ${result.title} at ${result.startTime.slice(0, 5)}`;
      console.log(timerOnlyStart ? `${line}\nWarning: ${AI_TASK_START_WARNING}` : line);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (options.json) {
      const ai = err instanceof AiTaskStartRefused ? { reason: err.reason, isAiTask: true } : {};
      console.log(formatOutput({ success: false, error: msg, ...ai }, true));
    } else {
      console.error(`Error: ${msg}`);
    }
    process.exit(1);
  }
}
