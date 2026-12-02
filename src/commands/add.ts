import type { ServiceContainer } from '../cli.js';
import { isAiTask } from '../utils/aiTask.js';
import {
  AI_TASK_HOSTS, aiTaskBody, aiTaskFrontmatterLines, isAiTaskHost, storedPrompt, tokenizeArgString, type AiTaskSpec,
} from '../utils/aiTaskNote.js';
import { resolveDate, isValidTime } from '../utils/date.js';
import { generateTaskId } from '../utils/id.js';
import { formatOutput } from '../utils/output.js';
import { resolveRecipeReference } from '../utils/recipeReference.js';
import { isSafeString, MAX_TASK_NAME_LENGTH, MAX_ESTIMATE_MINUTES, MAX_REMIND_MINUTES } from '../utils/security.js';
import { readTextInput, stdinReader } from '../utils/textInput.js';

export interface AddOptions {
  json: boolean;
  date?: string;
  time?: string;
  estimate?: number;
  project?: string;
  remind?: number;
  /** Make it an AI task (the plugin's `ai_task: true`); the options below need it. */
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

const PROMPT_FILE = { option: '--prompt-file', noun: 'prompt' };

export async function addCommand(
  services: ServiceContainer,
  name: string,
  options: AddOptions = { json: false },
  readStdin: () => Promise<string> = stdinReader(PROMPT_FILE),
): Promise<void> {
  const fail = (msg: string): void => {
    if (options.json) {
      console.log(formatOutput({ success: false, error: msg }, true));
    } else {
      console.error(msg);
    }
    process.exit(1);
  };

  const hasPathSeparator = /[\\/]/.test(name);
  const hasTraversalSegment = name.includes('..');
  if (hasPathSeparator || hasTraversalSegment) {
    return fail(`Invalid task name: "${name}". Task name must not contain "/", "\\\\", or "..".`);
  }

  if (!isSafeString(name)) {
    return fail(`Invalid task name: contains control characters. Task name must not contain control characters or null bytes.`);
  }

  if (name.length > MAX_TASK_NAME_LENGTH) {
    return fail(`Invalid task name: too long (${name.length} chars). Maximum is ${MAX_TASK_NAME_LENGTH} characters.`);
  }

  const dateKey = resolveDate(options.date);
  const taskId = generateTaskId();
  const taskFolderPath = services.pathService.getTaskFolderPath();

  // Ensure unique filename
  let fileName = name;
  let counter = 1;
  while (services.vault.fileExists(`${taskFolderPath}/${fileName}.md`)) {
    fileName = `${name} (${counter})`;
    counter++;
  }

  const filePath = `${taskFolderPath}/${fileName}.md`;

  // Build frontmatter
  const frontmatter: Record<string, unknown> = {
    target_date: dateKey,
    taskId,
    tags: ['task'],
  };

  if (options.time) {
    // Validate HH:mm format with range check (0-23 hours, 0-59 minutes)
    if (!isValidTime(options.time)) {
      return fail(`Invalid time format: "${options.time}". Use HH:mm (0-23 hours, 0-59 minutes).`);
    }
    frontmatter.scheduled_time = options.time;
  }

  if (options.estimate !== undefined) {
    if (!Number.isFinite(options.estimate) || options.estimate < 0 || options.estimate > MAX_ESTIMATE_MINUTES) {
      return fail(`Invalid estimate value: "${options.estimate}". Must be 0-${MAX_ESTIMATE_MINUTES} minutes.`);
    }
    frontmatter.estimatedMinutes = options.estimate;
  }

  if (options.project) {
    frontmatter.project = options.project;
  }

  // Calculate reminder_time from --remind and --time
  if (options.remind !== undefined) {
    if (!options.time) {
      return fail('--remind requires --time to be set.');
    }

    if (!Number.isFinite(options.remind) || options.remind < 0 || options.remind > MAX_REMIND_MINUTES) {
      return fail(`Invalid remind value: "${options.remind}". Must be 0-${MAX_REMIND_MINUTES} minutes.`);
    }

    const [h, m] = options.time.split(':').map(Number);
    const totalMinutes = h * 60 + m - options.remind;
    if (totalMinutes < 0) {
      return fail(`Reminder time would be before midnight. Adjust --remind value.`);
    }
    const rh = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
    const rm = String(totalMinutes % 60).padStart(2, '0');
    frontmatter.reminder_time = `${rh}:${rm}`;
  }

  let ai: { spec: AiTaskSpec; prompt: string } | undefined;
  try {
    ai = await aiTaskRequest(services, options, readStdin);
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }

  const bodyContent = ai ? aiTaskBody(name, ai.prompt) : `\n# ${name}\n`;

  await services.frontmatterService.createFile(filePath, frontmatter, bodyContent, ai ? aiTaskFrontmatterLines(ai.spec) : []);

  // The AI fields are read back from the note, as every other command reads it.
  const aiFields = ai && {
    isAiTask: isAiTask((await services.frontmatterService.parseFrontmatter(filePath)).data),
    ai: {
      host: ai.spec.host,
      args: ai.spec.args,
      cwd: ai.spec.cwd ?? null,
      recipe: ai.spec.recipePath ?? null,
      promptLength: storedPrompt(ai.prompt).length,
    },
  };

  if (options.json) {
    console.log(formatOutput({
      success: true,
      taskId,
      name,
      filePath,
      date: dateKey,
      scheduledTime: frontmatter.scheduled_time,
      reminderTime: frontmatter.reminder_time,
      ...aiFields,
    }, true));
  } else {
    console.log(`Created task: ${name}`);
    console.log(`  ID: ${taskId}`);
    console.log(`  Date: ${dateKey}`);
    console.log(`  File: ${filePath}`);
    if (frontmatter.scheduled_time) console.log(`  Time: ${frontmatter.scheduled_time}`);
    if (frontmatter.reminder_time) console.log(`  Reminder: ${frontmatter.reminder_time}`);
    if (ai) console.log(aiTaskNotice(ai.spec.host, frontmatter.scheduled_time as string | undefined));
  }
}

/**
 * The one line under a created AI task: tco wrote the data only. The plugin
 * runs it, and only with Pro, which tco does not check.
 */
function aiTaskNotice(host: string, time: string | undefined): string {
  const auto = time ? `, or the plugin runs it at ${time} while Obsidian is open` : '';
  return `  AI task (${host}): tco does not start it. Run it with ▶ in TaskChute in Obsidian ` +
    `(turn on AI tasks in the Pro settings)${auto}.`;
}

/**
 * The AI-task part of `tco add`, checked before anything is written: undefined
 * without --ai (then no AI option may be given), else the spec and the prompt.
 */
async function aiTaskRequest(
  services: ServiceContainer,
  options: AddOptions,
  readStdin: () => Promise<string>,
): Promise<{ spec: AiTaskSpec; prompt: string } | undefined> {
  const given = (Object.keys(AI_OPTIONS) as Array<keyof typeof AI_OPTIONS>).filter(key => options[key] !== undefined);
  if (!options.ai) {
    if (given.length > 0) throw new Error(`${given.map(key => AI_OPTIONS[key]).join(', ')} require --ai.`);
    return undefined;
  }

  const host = options.host ?? 'claude';
  if (!isAiTaskHost(host)) throw new Error(`Invalid --host "${host}". Use one of: ${AI_TASK_HOSTS.join(', ')}.`);
  const spec: AiTaskSpec = { host, args: tokenizeArgString(options.args ?? '') };

  if (options.cwd !== undefined) {
    const cwd = options.cwd.trim();
    if (cwd === '') throw new Error('--cwd must not be empty.');
    if (!isSafeString(cwd)) throw new Error('--cwd must not contain control characters.');
    spec.cwd = cwd;
  }

  if (options.recipe !== undefined) {
    const recipe = resolveRecipeReference(
      options.recipe,
      services.pathService.getRecipeFolderPath(),
      path => services.vault.fileExists(path),
    );
    if ('error' in recipe) throw new Error(recipe.error);
    spec.recipePath = recipe.path;
  }

  return { spec, prompt: await promptOf(options, readStdin) };
}

/** --prompt as given, or --prompt-file's text without the line break that ends the file. */
async function promptOf(options: AddOptions, readStdin: () => Promise<string>): Promise<string> {
  if (options.prompt !== undefined && options.promptFile !== undefined) {
    throw new Error('--prompt and --prompt-file cannot be used together.');
  }
  let prompt = options.prompt ?? '';
  if (options.promptFile !== undefined) {
    const text = await readTextInput(PROMPT_FILE, options.promptFile, readStdin);
    // An AI task without a prompt is spelled out by leaving both off; an empty file or pipe is more likely a mistake.
    if (text === '') {
      const source = options.promptFile === '-' ? 'got nothing on stdin' : `"${options.promptFile}" is empty`;
      throw new Error(`--prompt-file ${source}; leave out --prompt-file for an AI task without a prompt.`);
    }
    prompt = text.replace(/\r?\n$/, '');
  }
  if (prompt.includes('\0')) throw new Error('The prompt must not contain null bytes.');
  return prompt;
}
