import type { ServiceContainer } from '../cli.js';
import { ask } from '../services/ask.js';
import { askSource } from '../services/askSource.js';
import { formatOutput } from '../utils/output.js';
import { checkQuery } from '../utils/security.js';
import { printable } from '../utils/table.js';
import { failCommand, UsageError } from '../utils/tcoError.js';

export interface AskOptions {
  task?: string;
  bot?: string;
  run?: string;
  question: string;
  option: string[];
  recommend?: string;
  wait?: boolean;
  timeout?: string;
}

function waitMs({ wait, timeout }: AskOptions): number | undefined {
  if (!wait && timeout === undefined) return undefined;
  const minutes = timeout && /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(timeout.trim()) ? Number(timeout) : NaN;
  if (!wait || !(minutes > 0 && minutes <= 1440)) {
    throw new UsageError('Use --wait and --timeout <minutes> together, with more than 0 and at most 1440 minutes.');
  }
  return minutes * 60_000;
}

export async function askCommand(services: ServiceContainer, args: AskOptions, json: boolean, help: string): Promise<void> {
  try {
    const question = checkQuery('--question', args.question);
    const options = args.option.map(value => checkQuery('--option', value));
    if (options.length < 2) throw new UsageError('Give at least two choices with --option.');
    if (args.recommend !== undefined && !options.includes(args.recommend)) {
      throw new UsageError('--recommend must match one --option exactly.');
    }
    const request = {
      ...askSource(args, process.env), question, options,
      ...(args.recommend === undefined ? {} : { recommend: args.recommend }),
    };
    const result = await ask(services, request, waitMs(args));
    const { itemId, status, changed, answer } = result;
    console.log(json
      ? formatOutput({ success: true, action: 'ask', itemId, status, changed, answer }, true)
      : printable(`${changed ? 'Created' : 'Found'} ${itemId} (${status})${answer === null ? '' : `\n${answer}`}`));
  } catch (err) {
    failCommand(err, { json, help });
  }
}
