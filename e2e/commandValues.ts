import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from 'commander';
import { CLI } from './tco';

/** Every place of every command that takes a value, as the arguments that put `value` there. */
export async function placesOfValues(): Promise<Array<{ place: string; argsWith: (value: string) => string[] }>> {
  const { createProgram } = await import(CLI) as { createProgram: () => Command };
  const places: Awaited<ReturnType<typeof placesOfValues>> = [];
  const walk = (command: Command, path: string[]): void => {
    for (const sub of command.commands) {
      const name = [...path, sub.name()];
      if (sub.commands.length > 0) {
        walk(sub, name);
        continue;
      }
      const filled = sub.registeredArguments.map(() => 'x');
      sub.registeredArguments.forEach((argument, i) => {
        places.push({ place: `${name.join(' ')} <${argument.name()}>`, argsWith: value => [...name, ...filled.map((x, j) => (j === i ? value : x))] });
      });
      for (const option of sub.options.filter(({ required, optional }) => required || optional)) {
        places.push({ place: `${name.join(' ')} ${option.long}`, argsWith: value => [...name, ...filled, option.long as string, value] });
      }
    }
  };
  walk(createProgram(), []);
  return places;
}

/** Every file under `folder`, by path, as text. */
export function filesOf(folder: string): Record<string, string> {
  return Object.fromEntries((readdirSync(folder, { recursive: true }) as string[])
    .filter(file => statSync(join(folder, file)).isFile())
    .map(file => [file, readFileSync(join(folder, file), 'utf8')]));
}
