import type { Command, Option } from 'commander';

const isVersionFlag = (word: string): boolean => word === '--version' || word.startsWith('-V');

/** `args` without the program's other options, which commander takes wherever they stand up to a `--`. */
function withoutGlobalOptions(program: Command, args: readonly string[]): string[] {
  const words: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--') return [...words, ...args.slice(i)];
    const option = program.options.find(({ long, required }) => long !== '--version' &&
      (args[i] === long || (required && args[i].startsWith(`${long}=`))));
    if (!option) words.push(args[i]);
    else if (option.required && args[i] === option.long) i++;
  }
  return words;
}

/**
 * Whether `words` ask for tco's version: the flag, and no text that only starts like it, comes before the name of a
 * command that does something, or is all that follows one that takes no argument.
 */
function asksForVersion(program: Command, words: readonly string[]): boolean {
  const at = words.findIndex(isVersionFlag);
  if (!['--version', '-V'].includes(words[at])) return false;
  let command = program;
  for (const word of words.slice(0, at)) {
    const isGroup = command.commands.length > 0;
    if (isGroup && ['help', '--help', '-h'].includes(word)) return true;
    const sub = command.commands.find(candidate => candidate.name() === word);
    if (!sub) return false;
    command = sub;
  }
  return command.commands.length > 0 || (command.registeredArguments.length === 0 && words.length === at + 1);
}

/**
 * commander reads the program's -V / --version anywhere on the line, the value of a command's option included
 * (`--summary "-Vault was locked"`), and then ends with exit 0, nothing done. Unless `args` ask for the version,
 * take the option off `program`, so that the command gets the text as its value or refuses it as an unknown option.
 */
export function keepVersionFlagOutOfValues(program: Command, args: readonly string[]): void {
  const words = withoutGlobalOptions(program, args);
  if (!words.some(isVersionFlag) || asksForVersion(program, words)) return;
  const options = program.options as Option[];
  options.splice(options.findIndex(({ long }) => long === '--version'), 1);
}
