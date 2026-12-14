import type { ServiceContainer } from '../cli.js';
import { parseTalkRequest, type TalkRequest } from '../services/TalkService.js';
import { failCommand } from '../utils/tcoError.js';
import { printTalkResult } from './talkOutput.js';

export interface ProjectTalkOptions {
  json: boolean;
  mode?: string;
}

/**
 * Print the AI session prompt for brainstorming or advancing one project.
 * `--mode` and the project are checked first, before the vault is resolved or
 * any file is read; `runWithServices` then makes the services. Reads only;
 * writes nothing to the vault or ~/.tcorc.
 */
export async function projectTalkCommand(
  runWithServices: (fn: (services: ServiceContainer) => Promise<void>) => Promise<void>,
  query: string,
  options: ProjectTalkOptions,
): Promise<void> {
  let request: TalkRequest;
  try {
    request = parseTalkRequest('Project', query, options.mode);
  } catch (err) {
    failCommand(err, { json: options.json });
    return;
  }
  await runWithServices(async services => {
    try {
      printTalkResult(await services.talkService.projectTalk(request), options.json);
    } catch (err) {
      failCommand(err, { json: options.json });
    }
  });
}
