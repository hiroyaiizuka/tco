import type { ServiceContainer } from '../cli.js';
import { parseTalkRequest, type TalkRequest } from '../services/TalkService.js';
import { failCommand } from '../utils/tcoError.js';
import { printTalkResult } from './talkOutput.js';

export interface GoalTalkOptions {
  json: boolean;
  mode?: string;
}

/**
 * Print the AI session prompt for brainstorming or advancing one goal.
 * `--mode` and the goal are checked first, before the vault is resolved or
 * any file is read; `runWithServices` then makes the services. Reads only;
 * writes nothing to the vault or ~/.tcorc.
 */
export async function goalTalkCommand(
  runWithServices: (fn: (services: ServiceContainer) => Promise<void>) => Promise<void>,
  query: string,
  options: GoalTalkOptions,
): Promise<void> {
  let request: TalkRequest;
  try {
    request = parseTalkRequest('Goal', query, options.mode);
  } catch (err) {
    failCommand(err, { json: options.json });
    return;
  }
  await runWithServices(async services => {
    try {
      printTalkResult(await services.talkService.goalTalk(request), options.json);
    } catch (err) {
      failCommand(err, { json: options.json });
    }
  });
}
