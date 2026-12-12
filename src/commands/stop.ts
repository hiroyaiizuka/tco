import type { ServiceContainer } from '../cli.js';
import { formatDate, resolveDate } from '../utils/date.js';
import { formatOutput } from '../utils/output.js';
import { isValidTaskId } from '../utils/security.js';
import { AI_TASK_STOP_WARNING } from '../utils/aiTask.js';
import { parseReviewFlags, type ReviewFlags } from '../utils/review.js';

interface StopOptions extends ReviewFlags {
  json: boolean;
  date?: string;
  instance?: string;
}

export async function stopCommand(
  services: ServiceContainer,
  taskId: string,
  options: StopOptions = { json: false },
  now: Date = new Date(),
): Promise<void> {
  try {
    if (!isValidTaskId(taskId)) {
      throw new Error(`Invalid taskId format: "${taskId}". Expected "tc-task-<id>".`);
    }
    const review = parseReviewFlags(options);
    const boardDate = options.date ? resolveDate(options.date) : formatDate(now);
    const result = await services.taskExecutionService.stop(taskId, boardDate, now, review, options.instance);

    if (options.json) {
      console.log(formatOutput({
        success: true,
        action: 'stop',
        taskId: result.taskId,
        title: result.title,
        instanceId: result.instanceId,
        date: result.date,
        startTime: result.startTime,
        stopTime: result.stopTime,
        durationSec: result.durationSec,
        actualMinutes: result.actualMinutes,
        executionComment: result.executionComment ?? null,
        focusLevel: result.focusLevel ?? null,
        energyLevel: result.energyLevel ?? null,
        ...(result.isAiTask ? { warning: AI_TASK_STOP_WARNING } : {}),
        ...(result.warnings.length > 0 ? { warnings: result.warnings } : {}),
      }, true));
    } else {
      const lines = [`Stopped ${result.title} at ${result.stopTime.slice(0, 5)} (${result.actualMinutes} min)`];
      if (result.isAiTask) lines.push(`Warning: ${AI_TASK_STOP_WARNING}`);
      for (const warning of result.warnings) lines.push(`Warning: ${warning.message}`);
      console.log(lines.join('\n'));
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
