import type { ServiceContainer } from '../cli.js';
import { isTalkMode, TALK_MODES } from '../services/TalkService.js';
import { formatOutput } from '../utils/output.js';
import { failCommand, TcoError } from '../utils/tcoError.js';

export interface ProjectTalkOptions {
  json: boolean;
  mode?: string;
}

/**
 * Print the AI session prompt for brainstorming or advancing one project.
 * Reads only; writes nothing to the vault or ~/.tcorc.
 */
export async function projectTalkCommand(
  services: ServiceContainer,
  query: string,
  options: ProjectTalkOptions = { json: false },
): Promise<void> {
  try {
    const mode = options.mode ?? 'brainstorm';
    if (!isTalkMode(mode)) {
      throw new TcoError('invalid_argument', `--mode must be one of ${TALK_MODES.join(', ')} (got "${mode}").`);
    }
    const result = await services.talkService.projectTalk(query, mode);
    if (options.json) {
      console.log(formatOutput({
        success: true,
        prompt: result.prompt,
        target: result.target,
        mode: result.mode,
        warnings: result.warnings,
      }, true));
    } else {
      console.log(result.prompt);
      if (result.warnings.length > 0) {
        console.error(`tco: ${result.warnings.length} warning(s): run with --json to see them.`);
      }
    }
  } catch (err) {
    failCommand(err, { json: options.json });
  }
}
