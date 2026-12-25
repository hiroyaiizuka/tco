import type { ServiceContainer } from '../cli.js';
import { parseTaskSelector, resolveTaskSelector } from '../services/taskSelector.js';
import { resolveDate } from '../utils/date.js';
import { formatOutput } from '../utils/output.js';
import { SectionConfigService } from '../services/SectionConfigService.js';
import { failCommand, TcoError } from '../utils/tcoError.js';

interface MoveOptions {
  json: boolean;
  date?: string;
  slot?: string;
  from?: string;
}

export async function moveCommand(
  services: ServiceContainer,
  taskId: string,
  options: MoveOptions = { json: false },
  now: Date = new Date(),
): Promise<void> {
  try {
    parseTaskSelector(taskId);

    if (!options.date && !options.slot) {
      throw new TcoError('invalid_argument', 'Specify --date or --slot for the move operation.');
    }

    const fromDate = resolveDate(options.from, now);
    const { taskId: resolvedTaskId, chosen, runningDate } = await resolveTaskSelector(services, taskId, {
      dateKey: fromDate,
      explicitDate: options.from !== undefined,
      scope: 'task',
      changesTask: true,
      now,
    });

    // `running` without --from is a timer of any day: past midnight, the one of the day before.
    const timersOfAnyDay = runningDate !== undefined && options.from === undefined;
    const result: Record<string, unknown> = { success: true, taskId: resolvedTaskId };
    const messages: string[] = [];
    const toDate = options.date ? resolveDate(options.date, now) : undefined;
    const dateKey = toDate ?? (timersOfAnyDay ? runningDate : fromDate);

    if (options.slot) {
      const settings = services.settingsService.getSettings();
      new SectionConfigService(settings.customSections).requireValidSlotKey(options.slot);
    }
    // The note to write is chosen before the day is listed; the slot is checked before the day is moved, so that a refusal leaves both.
    const note = chosen ?? (toDate ? await services.taskMutationService.findTaskByTaskId(resolvedTaskId) : null);
    const timers = options.slot ? await services.taskMutationService.timersOfSlot(resolvedTaskId, dateKey, toDate !== undefined, services) : [];

    if (toDate) {
      await services.taskMutationService.moveToDate(resolvedTaskId, fromDate, toDate, note ?? undefined, services, timersOfAnyDay);
      result.movedDate = { from: fromDate, to: toDate };
      messages.push(`Moved task ${resolvedTaskId} from ${fromDate} to ${toDate}`);
    }

    if (options.slot) {
      if (timers.length > 0) await services.runningTaskService.setSlot(timers, options.slot);
      await services.taskMutationService.moveToSlot(resolvedTaskId, dateKey, options.slot);
      result.movedSlot = { date: dateKey, slot: options.slot };
      messages.push(`Moved task ${resolvedTaskId} to slot "${options.slot}" on ${dateKey}`);
    }

    if (options.json) {
      console.log(formatOutput(result, true));
    } else {
      messages.forEach(m => console.log(m));
    }
  } catch (err) {
    failCommand(err, { json: options.json });
  }
}
