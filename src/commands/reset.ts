import type { ServiceContainer } from '../cli.js';
import { resolveTaskSelector } from '../services/taskSelector.js';
import { formatDate, resolveDate } from '../utils/date.js';
import { formatOutput } from '../utils/output.js';
import { failCommand } from '../utils/tcoError.js';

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
    const requestedDate = options.date ? resolveDate(options.date) : formatDate(now);
    const resolved = await resolveTaskSelector(services, taskId, {
      dateKey: requestedDate,
      explicitDate: options.date !== undefined,
      instanceId: options.instance,
      scope: 'running-row',
      now,
    });
    const dateKey = options.date ? requestedDate : (resolved.runningDate ?? requestedDate);
    const instanceId = options.instance ?? resolved.runningInstanceId;
    const result = await services.taskResetService.reset(resolved.taskId, dateKey, now, instanceId, resolved.runningDate !== undefined);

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
      console.log(`Nothing to reset: ${resolved.taskId} is idle on ${result.date}`);
    } else {
      const what = result.resetInstances.map(instance => instance.was).join(' and ');
      console.log(`Reset ${resolved.taskId} to idle on ${result.date} (was ${what})`);
    }
  } catch (err) {
    failCommand(err, { json: options.json });
  }
}
