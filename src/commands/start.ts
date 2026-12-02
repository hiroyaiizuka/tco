import type { ServiceContainer } from '../cli.js';
import { formatDate, resolveDate } from '../utils/date.js';
import { formatOutput } from '../utils/output.js';
import { isValidTaskId } from '../utils/security.js';

interface StartOptions {
  json: boolean;
  date?: string;
  instance?: string;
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
    const result = await services.taskExecutionService.start(taskId, boardDate, now, options.instance);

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
      }, true));
    } else if (result.alreadyRunning) {
      console.log(`Already running: ${result.title} (since ${result.startTime.slice(0, 5)} on ${result.date})`);
    } else {
      console.log(`Started ${result.title} at ${result.startTime.slice(0, 5)}`);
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
