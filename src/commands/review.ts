import type { ServiceContainer } from '../cli.js';
import { resolveTaskSelector } from '../services/taskSelector.js';
import { formatDate, resolveDate } from '../utils/date.js';
import { formatOutput } from '../utils/output.js';
import { parseReviewFlags, type ReviewFlags } from '../utils/review.js';
import { failCommand } from '../utils/tcoError.js';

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
    const { taskId: resolvedTaskId } = await resolveTaskSelector(services, taskId, {
      dateKey,
      explicitDate: options.date !== undefined,
      scope: 'task',
      now,
    });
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
