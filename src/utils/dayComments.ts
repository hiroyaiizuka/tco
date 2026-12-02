import { randomUUID } from 'node:crypto';
import type { DayComment } from '../types/index.js';
import { isFiniteNumber } from './number.js';

/**
 * The comments kept in a day of `YYYY-MM-state.json` (`days[dateKey].comments`),
 * read the way the plugin reads them (src/services/dayState/comments.ts).
 */

/** One stored comment, or null when the plugin would drop it (normalizeDayComment). */
export function normalizeDayComment(value: unknown): DayComment | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id || typeof raw.text !== 'string' || !isFiniteNumber(raw.at)) return null;
  const comment: DayComment = {
    id,
    at: raw.at,
    text: raw.text,
    updatedAt: isFiniteNumber(raw.updatedAt) ? raw.updatedAt : raw.at,
  };
  if (typeof raw.instanceId === 'string' && raw.instanceId.trim()) comment.instanceId = raw.instanceId;
  if (isFiniteNumber(raw.deletedAt)) comment.deletedAt = raw.deletedAt;
  return comment;
}

/** Every usable comment of a day; for a duplicated id the newer write wins (normalizeDayComments). */
export function normalizeDayComments(value: unknown): DayComment[] {
  if (!Array.isArray(value)) return [];
  const byId = new Map<string, DayComment>();
  for (const item of value) {
    const comment = normalizeDayComment(item);
    if (!comment) continue;
    const existing = byId.get(comment.id);
    if (!existing || comment.updatedAt > existing.updatedAt) byId.set(comment.id, comment);
  }
  return [...byId.values()];
}

/**
 * The comments the plugin shows (visibleComments), not deleted, oldest first as
 * its windows list them. The plugin's store returns them newest first and its
 * windows reverse that; tco keeps the reading order.
 */
function visible(comments: DayComment[], keep: (comment: DayComment) => boolean): DayComment[] {
  return comments
    .filter(comment => comment.deletedAt === undefined && keep(comment))
    .sort((a, b) => a.at - b.at || a.updatedAt - b.updatedAt || (a.id < b.id ? -1 : 1));
}

/** The day's comments: those without an instanceId. */
export function dayComments(comments: DayComment[]): DayComment[] {
  return visible(comments, comment => !comment.instanceId);
}

/** One instance's comments; none for a row without an instanceId. */
export function instanceComments(comments: DayComment[], instanceId: string | undefined): DayComment[] {
  return instanceId ? visible(comments, comment => comment.instanceId === instanceId) : [];
}

/** A new comment as the plugin's addComment builds it. */
export function createDayComment(text: string, now: Date, instanceId?: string): DayComment {
  const at = now.getTime();
  return { id: `tc-comment-${randomUUID()}`, at, text, ...(instanceId ? { instanceId } : {}), updatedAt: at };
}

/** What tco prints for a comment. */
export function commentView(comment: DayComment): { id: string; at: number; text: string } {
  return { id: comment.id, at: comment.at, text: comment.text };
}
