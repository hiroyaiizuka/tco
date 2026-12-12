import type { Command } from 'commander';
import { formatOutput } from './output.js';
import { classifyError, errorJsonPayload } from './tcoError.js';

export function isJsonModeFromArgv(argv: readonly string[]): boolean {
  return argv.includes('--json');
}

export function formatCliFatalError(error: unknown, json: boolean): string {
  if (json) {
    return formatOutput(errorJsonPayload(error), true);
  }
  return `Error: ${classifyError(error).message}`;
}

/**
 * The error of a command group run without a subcommand (`tco ai`): commander shows the
 * group's help and fails with "(outputHelp)", which says nothing once --json hides the help.
 */
export function missingSubcommandMessage(program: Command, argv: readonly string[]): string {
  let command = program;
  const path = [program.name()];
  // Options of the command and the ones above it: commander takes a global option after a subcommand too.
  const options = [...program.options];
  const tokens = argv.slice(2);
  for (let i = 0; i < tokens.length; i++) {
    // An option that takes a value (`--vault ai`) takes the next token with it.
    const option = options.find(candidate => candidate.long === tokens[i] || candidate.short === tokens[i]);
    if (option && (option.required || option.optional)) {
      i++;
      continue;
    }
    const sub = command.commands.find(candidate => candidate.name() === tokens[i]);
    if (!sub) continue;
    command = sub;
    options.push(...sub.options);
    path.push(sub.name());
  }
  const names = command.commands.map(sub => sub.name());
  return `Missing subcommand for "${path.join(' ')}". Use one of: ${names.join(', ')}.`;
}
