import type { ServiceContainer } from '../cli.js';
import { formatDate, resolveDate } from '../utils/date.js';
import { formatOutput } from '../utils/output.js';
import { isValidTaskId } from '../utils/security.js';

interface ResetOptions {
  json: boolean;
  date?: string;
  instance?: string;
}

export async function resetCommand(
  services: ServiceContainer,
  taskId: string,
  options: ResetOptions = { json: false },
  now: Date = new Date(),
): Promise<void> {
  try {
    if (!isValidTaskId(taskId)) {
      throw new Error(`Invalid taskId format: "${taskId}". Expected "tc-task-<id>".`);
    }
    const dateKey = options.date ? resolveDate(options.date) : formatDate(now);
    const result = await services.taskResetService.reset(taskId, dateKey, now, options.instance);

    if (options.json) {
      console.log(formatOutput({
        success: true,
        action: 'reset',
        taskId: result.taskId,
        instanceId: result.instanceId,
        date: result.date,
        was: result.was,
        resetInstances: result.resetInstances,
      }, true));
    } else if (result.resetInstances.length === 0) {
      console.log(`Nothing to reset: ${taskId} is idle on ${result.date}`);
    } else {
      const what = result.resetInstances.map(instance => instance.was).join(' and ');
      console.log(`Reset ${taskId} to idle on ${result.date} (was ${what})`);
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
