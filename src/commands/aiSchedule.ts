import type { ServiceContainer } from '../cli.js';
import { normalizeReminderTime } from '../services/FrontmatterService.js';
import { formatOutput } from '../utils/output.js';
import { isValidTaskId } from '../utils/security.js';
import { AI_SCHEDULE_NOTE, AI_SCHEDULE_ROUTINE_WARNING } from '../utils/aiTask.js';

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
    if (!isValidTaskId(taskId)) {
      throw new Error(`Invalid taskId format: "${taskId}". Expected "tc-task-<id>".`);
    }
    const time = options.at === undefined ? undefined : normalizeReminderTime(options.at);
    if (options.at !== undefined && !time) {
      throw new Error(`Invalid time format: "${options.at}". Use HH:mm (0-23 hours, 0-59 minutes).`);
    }
    const result = await services.aiScheduleService.schedule(taskId, time, now);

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
    const msg = err instanceof Error ? err.message : String(err);
    if (options.json) {
      console.log(formatOutput({ success: false, error: msg }, true));
    } else {
      console.error(`Error: ${msg}`);
    }
    process.exit(1);
  }
}
