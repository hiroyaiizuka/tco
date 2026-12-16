import type { ServiceContainer } from '../cli.js';
import { resolveTaskSelector } from '../services/taskSelector.js';
import { formatDate, resolveDate } from '../utils/date.js';
import { formatOutput } from '../utils/output.js';
import { failCommand } from '../utils/tcoError.js';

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
    const dateKey = options.date ? resolveDate(options.date) : formatDate(now);
    const { taskId: resolvedTaskId, runningDate, chosen } = await resolveTaskSelector(services, taskId, {
      dateKey,
      explicitDate: options.date !== undefined,
      scope: 'task',
      changesTask: true,
      now,
    });
    const result = await services.taskDuplicateService.duplicate(resolvedTaskId, dateKey, now, {
      time: options.time,
      slot: options.slot,
      // A title goes by the taskId, as it always has; only running was checked to be this note.
      filePath: runningDate !== undefined ? chosen?.filePath : undefined,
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
      if (result.date === formatDate(now)) console.log(`Start it with: tco start ${resolvedTaskId} --instance ${result.instanceId}`);
    }
  } catch (err) {
    failCommand(err, { json: options.json });
  }
}
