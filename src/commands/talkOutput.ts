import type { TalkResult } from '../services/TalkService.js';
import { formatOutput } from '../utils/output.js';

/** The prompt alone on stdout (or the whole result with --json); a warning count on stderr. */
export function printTalkResult(result: TalkResult, json: boolean): void {
  if (json) {
    console.log(formatOutput({
      success: true,
      prompt: result.prompt,
      target: result.target,
      mode: result.mode,
      warnings: result.warnings,
    }, true));
    return;
  }
  console.log(result.prompt);
  if (result.warnings.length > 0) {
    console.error(`tco: ${result.warnings.length} warning(s): run with --json to see them.`);
  }
}
