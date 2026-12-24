import type { ServiceContainer } from '../cli.js';
import { resolveTaskSelector } from '../services/taskSelector.js';
import { resolveDate } from '../utils/date.js';
import { formatOutput } from '../utils/output.js';
import { failCommand } from '../utils/tcoError.js';

interface DeleteOptions {
  json: boolean;
  permanent: boolean;
  date?: string;
}

export async function deleteCommand(
  services: ServiceContainer,
  taskId: string,
  options: DeleteOptions = { json: false, permanent: false },
  now: Date = new Date(),
): Promise<void> {
  try {
    const dateKey = resolveDate(options.date, now);
    const { taskId: resolvedTaskId, chosen, runningDate } = await resolveTaskSelector(services, taskId, {
      dateKey,
      explicitDate: options.date !== undefined,
      scope: 'task',
      changesTask: true,
      now,
    });
    // `running` without a day is a timer of any day: past midnight, the one of the day before.
    const timersOfAnyDay = runningDate !== undefined && options.date === undefined;
    await services.taskMutationService.deleteTask(resolvedTaskId, dateKey, options.permanent, services, chosen, timersOfAnyDay);

    const deletionType = options.permanent ? 'permanent' : 'temporary';

    if (options.json) {
      console.log(formatOutput({
        success: true,
        taskId: resolvedTaskId,
        action: 'delete',
        deletionType,
        date: dateKey,
      }, true));
    } else {
      console.log(`Deleted task ${resolvedTaskId} (${deletionType}) for ${dateKey}`);
    }
  } catch (err) {
    failCommand(err, { json: options.json });
  }
}
