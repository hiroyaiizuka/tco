import type { Command } from 'commander';
import { formatOutput } from './output.js';

export function isJsonModeFromArgv(argv: readonly string[]): boolean {
  return argv.includes('--json');
}

export function formatCliFatalError(error: unknown, json: boolean): string {
  const message = error instanceof Error ? error.message : String(error);
  if (json) {
    return formatOutput({ success: false, error: message }, true);
  }
  return `Error: ${message}`;
}

/**
 * The error of a command group run without a subcommand (`tco ai`): commander shows the
 * group's help and fails with "(outputHelp)", which says nothing once --json hides the help.
 */
export function missingSubcommandMessage(program: Command, argv: readonly string[]): string {
  let command = program;
  const path = [program.name()];
  for (const token of argv.slice(2)) {
    const sub = command.commands.find(candidate => candidate.name() === token);
    if (!sub) continue;
    command = sub;
    path.push(sub.name());
  }
  const names = command.commands.map(sub => sub.name());
  return `Missing subcommand for "${path.join(' ')}". Use one of: ${names.join(', ')}.`;
}
