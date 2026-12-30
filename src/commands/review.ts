import type { ServiceContainer } from '../cli.js';
import { resolveTaskSelector } from '../services/taskSelector.js';
import { formatDate, resolveDate } from '../utils/date.js';
import { formatOutput } from '../utils/output.js';
import { parseReviewFlags, type ReviewFlags } from '../utils/review.js';
import { isValidTaskId } from '../utils/security.js';
import { failCommand, TcoError } from '../utils/tcoError.js';

interface ReviewOptions extends ReviewFlags {
  json: boolean;
  date?: string;
  instance?: string;
}

export async function reviewCommand(
  services: ServiceContainer,
  taskId: string,
  options: ReviewOptions = { json: false },
  now: Date = new Date(),
): Promise<void> {
  try {
    const review = parseReviewFlags(options);
    const dateKey = options.date ? resolveDate(options.date) : formatDate(now);
    const { taskId: resolvedTaskId, timers } = await resolveTaskSelector(services, taskId, {
      dateKey,
      explicitDate: options.date !== undefined,
      scope: 'task',
      now,
    });
    const other = timers?.find(timer => timer.taskId && isValidTaskId(timer.taskId) && timer.taskId !== resolvedTaskId);
    if (other) {
      throw new TcoError('conflict', `The running timer of ${other.taskId} points at ${other.taskPath}, now a different task. No review was saved. Check "tco log ${dateKey}" and specify the intended taskId.`);
    }
    const result = await services.commentService.review(resolvedTaskId, dateKey, review, now, options.instance);

    if (options.json) {
      const { warnings, ...rest } = result;
      console.log(formatOutput({
        success: true,
        action: 'review',
        ...rest,
        ...(warnings.length > 0 ? { warnings } : {}),
      }, true));
    } else {
      const levels = `focus ${result.focusLevel ?? '-'}, energy ${result.energyLevel ?? '-'}`;
      const lines = [
        `Reviewed ${resolvedTaskId} on ${result.date} (${levels})`,
        ...result.warnings.map(warning => `Warning: ${warning.message}`),
      ];
      console.log(lines.join('\n'));
    }
  } catch (err) {
    failCommand(err, { json: options.json });
  }
}
