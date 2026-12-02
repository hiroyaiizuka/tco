import type { RoutineRule } from '../types/index.js';
import { RoutineService } from '../services/RoutineService.js';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function ordinal(n: number | 'last'): string {
  if (n === 'last') return 'last';
  const teen = n % 100 >= 11 && n % 100 <= 13;
  const suffix = teen ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th';
  return `${n}${suffix}`;
}

function every(interval: number, unit: string): string {
  return interval > 1 ? `every ${interval} ${unit}s` : `every ${unit}`;
}

/**
 * "every N months", or "every month" when RoutineService.isDue ignores the
 * interval (monthly rules count months from the start date only).
 */
function everyMonth(rule: RoutineRule): string {
  if (rule.interval > 1 && !rule.start) return `every month (interval ${rule.interval} needs a start date)`;
  return every(rule.interval, 'month');
}

/** The rule's schedule, and why it never comes up when RoutineService.isDue says it never does. */
function schedule(rule: RoutineRule): { text: string; neverDue?: string } {
  switch (rule.type) {
    case 'daily':
      return {
        text: every(rule.interval, 'day'),
        neverDue: rule.interval > 1 && !rule.start ? 'needs a start date' : undefined,
      };
    case 'weekly': {
      const days = RoutineService.weeklyWeekdays(rule);
      return {
        text: `${every(rule.interval, 'week')}${days.length > 0 ? ` on ${days.map(day => WEEKDAYS[day]).join('/')}` : ''}`,
        neverDue: days.length === 0 ? 'no weekday' : undefined,
      };
    }
    case 'monthly': {
      const weeks = RoutineService.monthlyWeeks(rule);
      const days = RoutineService.monthlyWeekdays(rule);
      const on = [
        weeks.length > 0 ? `the ${weeks.map(ordinal).join('/')}` : '',
        days.map(day => WEEKDAYS[day]).join('/'),
      ].filter(Boolean).join(' ');
      const missing = [weeks.length === 0 ? 'no week' : '', days.length === 0 ? 'no weekday' : ''].filter(Boolean);
      return { text: `${everyMonth(rule)}${on ? ` on ${on}` : ''}`, neverDue: missing.join(', ') || undefined };
    }
    case 'monthly_date': {
      const days = RoutineService.monthDays(rule);
      return {
        text: `${everyMonth(rule)}${days.length > 0 ? ` on the ${days.map(ordinal).join('/')} day` : ''}`,
        neverDue: days.length === 0 ? 'no day of the month' : undefined,
      };
    }
  }
}

/** A routine rule in words, e.g. "Every 2 weeks on Mon/Thu, from 2026-01-01". */
export function describeRoutine(rule: RoutineRule): string {
  const { text: base, neverDue } = schedule(rule);
  let text = base;
  if (rule.start) text += `, from ${rule.start}`;
  if (rule.end) text += `, until ${rule.end}`;
  if (neverDue) text += ` (never due: ${neverDue})`;
  if (!rule.enabled) text += ' (disabled)';
  return text.charAt(0).toUpperCase() + text.slice(1);
}
