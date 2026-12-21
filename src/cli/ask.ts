import { InvalidArgumentError, type Command } from 'commander';
import type { ServicesFn } from '../cli.js';
import { askCommand, type AskOptions } from '../commands/ask.js';

function once(value: string, previous: string | undefined): string {
  if (previous !== undefined) throw new InvalidArgumentError('It can be given only once.');
  return value;
}

export function registerAsk(program: Command, withWritingServices: (program: Command, fn: ServicesFn) => Promise<void>): void {
  program.command('ask')
    .description('Leave one question for a person in TaskChute/AI/Items and return its itemId')
    .allowExcessArguments(false)
    .option('--task <taskId>', 'Asking task (TCO_TASK_ID). Give either a task or a bot', once)
    .option('--bot <bot>', 'Asking bot (TCO_BOT_ID)', once)
    .option('--run <runId>', 'Run of that task or bot (TCO_RUN_ID)', once)
    .requiredOption('--question <text>', 'Question to ask', once)
    .requiredOption('--option <text>', 'One choice. Repeat at least twice, in display order',
      (value: string, previous: string[] = []) => [...previous, value])
    .option('--recommend <text>', 'One of the choices, verbatim', once)
    .option('--wait', 'Wait for an answer or cancellation. Requires --timeout')
    .option('--timeout <minutes>', 'With --wait only, over 0 and at most 1440 minutes (decimals allowed)', once)
    .action(async (options: AskOptions, command: Command) => {
      await withWritingServices(program, (services, { json }) => askCommand(services, options, json, command.helpInformation()));
    });
}
