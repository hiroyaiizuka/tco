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

function weekdays(days: number[]): string {
  return days.map(day => WEEKDAYS[day]).join('/');
}

/** "every 2 weeks on Mon/Thu", with only the parts the rule has. */
function schedule(rule: RoutineRule): string {
  const interval = RoutineService.effectiveInterval(rule);
  switch (rule.type) {
    case 'daily':
      return every(interval, 'day');
    case 'weekly': {
      const days = weekdays(RoutineService.weeklyWeekdays(rule));
      return `${every(interval, 'week')}${days ? ` on ${days}` : ''}`;
    }
    case 'monthly': {
      const weeks = RoutineService.monthlyWeeks(rule).map(ordinal).join('/');
      const on = [weeks ? `the ${weeks}` : '', weekdays(RoutineService.monthlyWeekdays(rule))].filter(Boolean).join(' ');
      return `${every(interval, 'month')}${on ? ` on ${on}` : ''}`;
    }
    case 'monthly_date': {
      const days = RoutineService.monthDays(rule).map(ordinal).join('/');
      return `${every(interval, 'month')}${days ? ` on the ${days} day` : ''}`;
    }
  }
}

/** A routine rule in words, e.g. "Every 2 weeks on Mon/Thu, from 2026-01-01". */
export function describeRoutine(rule: RoutineRule): string {
  let text = schedule(rule);
  if (rule.start) text += `, from ${rule.start}`;
  if (rule.end) text += `, until ${rule.end}`;
  const noDay = RoutineService.matchesNoDay(rule);
  if (noDay) text += ` (matches no day: ${noDay})`;
  if (!rule.enabled) text += ' (disabled)';
  return text.charAt(0).toUpperCase() + text.slice(1);
}
