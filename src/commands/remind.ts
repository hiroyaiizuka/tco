import type { ServiceContainer } from '../cli.js';
import { normalizeReminderTime } from '../services/FrontmatterService.js';
import type { TargetDateWarning } from '../services/taskCreatedDay.js';
import { parseTaskSelector, resolveTaskSelector } from '../services/taskSelector.js';
import { formatOutput } from '../utils/output.js';
import { failCommand, TcoError } from '../utils/tcoError.js';

interface RemindOptions {
  json: boolean;
  time?: string;
  clear: boolean;
}

const warningsOf = (dayWritten?: TargetDateWarning): { warnings?: TargetDateWarning[] } => (dayWritten ? { warnings: [dayWritten] } : {});
const withWarning = (line: string, dayWritten?: TargetDateWarning): string => (dayWritten ? `${line}\nWarning: ${dayWritten.message}` : line);

export async function remindCommand(
  services: ServiceContainer,
  taskId: string,
  options: RemindOptions = { json: false, clear: false },
  now: Date = new Date(),
): Promise<void> {
  try {
    parseTaskSelector(taskId);

    if (!options.time && !options.clear) {
      throw new TcoError('invalid_argument', 'Specify --time <HH:mm> to set or --clear to remove a reminder.');
    }

    const { taskId: resolvedTaskId, chosen } = await resolveTaskSelector(services, taskId, { scope: 'task', changesTask: true, now });
    const task = chosen ?? await services.taskMutationService.findTaskByTaskId(resolvedTaskId);
    if (!task) {
      throw new TcoError('not_found', `Task not found: ${resolvedTaskId}`);
    }

    if (options.clear) {
      const dayWritten = await services.frontmatterService.updateFrontmatter(task.filePath, {
        reminder_time: undefined,
      }, task.read);

      if (options.json) {
        console.log(formatOutput({ success: true, taskId: resolvedTaskId, action: 'clear_reminder', filePath: task.filePath, ...warningsOf(dayWritten) }, true));
      } else {
        console.log(withWarning(`Cleared reminder for task ${resolvedTaskId}`, dayWritten));
      }
      return;
    }

    // Validate and normalize time
    const normalized = normalizeReminderTime(options.time);
    if (!normalized) {
      throw new TcoError('invalid_argument', `Invalid time format: "${options.time}". Use HH:mm.`);
    }

    const dayWritten = await services.frontmatterService.updateFrontmatter(task.filePath, {
      reminder_time: normalized,
    }, task.read);

    if (options.json) {
      console.log(formatOutput({
        success: true,
        taskId: resolvedTaskId,
        action: 'set_reminder',
        reminderTime: normalized,
        filePath: task.filePath,
        ...warningsOf(dayWritten),
      }, true));
    } else {
      console.log(withWarning(`Set reminder for task ${resolvedTaskId} at ${normalized}`, dayWritten));
    }
  } catch (err) {
    failCommand(err, { json: options.json });
  }
}
