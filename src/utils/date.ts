import { TcoError } from './tcoError.js';

/**
 * Date utility functions
 */

/** Format a Date to YYYY-MM-DD */
export function formatDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Parse YYYY-MM-DD to Date (local time, midnight) */
export function parseDate(dateStr: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) return null;
  const [, ys, ms, ds] = match;
  return new Date(parseInt(ys, 10), parseInt(ms, 10) - 1, parseInt(ds, 10));
}

/**
 * A frontmatter date such as `target_date` as YYYY-MM-DD: a string only when it
 * is a real date, or the Date gray-matter made of an unquoted one.
 */
export function frontmatterDate(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) return undefined;
    const y = parseInt(match[1], 10);
    const m = parseInt(match[2], 10);
    const d = parseInt(match[3], 10);
    const parsed = new Date(y, m - 1, d);
    return parsed.getFullYear() === y && parsed.getMonth() + 1 === m && parsed.getDate() === d ? value : undefined;
  }
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    const y = value.getUTCFullYear();
    const m = String(value.getUTCMonth() + 1).padStart(2, '0');
    const d = String(value.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return undefined;
}

/**
 * Epoch milliseconds of a time as Date#toISOString writes it, which is how the plugin's run logs and tco's reports
 * give one; null for any other form, and for a day that is not there (Date.parse reads February 30 as March 2).
 */
export function utcTimeOf(value: unknown): number | null {
  const at = typeof value === 'string' ? Date.parse(value) : NaN;
  return !Number.isNaN(at) && new Date(at).toISOString() === value ? at : null;
}

/** Get YYYY-MM month key from a date string */
export function getMonthKey(dateStr: string): string {
  return dateStr.slice(0, 7);
}

/** Get today's date as YYYY-MM-DD */
export function today(): string {
  return formatDate(new Date());
}

/**
 * Resolve user-friendly date input to YYYY-MM-DD.
 * Accepts: "today", "tomorrow", "yesterday" (from `now`), or YYYY-MM-DD
 */
export function resolveDate(input?: string, now: Date = new Date()): string {
  if (!input || input === 'today') return formatDate(now);

  if (input === 'tomorrow') {
    const d = new Date(now);
    d.setDate(d.getDate() + 1);
    return formatDate(d);
  }

  if (input === 'yesterday') {
    const d = new Date(now);
    d.setDate(d.getDate() - 1);
    return formatDate(d);
  }

  // Validate real YYYY-MM-DD date
  const parsed = parseDate(input);
  if (parsed && formatDate(parsed) === input) {
    return input;
  }

  throw new TcoError('invalid_argument', `Invalid date format: "${input}". Use YYYY-MM-DD, "today", "tomorrow", or "yesterday".`);
}

/** Get YYYY-MM key from Date */
export function getMonthKeyFromDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

/** Get YYYY-MM-DD key from Date */
export function getDateKey(date: Date): string {
  return formatDate(date);
}

/** Validate HH:mm time string (hours 0-23, minutes 0-59) */
export function isValidTime(time: string): boolean {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time);
  if (!match) return false;
  const h = parseInt(match[1], 10);
  const m = parseInt(match[2], 10);
  return h >= 0 && h <= 23 && m >= 0 && m <= 59;
}

/** Local HH:mm:ss of a Date (the time format of the execution log). */
export function formatTimeHMS(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** An ISO time as local "YYYY-MM-DD HH:mm", or as written when it is not one. */
export function formatLocalDateTime(iso: string): string {
  const time = new Date(iso);
  if (Number.isNaN(time.getTime())) return iso;
  return `${formatDate(time)} ${formatTimeHMS(time).slice(0, 5)}`;
}

/**
 * Milliseconds from start to stop; a stop earlier than the start is taken as
 * the next day. Same rule as the plugin's calculateCrossDayDuration
 * (src/features/core/services/TaskExecutionService.ts).
 */
export function calculateCrossDayDuration(start: Date, stop: Date): number {
  const duration = stop.getTime() - start.getTime();
  return duration < 0 ? duration + 24 * 60 * 60 * 1000 : duration;
}

/**
 * Seconds since midnight of "H:mm", "HH:mm:ss", or the time part of an ISO
 * datetime; undefined when it is not a valid time of day.
 */
export function timeToSeconds(time: string | undefined): number | undefined {
  const trimmed = time?.trim();
  if (!trimmed) return undefined;

  const hhmmMatch = trimmed.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  const isoMatch = trimmed.match(
    /^\d{4}-\d{2}-\d{2}T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/,
  );
  const match = hhmmMatch ?? isoMatch;
  if (!match) return undefined;

  const h = parseInt(match[1], 10);
  const m = parseInt(match[2], 10);
  const s = match[3] ? parseInt(match[3], 10) : 0;
  if (h > 23 || m > 59 || s > 59) return undefined;
  return h * 3600 + m * 60 + s;
}
