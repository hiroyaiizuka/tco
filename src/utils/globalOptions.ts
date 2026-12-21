import type { Command, Option } from 'commander';
import { UsageError } from './tcoError.js';

/** The program's own option that commander reads `word` as, wherever it stands. The version has its own rule (cli/versionFlag.ts). */
export function globalOptionAt(program: Command, word: string): Option | undefined {
  return program.options.find(({ long, required }) => long !== '--version' &&
    (word === long || (required && word.startsWith(`${long}=`))));
}

/** Whether `option`, written as `word`, takes the word after it as its value. */
export const takesNextWord = ({ long, required }: Option, word: string): boolean => required && word === long;

/**
 * commander takes the program's options out of the line before a command reads its own. One that stands where an option
 * of the command needs its value (`--body --vault=B --no-time`) is then obeyed, and the option takes the word after it
 * as its value: a write of the wrong text, in the wrong vault. Refuse such a line before anything runs.
 */
export function refuseGlobalOptionsAsValues(program: Command, args: readonly string[]): void {
  let command = program;
  for (let i = 0; i < args.length && args[i] !== '--'; i++) {
    const word = args[i];
    const globalOption = globalOptionAt(program, word);
    if (globalOption) {
      if (takesNextWord(globalOption, word)) i++;
      continue;
    }
    const option = command.options.find(candidate => takesNextWord(candidate, word));
    if (option) {
      const value = args[i + 1];
      if (value !== undefined && globalOptionAt(program, value)) {
        throw new UsageError(`option '${option.flags}' needs a value, but tco reads the '${value}' after it as its own option. ` +
          `Write that option after the value, or join the value with =, as in ${option.flags.replace(' ', '=')}, to pass that text.`);
      }
      if (command.name() === 'ask' && value?.startsWith('-')) {
        throw new UsageError(`Expected a value after ${word}. Join it with = to pass text beginning with a dash.`);
      }
      if (value !== '--') i++;
    } else if (command.commands.length > 0) {
      const sub = command.commands.find(candidate => candidate.name() === word);
      if (!sub) return;
      command = sub;
    }
  }
}
