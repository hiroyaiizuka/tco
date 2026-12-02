import type { ServiceContainer } from '../cli.js';
import { formatDate, resolveDate } from '../utils/date.js';
import { formatOutput } from '../utils/output.js';
import { isValidTaskId } from '../utils/security.js';
import { parseReviewFlags, type ReviewFlags } from '../utils/review.js';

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
    if (!isValidTaskId(taskId)) {
      throw new Error(`Invalid taskId format: "${taskId}". Expected "tc-task-<id>".`);
    }
    const review = parseReviewFlags(options);
    const dateKey = options.date ? resolveDate(options.date) : formatDate(now);
    const result = await services.commentService.review(taskId, dateKey, review, now, options.instance);

    if (options.json) {
      console.log(formatOutput({ success: true, action: 'review', ...result }, true));
    } else {
      const levels = `focus ${result.focusLevel ?? '-'}, energy ${result.energyLevel ?? '-'}`;
      console.log(`Reviewed ${taskId} on ${result.date} (${levels})`);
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
