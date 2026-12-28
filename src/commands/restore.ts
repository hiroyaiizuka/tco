import type { ServiceContainer } from '../cli.js';
import { resolveTaskSelector } from '../services/taskSelector.js';
import { formatDate, resolveDate } from '../utils/date.js';
import { formatOutput } from '../utils/output.js';
import { failCommand } from '../utils/tcoError.js';

interface RestoreOptions {
  json: boolean;
  date?: string;
}

export async function restoreCommand(
  services: ServiceContainer,
  taskId: string,
  options: RestoreOptions = { json: false },
  now: Date = new Date(),
): Promise<void> {
  try {
    const dateKey = options.date ? resolveDate(options.date) : formatDate(now);
    const { taskId: resolvedTaskId } = await resolveTaskSelector(services, taskId, {
      dateKey,
      explicitDate: options.date !== undefined,
      scope: 'task',
      now,
    });
    const result = await services.taskRestoreService.restore(resolvedTaskId, dateKey, now, services.executionLogService);

    if (options.json) {
      console.log(formatOutput({
        success: true,
        action: 'restore',
        taskId: result.taskId,
        date: result.date,
        restored: result.restored,
      }, true));
    } else if (result.restored.deletedInstances + result.restored.hiddenRoutines === 0) {
      console.log(`Nothing to restore: ${resolvedTaskId} is not deleted on ${result.date}`);
    } else {
      console.log(`Restored ${resolvedTaskId} on ${result.date}`);
    }
  } catch (err) {
    failCommand(err, { json: options.json });
  }
}
