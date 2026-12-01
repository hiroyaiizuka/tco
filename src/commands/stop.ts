import type { ServiceContainer } from '../cli.js';
import { formatDate, resolveDate } from '../utils/date.js';
import { formatOutput } from '../utils/output.js';
import { isValidTaskId } from '../utils/security.js';

interface StopOptions {
  json: boolean;
  date?: string;
}

export async function stopCommand(
  services: ServiceContainer,
  taskId: string,
  options: StopOptions = { json: false },
  now: Date = new Date(),
): Promise<void> {
  try {
    if (!isValidTaskId(taskId)) {
      throw new Error(`Invalid taskId format: "${taskId}". Expected "tc-task-<id>".`);
    }
    const boardDate = options.date ? resolveDate(options.date) : formatDate(now);
    const result = await services.taskExecutionService.stop(taskId, boardDate, now);

    if (options.json) {
      console.log(formatOutput({
        success: true,
        action: 'stop',
        taskId: result.taskId,
        instanceId: result.instanceId,
        date: result.date,
        startTime: result.startTime,
        stopTime: result.stopTime,
        durationSec: result.durationSec,
        actualMinutes: result.actualMinutes,
      }, true));
    } else {
      console.log(`Stopped ${result.taskTitle} at ${result.stopTime.slice(0, 5)} (${result.actualMinutes} min)`);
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
