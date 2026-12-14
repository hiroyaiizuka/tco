import type { PathService } from '../services/PathService.js';
import type { VaultService } from '../services/VaultService.js';
import { checkPrompt, parseAiTaskHost, tokenizeArgString, type AiTaskSpec } from '../utils/aiTaskNote.js';
import { resolveRecipeReference } from '../utils/recipeReference.js';
import { isSafeString } from '../utils/security.js';
import { TcoError } from '../utils/tcoError.js';
import { readTextInput, type TextInputOption } from '../utils/textInput.js';

/** `tco add`'s AI-task options (they need --ai). */
export interface AiTaskOptions {
  ai?: boolean;
  host?: string;
  prompt?: string;
  promptFile?: string;
  /** One shell-like string, written as its argv tokens. */
  args?: string;
  cwd?: string;
  recipe?: string;
}

const AI_OPTIONS = {
  host: '--host',
  prompt: '--prompt',
  promptFile: '--prompt-file',
  args: '--args',
  cwd: '--cwd',
  recipe: '--recipe',
} as const;

export const PROMPT_FILE: TextInputOption = { option: '--prompt-file', noun: 'prompt' };

/**
 * The AI options checked on their own, before tco reads the vault or stdin: undefined without --ai
 * (then no AI option may be given), else the host, args and cwd.
 */
export function aiTaskSpecOf(options: AiTaskOptions): AiTaskSpec | undefined {
  const given = (Object.keys(AI_OPTIONS) as Array<keyof typeof AI_OPTIONS>).filter(key => options[key] !== undefined);
  if (!options.ai) {
    if (given.length > 0) {
      throw new TcoError('invalid_argument', `${given.map(key => AI_OPTIONS[key]).join(', ')} ${given.length === 1 ? 'requires' : 'require'} --ai.`);
    }
    return undefined;
  }

  const spec: AiTaskSpec = { host: parseAiTaskHost(options.host ?? 'claude'), args: tokenizeArgString(options.args ?? '') };

  if (options.cwd !== undefined) {
    const cwd = options.cwd.trim();
    if (cwd === '') throw new TcoError('invalid_argument', '--cwd must not be empty.');
    if (!isSafeString(cwd)) throw new TcoError('invalid_argument', '--cwd must not contain control characters.');
    spec.cwd = cwd;
  }
  if (options.prompt !== undefined && options.promptFile !== undefined) {
    throw new TcoError('invalid_argument', '--prompt and --prompt-file cannot be used together.');
  }
  if (options.prompt !== undefined) checkPrompt(options.prompt);
  return spec;
}

/** The AI task's reads, after everything else is checked: the recipe note, then the prompt (a file, or stdin). */
export async function readAiTaskRequest(
  services: { pathService: Pick<PathService, 'getRecipeFolderPath'>; vault: Pick<VaultService, 'listMarkdownFiles'> },
  checked: AiTaskSpec,
  options: AiTaskOptions,
  readStdin: () => Promise<string>,
): Promise<{ spec: AiTaskSpec; prompt: string }> {
  const spec = { ...checked };
  if (options.recipe !== undefined) {
    const folder = services.pathService.getRecipeFolderPath();
    // The plugin finds the note by its exact path: a file, in the letter case it has (macOS would match any case).
    const notes = new Set((await services.vault.listMarkdownFiles(folder)).map(path => path.normalize('NFC')));
    const recipe = resolveRecipeReference(options.recipe, folder, path => notes.has(path));
    if ('error' in recipe) throw new TcoError(recipe.code, recipe.error);
    spec.recipePath = recipe.path;
  }
  return { spec, prompt: await promptOf(options, readStdin) };
}

/** --prompt as given, or --prompt-file's text without the line break that ends the file. */
async function promptOf(options: AiTaskOptions, readStdin: () => Promise<string>): Promise<string> {
  let prompt = options.prompt ?? '';
  if (options.promptFile !== undefined) {
    const text = await readTextInput(PROMPT_FILE, options.promptFile, readStdin);
    // An AI task without a prompt is spelled out by leaving both off; an empty file or pipe is more likely a mistake.
    if (text === '') {
      const source = options.promptFile === '-' ? 'got nothing on stdin' : `"${options.promptFile}" is empty`;
      throw new TcoError('invalid_argument', `--prompt-file ${source}; leave out --prompt-file for an AI task without a prompt.`);
    }
    prompt = text.replace(/\r?\n$/, '');
  }
  return checkPrompt(prompt);
}
