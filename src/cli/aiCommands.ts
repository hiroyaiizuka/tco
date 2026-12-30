import { InvalidArgumentError, type Command } from 'commander';
import type { ServicesFn } from '../cli.js';
import { aiScheduleCommand } from '../commands/aiSchedule.js';
import { aiLogsCommand } from '../commands/aiLogs.js';
import { aiLinkCommand } from '../commands/aiLink.js';
import { aiUnlinkCommand } from '../commands/aiUnlink.js';
import { aiStartCommand } from '../commands/aiStart.js';
import { aiStopCommand } from '../commands/aiStop.js';
import { aiCloseCommand } from '../commands/aiClose.js';
import { aiReportCommand } from '../commands/aiReport.js';
import { aiWaitCommand } from '../commands/aiWait.js';
import { AI_SCHEDULE_NOTE, AI_SCHEDULE_ROUTINE_ONLY_TODAY } from '../utils/aiTask.js';

/** For an option whose first value commander would drop for a second one: what a report lost cannot be added to it. */
function once(value: string, previous: string | undefined): string {
  if (previous !== undefined) throw new InvalidArgumentError('It can be given only once.');
  return value;
}

type RunWithServices = (program: Command, fn: ServicesFn) => Promise<void>;

/**
 * Register `tco ai` and its subcommands on `program`. The two runners are passed in because
 * they live in cli.ts, and importing it here at run time would be a cycle.
 */
export function registerAiCommands(
  program: Command,
  { withServices, withWritingServices }: { withServices: RunWithServices; withWritingServices: RunWithServices },
): void {
  // tco ai <subcommand>: AI tasks. tco writes and reads their data; the plugin runs them.
  const ai = program
    .command('ai')
    .description('AI tasks (ai_task: true): tco writes and reads their data, TaskChute in Obsidian runs them');

  // tco ai schedule <taskId>
  ai
    .command('schedule')
    .description(`Schedule an AI task for today at a time, for the plugin's automatic run. ${AI_SCHEDULE_NOTE} ` +
      `A routine needs --at: the time becomes its time on every day it is due. ${AI_SCHEDULE_ROUTINE_ONLY_TODAY}`)
    .argument('<taskId>', 'Task selector: tc-task-<id>, "running", or "title:<name>"')
    .option('--at <HH:mm>', 'Time to run it today (default: now; required for a routine)')
    .action(async (taskId: string, cmdOpts: { at?: string }) => {
      await withWritingServices(program, async (services, { json }) => {
        await aiScheduleCommand(services, taskId, { json, ...cmdOpts });
      });
    });

  // tco ai logs [--task <taskId>] [--date <date> | --month <YYYY-MM>] [--limit <n>]
  ai
    .command('logs')
    .description('List the AI run logs the plugin wrote (TaskChute/AI/Logs), newest first, for a month or a day, ' +
      'with their totals (reads only)')
    .option('--task <taskId>', 'Only the runs of this task (tc-task-<id>, "running", or "title:<name>"), in the month read')
    .option('--date <date>', 'Only the runs that started on this day (YYYY-MM-DD, "today", "yesterday")')
    .option('--month <YYYY-MM>', 'The month to list (default: this month)')
    .option('--limit <n>', `How many runs to list (default: 50)`)
    .action(async (cmdOpts: { task?: string; date?: string; month?: string; limit?: string }) => {
      await withServices(program, async (services, { json }) => {
        await aiLogsCommand(services, { json, ...cmdOpts });
      });
    });

  // tco ai link <aiTaskId> --to <text>
  ai
    .command('link')
    .description('Link an AI routine to a human task by its display name (obsidian_sync): the plugin starts the AI ' +
      'when that task starts and keeps the two in step. A linked note is left out of the plugin\'s automatic run')
    .argument('<aiTaskId>', 'AI task selector: tc-task-<id>, "running", or "title:<name>"')
    .requiredOption('--to <text>', 'Display name of the human task (its title, else its file name)')
    .option('--match <type>', 'exact (the whole name, case-sensitive; the default) or contains (the name holds the text)')
    .action(async (taskId: string, cmdOpts: { to: string; match?: string }) => {
      await withWritingServices(program, async (services, { json }) => {
        await aiLinkCommand(services, taskId, { json, ...cmdOpts });
      });
    });

  // tco ai unlink <aiTaskId>
  ai
    .command('unlink')
    .description('Remove an AI task\'s link to a human task (obsidian_sync); nothing changes when it has none')
    .argument('<aiTaskId>', 'AI task selector: tc-task-<id>, "running", or "title:<name>"')
    .action(async (taskId: string) => {
      await withWritingServices(program, async (services, { json }) => {
        await aiUnlinkCommand(services, taskId, { json });
      });
    });

  // tco ai start <taskId>
  ai
    .command('start')
    .description('Start an AI task right now in the running Obsidian via obsidian://taskchute (requires Obsidian open with Pro enabled)')
    .argument('<taskId>', 'AI task selector: tc-task-<id>, "running", or "title:<name>"')
    .action(async (taskId: string) => {
      await withWritingServices(program, async (services, { json }) => {
        await aiStartCommand(services, taskId, { json });
      });
    });

  // tco ai stop [taskId] [--run <runId>] [--timer]
  const aiStop = ai
    .command('stop')
    .description('Stop a running AI task in Obsidian (AI process only by default, but a goal or project session also ends every timer of its note; pass --timer to also stop the TaskChute timer)')
    .argument('[taskId]', 'AI task selector: tc-task-<id>, "running", or "title:<name>" (mutually exclusive with --run)')
    .option('--run <runId>', 'Specific AI runId to stop (mutually exclusive with <taskId>)')
    .option('--timer', 'Also stop the TaskChute timer (with --run, needs TaskChute 3.2.0 or later)', false);
  aiStop.action(async (taskId: string | undefined, cmdOpts: { run?: string; timer: boolean }) => {
    await withWritingServices(program, async (services, { json }) => {
      await aiStopCommand(services, taskId, { json, ...cmdOpts, help: aiStop.helpInformation() });
    });
  });

  // tco ai close [taskId] [--run <runId>] [--scope <task|all>]
  const aiClose = ai
    .command('close')
    .description('Close finished AI run tabs in Obsidian (as pressing × on finished tabs)')
    .argument('[taskId]', 'AI task selector: tc-task-<id>, "running", or "title:<name>" (mutually exclusive with --run)')
    .option('--run <runId>', 'Specific finished AI runId to close (mutually exclusive with <taskId>)')
    .option('--scope <scope>', 'When no taskId/runId is given: task (runs with a task and the tabs opened beside them, goal/project sessions included once the plugin records them as tasks) or all (also standalone shell terminals and sessions without a task)', 'task');
  aiClose.action(async (taskId: string | undefined, cmdOpts: { run?: string; scope?: string }) => {
    await withWritingServices(program, async (services, { json }) => {
      await aiCloseCommand(services, taskId, { json, ...cmdOpts, help: aiClose.helpInformation() });
    });
  });

  // tco ai report [taskId] [--run <runId>] --outcome <outcome> --summary <text> [--artifact <path|URL>]...
  const aiReport = ai
    .command('report')
    .description('Report once how the work of an AI run ended, for tco show, tco today and tco ai logs to read. ' +
      'The same report again changes nothing; another one is refused')
    .argument('[taskId]', 'AI task selector: tc-task-<id>, "running", or "title:<name>" (default: TCO_TASK_ID)')
    // A word commander would drop (a summary without its quotes) is a piece of a report that cannot be made again.
    .allowExcessArguments(false)
    .option('--run <runId>', 'The run that reports: ai-run-<...> (default: TCO_RUN_ID, when the task is the one in TCO_TASK_ID)', once)
    .requiredOption('--outcome <outcome>', 'succeeded (the work asked for is done, whatever problems it found) or failed (it could not be done)', once)
    .requiredOption('--summary <text>', 'What came of it, in 1 to 3 lines (at most 2000 characters; no keys or personal data)', once)
    .option('--artifact <pathOrUrl>', 'Something the run made, kept as text and never opened (repeatable, at most 50)',
      (value: string, previous: string[] | undefined) => [...(previous ?? []), value]);
  aiReport.action(async (taskId: string | undefined, cmdOpts: { run?: string; outcome: string; summary: string; artifact?: string[] }) => {
    await withWritingServices(program, async (services, { json }) => {
      await aiReportCommand(services, taskId, { json, ...cmdOpts, help: aiReport.helpInformation() });
    });
  });

  // tco ai wait <taskId>... [--run <runId>] [--any] --timeout <minutes>
  const aiWait = ai
    .command('wait')
    .description('Wait until the AI runs of tasks end, and tell how they did (reads only; writes nothing). ' +
      'Exit 2 when the time is up or a newer run replaced one waited for')
    .argument('<taskId...>', 'AI task selectors: tc-task-<id>, "running", or "title:<name>"')
    .option('--run <runId>', 'The run to wait for: ai-run-<...>, as tco ai start returns it (one task only)', once)
    .option('--any', 'Return once any of the runs ended', false)
    .requiredOption('--timeout <minutes>', 'Minutes to wait at most: more than 0, at most 1440 (decimals too)', once);
  aiWait.action(async (taskIds: string[], cmdOpts: { run?: string; any: boolean; timeout: string }) => {
    await withServices(program, async (services, { json }) => {
      await aiWaitCommand(services, taskIds, { json, ...cmdOpts, help: aiWait.helpInformation() });
    });
  });
}
