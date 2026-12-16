import type { ServiceContainer } from '../cli.js';
import { normalizeReminderTime } from '../services/FrontmatterService.js';
import { parseTaskSelector, resolveTaskSelector } from '../services/taskSelector.js';
import { formatOutput } from '../utils/output.js';
import { AI_SCHEDULE_NOTE, AI_SCHEDULE_ROUTINE_WARNING } from '../utils/aiTask.js';
import { failCommand, TcoError } from '../utils/tcoError.js';

interface AiScheduleOptions {
  json: boolean;
  at?: string;
}

/** Put an AI task on today at --at (default: now) for the plugin's automatic run; tco starts nothing. */
export async function aiScheduleCommand(
  services: ServiceContainer,
  taskId: string,
  options: AiScheduleOptions = { json: false },
  now: Date = new Date(),
): Promise<void> {
  try {
    parseTaskSelector(taskId);
    const time = options.at === undefined ? undefined : normalizeReminderTime(options.at);
    if (options.at !== undefined && !time) {
      throw new TcoError('invalid_argument', `Invalid time format: "${options.at}". Use HH:mm (0-23 hours, 0-59 minutes).`);
    }
    const { taskId: resolvedTaskId, chosen } = await resolveTaskSelector(services, taskId, { scope: 'task', changesTask: true, now });
    const result = await services.aiScheduleService.schedule(resolvedTaskId, time, now, chosen);

    if (options.json) {
      console.log(formatOutput({
        success: true,
        action: 'ai-schedule',
        taskId: result.taskId,
        date: result.date,
        scheduledTime: result.scheduledTime,
        changed: result.changed,
        note: AI_SCHEDULE_NOTE,
        ...(result.routine ? { warning: AI_SCHEDULE_ROUTINE_WARNING } : {}),
      }, true));
    } else {
      const line = result.changed
        ? `Scheduled ${result.title} for today (${result.date}) at ${result.scheduledTime}.`
        : `${result.title} is already scheduled for today (${result.date}) at ${result.scheduledTime}.`;
      const routine = result.routine ? `\nWarning: ${AI_SCHEDULE_ROUTINE_WARNING}` : '';
      console.log(`${line}${routine}\n${AI_SCHEDULE_NOTE}`);
    }
  } catch (err) {
    failCommand(err, { json: options.json });
  }
}
