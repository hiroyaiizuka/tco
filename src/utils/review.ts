import type { ExecutionReview } from '../types/index.js';
import { parseLevel } from './number.js';

/** The `--comment` / `--focus` / `--energy` flags of `tco stop` and `tco review`, as typed. */
export interface ReviewFlags {
  comment?: string;
  focus?: string;
  energy?: string;
}

/** The flags given, checked; the comment is trimmed as the plugin trims it. */
export function parseReviewFlags(flags: ReviewFlags): ExecutionReview {
  const review: ExecutionReview = {};
  if (flags.comment !== undefined) review.executionComment = flags.comment.trim();
  if (flags.focus !== undefined) review.focusLevel = parseLevel(flags.focus, '--focus');
  if (flags.energy !== undefined) review.energyLevel = parseLevel(flags.energy, '--energy');
  return review;
}

export function hasReview(review: ExecutionReview): boolean {
  return review.executionComment !== undefined || review.focusLevel !== undefined || review.energyLevel !== undefined;
}
