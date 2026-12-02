import type { RoutineRule } from '../types/index.js';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function ordinal(n: number | 'last'): string {
  if (n === 'last') return 'last';
  const teen = n % 100 >= 11 && n % 100 <= 13;
  const suffix = teen ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th';
  return `${n}${suffix}`;
}

/** The set the rule uses, as RoutineService.isDue picks it: the non-empty set, else the single value. */
function pick<T>(set: T[] | undefined, single: T | undefined): T[] {
  if (set && set.length > 0) return set;
  return single === undefined ? [] : [single];
}

function every(interval: number, unit: string): string {
  return interval > 1 ? `every ${interval} ${unit}s` : `every ${unit}`;
}

function weekdays(days: number[]): string {
  return days.length > 0 ? days.map(day => WEEKDAYS[day]).join('/') : '(no weekday)';
}

/** A routine rule in words, e.g. "Every 2 weeks on Mon/Thu, from 2026-01-01". */
export function describeRoutine(rule: RoutineRule): string {
  let text: string;
  switch (rule.type) {
    case 'daily':
      text = every(rule.interval, 'day');
      break;
    case 'weekly':
      text = `${every(rule.interval, 'week')} on ${weekdays(pick(rule.weekdaySet, rule.weekday))}`;
      break;
    case 'monthly': {
      const weeks = pick(rule.weekSet, rule.week);
      const on = weeks.length > 0 ? `the ${weeks.map(ordinal).join('/')}` : '(no week)';
      text = `${every(rule.interval, 'month')} on ${on} ${weekdays(pick(rule.monthWeekdaySet, rule.monthWeekday))}`;
      break;
    }
    case 'monthly_date': {
      const days = pick(rule.monthDaySet, rule.monthDay);
      const on = days.length > 0 ? `the ${days.map(ordinal).join('/')} day` : '(no day)';
      text = `${every(rule.interval, 'month')} on ${on}`;
      break;
    }
  }
  if (rule.start) text += `, from ${rule.start}`;
  if (rule.end) text += `, until ${rule.end}`;
  if (!rule.enabled) text += ' (disabled)';
  return text.charAt(0).toUpperCase() + text.slice(1);
}
