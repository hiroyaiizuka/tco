import type { ServiceContainer } from '../cli.js';
import { formatDate, resolveDate } from '../utils/date.js';
import { formatOutput } from '../utils/output.js';
import { isValidTaskId } from '../utils/security.js';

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
    if (!isValidTaskId(taskId)) {
      throw new Error(`Invalid taskId format: "${taskId}". Expected "tc-task-<id>".`);
    }
    const dateKey = options.date ? resolveDate(options.date) : formatDate(now);
    const result = await services.taskRestoreService.restore(taskId, dateKey, now);

    if (options.json) {
      console.log(formatOutput({
        success: true,
        action: 'restore',
        taskId: result.taskId,
        date: result.date,
        restored: result.restored,
      }, true));
    } else if (result.restored.deletedInstances + result.restored.hiddenRoutines === 0) {
      console.log(`Nothing to restore: ${taskId} is not deleted on ${result.date}`);
    } else {
      console.log(`Restored ${taskId} on ${result.date}`);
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
