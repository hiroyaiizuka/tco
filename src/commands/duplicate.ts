import type { ServiceContainer } from '../cli.js';
import { formatDate, resolveDate } from '../utils/date.js';
import { formatOutput } from '../utils/output.js';
import { isValidTaskId } from '../utils/security.js';

interface DuplicateOptions {
  json: boolean;
  date?: string;
  time?: string;
  slot?: string;
}

export async function duplicateCommand(
  services: ServiceContainer,
  taskId: string,
  options: DuplicateOptions = { json: false },
  now: Date = new Date(),
): Promise<void> {
  try {
    if (!isValidTaskId(taskId)) {
      throw new Error(`Invalid taskId format: "${taskId}". Expected "tc-task-<id>".`);
    }
    const dateKey = options.date ? resolveDate(options.date) : formatDate(now);
    const result = await services.taskDuplicateService.duplicate(taskId, dateKey, now, {
      time: options.time,
      slot: options.slot,
    });

    if (options.json) {
      console.log(formatOutput({
        success: true,
        action: 'duplicate',
        taskId: result.taskId,
        title: result.title,
        instanceId: result.instanceId,
        sourceInstanceId: result.sourceInstanceId,
        date: result.date,
        slotKey: result.slotKey,
        scheduledTime: result.scheduledTime,
      }, true));
    } else {
      console.log(`Duplicated ${result.title} on ${result.date}: ${result.instanceId}`);
      if (result.date === formatDate(now)) console.log(`Start it with: tco start ${taskId} --instance ${result.instanceId}`);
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
