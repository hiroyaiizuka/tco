import type { ServiceContainer } from '../cli.js';
import type { RoutineType } from '../types/index.js';
import { parseTaskSelector, resolveTaskSelector } from '../services/taskSelector.js';
import { RoutineService } from '../services/RoutineService.js';
import { formatOutput } from '../utils/output.js';
import { parseDate, formatDate, frontmatterDate } from '../utils/date.js';
import { parseStrictInteger } from '../utils/number.js';
import { failCommand, TcoError } from '../utils/tcoError.js';

interface RoutinizeOptions {
  json: boolean;
  type: string;
  interval: number;
  weekday?: string;
  week?: string;
  monthday?: string;
  start?: string;
  end?: string;
}

const VALID_ROUTINE_TYPES = ['daily', 'weekly', 'monthly', 'monthly_date'];

// Fields to clean up when switching routine types. The plugin's save leaves monthly_weeks and monthly_weekdays in,
// overridden by the lists it always writes; tco writes a single value without a list, so here they would win.
const ROUTINE_FIELDS_TO_CLEAN = [
  'routine_weekday', 'routine_weekdays', 'weekdays',
  'weekday',
  'routine_week', 'routine_weeks',
  'routine_monthday', 'routine_monthdays',
  'monthly_week', 'monthly_weekday',
  'monthly_weeks', 'monthly_weekdays',
];

function parseWeekdays(value: string): number[] {
  return value.split(',').map(s => parseStrictInteger(s.trim()));
}

function parseWeeks(value: string): Array<number | 'last'> {
  return value.split(',').map(s => {
    const trimmed = s.trim();
    return trimmed === 'last' ? 'last' : parseStrictInteger(trimmed);
  });
}

function parseMonthdays(value: string): Array<number | 'last'> {
  return value.split(',').map(s => {
    const trimmed = s.trim();
    return trimmed === 'last' ? 'last' : parseStrictInteger(trimmed);
  });
}

interface RoutinizeWarning {
  code: 'planned-day-not-due' | 'earlier-days-due' | 'no-due-day';
  path: string;
  message: string;
}

/**
 * The updates to routine_start, routine_end and target_date. target_date always goes, as when the plugin saves a
 * routine: left in, it lists the routine on that day whatever its rule says. A task that becomes a routine starts on
 * that day instead, which is the start date the plugin's board settings fill in.
 */
function dateUpdates(frontmatter: Record<string, unknown>, options: RoutinizeOptions): Record<string, unknown> {
  const updates: Record<string, unknown> = { target_date: undefined };
  if (options.start) updates.routine_start = options.start;
  if (options.end) updates.routine_end = options.end;
  // In a routine, target_date is where one run was moved: starting there would drop the runs before it.
  if (frontmatter.isRoutine === true) return updates;

  // Taking a task out of its routine leaves the old start and an end on that day in the note.
  if (!options.end) updates.routine_end = undefined;
  const planned = frontmatterDate(frontmatter.target_date);
  const oldStart = frontmatterDate(frontmatter.routine_start);
  if (options.start || !planned || (oldStart && oldStart >= planned)) return updates;
  if (options.end && options.end < planned) {
    throw new TcoError(
      'invalid_argument',
      `The task is planned for ${planned}, after the end date ${options.end}, so the routine would never come up. Nothing was written. ` +
      `Run it again with --end ${planned} or later, or add --start ${options.end} or earlier.`,
    );
  }
  updates.routine_start = planned;
  return updates;
}

/** How the days the task comes up on change with target_date gone from the note `before`, and the new rule in `after`. */
function plannedDayWarnings(path: string, before: Record<string, unknown>, after: Record<string, unknown>, today: string): RoutinizeWarning[] {
  const planned = frontmatterDate(before.target_date);
  if (!planned) return [];
  const warnings: RoutinizeWarning[] = [];
  const oldRule = RoutineService.parseFrontmatter(before);
  const newRule = RoutineService.parseFrontmatter(after);
  // A target_date equal to routine_start is no move: the rule alone decided that day.
  const wasListed = !oldRule?.enabled || planned !== oldRule.start || RoutineService.isDue(planned, oldRule);
  if (planned >= today && wasListed && !RoutineService.isDue(planned, newRule)) {
    warnings.push({
      code: 'planned-day-not-due',
      path,
      message: `The task was planned for (or moved to) ${planned}, which is not a day of the new routine, so it no longer comes up there as a task to do.`,
    });
  }
  // The target_date of a moved routine kept it off the days before; a task that becomes one starts on that day.
  const earlier = oldRule && planned !== oldRule.start ? RoutineService.firstDueDay(newRule, today, planned) : undefined;
  if (earlier && earlier < planned) {
    warnings.push({
      code: 'earlier-days-due',
      path,
      message: `The day this routine was moved to (or planned for), ${planned}, is gone from the note, so only its rule decides again: ` +
        `it also comes up on the days of the rule before ${planned}, except days it is hidden on, such as the day tco move took it from. ` +
        'Run tco list <YYYY-MM-DD> to see whether it comes up on a day.',
    });
  }
  // Without a start date, the rule always has a day before its end.
  if (newRule?.start && newRule.end && RoutineService.firstDueDay(newRule, newRule.start, newRule.end) === undefined) {
    const next = RoutineService.firstDueDay({ ...newRule, end: undefined }, newRule.start > today ? newRule.start : today);
    warnings.push({
      code: 'no-due-day',
      path,
      message: `The routine has no day to come up on from its start date ${newRule.start} to its end date ${newRule.end}.` +
        (next
          ? ` The next day of its rule is ${next}: to have it come up, run the same command again with --end ${next} or later. ` +
          'It stays off days it is hidden on, such as the day tco move took it from.'
          : ''),
    });
  }
  return warnings;
}

export async function routinizeCommand(
  services: ServiceContainer,
  taskId: string,
  options: RoutinizeOptions = { json: false, type: 'daily', interval: 1 },
  now: Date = new Date(),
): Promise<void> {
  try {
    let parsedStartDate: Date | undefined;
    let parsedEndDate: Date | undefined;

    parseTaskSelector(taskId);

    if (!VALID_ROUTINE_TYPES.includes(options.type)) {
      throw new TcoError('invalid_argument', `Invalid routine type: "${options.type}". Use: ${VALID_ROUTINE_TYPES.join(', ')}`);
    }

    const { taskId: resolvedTaskId, chosen } = await resolveTaskSelector(services, taskId, { scope: 'task', changesTask: true, now });
    const task = chosen ?? await services.taskMutationService.findTaskByTaskId(resolvedTaskId);
    if (!task) {
      throw new TcoError('not_found', `Task not found: ${resolvedTaskId}`);
    }

    const routineType = options.type as RoutineType;

    // Validate interval
    if (!Number.isFinite(options.interval) || options.interval < 1) {
      throw new TcoError('invalid_argument', `Invalid interval: "${options.interval}". Must be a positive integer.`);
    }

    if (options.interval > 1 && options.start === undefined) {
      throw new TcoError('invalid_argument', '--start is required when --interval is greater than 1.');
    }

    // Validate required params per routine type
    if (routineType === 'weekly' && options.weekday === undefined) {
      throw new TcoError('invalid_argument', '--weekday is required for weekly routines. Use 0 (Sun) to 6 (Sat).');
    }
    if (routineType === 'monthly') {
      if (options.week === undefined) {
        throw new TcoError('invalid_argument', '--week is required for monthly routines. Use 1-5 or "last".');
      }
      if (options.weekday === undefined) {
        throw new TcoError('invalid_argument', '--weekday is required for monthly routines. Use 0 (Sun) to 6 (Sat).');
      }
    }
    if (routineType === 'monthly_date' && options.monthday === undefined) {
      throw new TcoError('invalid_argument', '--monthday is required for monthly_date routines. Use 1-31 or "last".');
    }

    if (options.start) {
      const parsedStart = parseDate(options.start);
      const isValidStart = parsedStart !== null && formatDate(parsedStart) === options.start;
      if (!isValidStart) {
        throw new TcoError('invalid_argument', `Invalid start date: "${options.start}". Use a real date in YYYY-MM-DD format.`);
      }
      parsedStartDate = parsedStart;
    }

    if (options.end) {
      const parsedEnd = parseDate(options.end);
      const isValidEnd = parsedEnd !== null && formatDate(parsedEnd) === options.end;
      if (!isValidEnd) {
        throw new TcoError('invalid_argument', `Invalid end date: "${options.end}". Use a real date in YYYY-MM-DD format.`);
      }
      parsedEndDate = parsedEnd;
    }

    if (parsedStartDate && parsedEndDate && parsedEndDate.getTime() < parsedStartDate.getTime()) {
      throw new TcoError(
        'invalid_argument',
        `Invalid end date: "${options.end}". End date must be on or after start date "${options.start}".`,
      );
    }

    // Build frontmatter updates
    const updates: Record<string, unknown> = {
      isRoutine: true,
      routine_type: routineType,
      routine_interval: options.interval,
      routine_enabled: true,
    };

    // Clean up fields from other routine types
    for (const field of ROUTINE_FIELDS_TO_CLEAN) {
      updates[field] = undefined;
    }

    // Set type-specific fields
    switch (routineType) {
      case 'daily':
        // interval is already set
        break;

      case 'weekly':
        if (options.weekday !== undefined) {
          const weekdays = parseWeekdays(options.weekday);
          if (weekdays.some(w => Number.isNaN(w) || w < 0 || w > 6)) {
            throw new TcoError('invalid_argument', 'Invalid weekday. Use 0 (Sun) to 6 (Sat).');
          }
          if (weekdays.length === 1) {
            updates.routine_weekday = weekdays[0];
            updates.weekday = weekdays[0];
          } else {
            updates.routine_weekdays = weekdays;
            updates.weekdays = weekdays;
          }
        }
        break;

      case 'monthly':
        if (options.week !== undefined) {
          const weeks = parseWeeks(options.week);
          for (const w of weeks) {
            if (w !== 'last' && (Number.isNaN(w) || w < 1 || w > 5)) {
              throw new TcoError('invalid_argument', 'Invalid week. Use 1-5 or "last".');
            }
          }
          if (weeks.length === 1) {
            updates.routine_week = weeks[0];
          } else {
            updates.routine_weeks = weeks;
          }
        }
        if (options.weekday !== undefined) {
          const weekdays = parseWeekdays(options.weekday);
          if (weekdays.some(w => Number.isNaN(w) || w < 0 || w > 6)) {
            throw new TcoError('invalid_argument', 'Invalid weekday. Use 0 (Sun) to 6 (Sat).');
          }
          if (weekdays.length === 1) {
            updates.routine_weekday = weekdays[0];
          } else {
            updates.routine_weekdays = weekdays;
          }
        }
        break;

      case 'monthly_date':
        if (options.monthday !== undefined) {
          const monthdays = parseMonthdays(options.monthday);
          for (const d of monthdays) {
            if (d !== 'last' && (Number.isNaN(d) || d < 1 || d > 31)) {
              throw new TcoError('invalid_argument', 'Invalid monthday. Use 1-31 or "last".');
            }
          }
          if (monthdays.length === 1) {
            updates.routine_monthday = monthdays[0];
          } else {
            updates.routine_monthdays = monthdays;
          }
        }
        break;
    }

    Object.assign(updates, dateUpdates(task.frontmatter, options));
    const warnings = plannedDayWarnings(task.filePath, task.frontmatter, { ...task.frontmatter, ...updates }, formatDate(now));

    await services.frontmatterService.updateFrontmatter(task.filePath, updates, task.read);

    if (options.json) {
      console.log(formatOutput({
        success: true,
        taskId: resolvedTaskId,
        action: 'routinize',
        routineType,
        interval: options.interval,
        filePath: task.filePath,
        ...(warnings.length > 0 ? { warnings } : {}),
      }, true));
    } else {
      console.log(`Routinized task ${resolvedTaskId} as ${routineType} (interval: ${options.interval})`);
      console.log(`  File: ${task.filePath}`);
      for (const warning of warnings) console.log(`Warning: ${warning.message}`);
    }
  } catch (err) {
    failCommand(err, { json: options.json });
  }
}
