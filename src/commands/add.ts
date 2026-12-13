import type { ServiceContainer } from '../cli.js';
import {
  collectTaskActionTokens, parseTaskActionTokens, resolvePendingTaskActions, revalidateResolvedTaskActions,
  type TaskActionToken,
} from '../services/taskActionInput.js';
import { goalsFolderOf } from '../services/GoalService.js';
import { chooseTaskGoal, chooseTaskGoalAgain, goalRef, newTaskGoal, type TaskGoalChoice } from '../services/taskGoal.js';
import {
  chooseParentTask, inheritedParentProject, parentTaskRef, parentTaskValue, revalidateParentTaskChoice,
  type ParentTaskChosen,
} from '../services/taskParent.js';
import { aiTaskNotice, isAiTask } from '../utils/aiTask.js';
import {
  aiTaskBody, checkedAiTaskFrontmatter, checkPrompt, parseAiTaskHost, storedPrompt, tokenizeArgString, type AiTaskSpec,
} from '../utils/aiTaskNote.js';
import { resolveDate, isValidTime } from '../utils/date.js';
import { generateTaskId } from '../utils/id.js';
import { formatOutput } from '../utils/output.js';
import { resolveRecipeReference } from '../utils/recipeReference.js';
import { checkQuery, isSafeString, MAX_TASK_NAME_LENGTH, MAX_ESTIMATE_MINUTES, MAX_REMIND_MINUTES } from '../utils/security.js';
import { formatTaskActionsSummary, taskActionsFrontmatterLines } from '../utils/taskActions.js';
import { failCommand, TcoError } from '../utils/tcoError.js';
import { readTextInput, stdinReader } from '../utils/textInput.js';

export interface AddOptions {
  json: boolean;
  date?: string;
  time?: string;
  estimate?: number;
  project?: string;
  /** The task's goal by vault path, note name or display name. */
  goal?: string;
  /** Parent task selector (`tc-task-<id>`, `"running"`, or `"title:<name>"`). */
  parent?: string;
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
  actionUrl?: string[];
  openIn?: string[];
  actionAi?: string[];
  /** Exact CLI option order for action flags, recorded by Commander. */
  actionTokens?: readonly TaskActionToken[];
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
  now: Date = new Date(),
): Promise<void> {
  try {
    const hasPathSeparator = /[\\/]/.test(name);
    const hasTraversalSegment = name.includes('..');
    if (hasPathSeparator || hasTraversalSegment) {
      throw new TcoError('invalid_argument', `Invalid task name: "${name}". Task name must not contain "/", "\\\\", or "..".`);
    }

    if (!isSafeString(name)) {
      throw new TcoError('invalid_argument', 'Invalid task name: contains control characters. Task name must not contain control characters or null bytes.');
    }

    if (name.length > MAX_TASK_NAME_LENGTH) {
      throw new TcoError('invalid_argument', `Invalid task name: too long (${name.length} chars). Maximum is ${MAX_TASK_NAME_LENGTH} characters.`);
    }

    const dateKey = resolveDate(options.date);
    const taskId = generateTaskId();
    // Build frontmatter
    const frontmatter: Record<string, unknown> = {
      target_date: dateKey,
      taskId,
      tags: ['task'],
    };

    if (options.time) {
      // Validate HH:mm format with range check (0-23 hours, 0-59 minutes)
      if (!isValidTime(options.time)) {
        throw new TcoError('invalid_argument', `Invalid time format: "${options.time}". Use HH:mm (0-23 hours, 0-59 minutes).`);
      }
      frontmatter.scheduled_time = options.time;
    }

    if (options.estimate !== undefined) {
      if (!Number.isFinite(options.estimate) || options.estimate < 0 || options.estimate > MAX_ESTIMATE_MINUTES) {
        throw new TcoError('invalid_argument', `Invalid estimate value: "${options.estimate}". Must be 0-${MAX_ESTIMATE_MINUTES} minutes.`);
      }
      frontmatter.estimatedMinutes = options.estimate;
    }

    if (options.project) {
      frontmatter.project = options.project;
    }

    // Calculate reminder_time from --remind and --time
    if (options.remind !== undefined) {
      if (!options.time) {
        throw new TcoError('invalid_argument', '--remind requires --time to be set.');
      }

      if (!Number.isFinite(options.remind) || options.remind < 0 || options.remind > MAX_REMIND_MINUTES) {
        throw new TcoError('invalid_argument', `Invalid remind value: "${options.remind}". Must be 0-${MAX_REMIND_MINUTES} minutes.`);
      }

      const [h, m] = options.time.split(':').map(Number);
      const totalMinutes = h * 60 + m - options.remind;
      if (totalMinutes < 0) {
        throw new TcoError('invalid_argument', 'Reminder time would be before midnight. Adjust --remind value.');
      }
      const rh = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
      const rm = String(totalMinutes % 60).padStart(2, '0');
      frontmatter.reminder_time = `${rh}:${rm}`;
    }

    const taskFolderPath = services.pathService.getTaskFolderPath();

    // Before the AI request: its stdin is not drained for a goal, parent, or action refused anyway.
    let goal: TaskGoalChoice | undefined;
    if (options.goal !== undefined) {
      goal = await chooseTaskGoal(services.goalService, checkQuery('--goal', options.goal));
    }

    const candidateFilePath = nextAvailableTaskFilePath(services.vault, taskFolderPath, name);
    let parentChoice: ParentTaskChosen | undefined;
    if (options.parent !== undefined) {
      parentChoice = await chooseParentTask(services, options.parent, {
        childFilePath: candidateFilePath,
        isNewChild: true,
        now,
      });
      if (options.project === undefined && options.goal === undefined) {
        inheritedParentProject(parentChoice.parent, candidateFilePath, parentChoice.vaultFiles);
      }
    }

    const pendingActions = parseTaskActionTokens(collectTaskActionTokens(options));
    const actions = await resolvePendingTaskActions(services, pendingActions, { now });

    const request = await aiTaskRequest(services, options, readStdin);
    const ai = request && { ...request, ...checkedAiTaskFrontmatter(request.spec) };

    if (goal && options.promptFile === '-') {
      goal = await chooseTaskGoalAgain(services.goalService, goal);
    }
    if (options.promptFile === '-' && actions.some(action => action.type === 'run_ai_task')) {
      await revalidateResolvedTaskActions(services, actions);
    }

    // Named after everything is checked and read (a prompt on stdin can take a while), so the name is still free.
    const filePath = nextAvailableTaskFilePath(services.vault, taskFolderPath, name);
    if (parentChoice && (options.promptFile === '-' || filePath !== candidateFilePath)) {
      const revalidated = await revalidateParentTaskChoice(services, parentChoice, {
        childFilePath: filePath,
        isNewChild: true,
      });
      if (revalidated.parent) parentChoice = revalidated;
    }

    const bodyContent = ai ? aiTaskBody(name, ai.prompt) : `\n# ${name}\n`;

    let parentLines: readonly string[] | undefined;
    let inheritedDirectGoal = false;
    if (parentChoice) {
      parentLines = parentTaskValue(parentChoice.parent.filePath, filePath, parentChoice.vaultFiles).lines;
      if (options.project === undefined && options.goal === undefined) {
        const inherited = inheritedParentProject(parentChoice.parent, filePath, parentChoice.vaultFiles);
        if (inherited.project !== undefined) {
          frontmatter.project = inherited.project;
        } else if (inherited.projectPath !== undefined) {
          frontmatter.project_path = inherited.projectPath;
        }
        if (services.goalService.isEnabled()) {
          const loaded = await services.goalService.loadGoalNotes();
          const resolvedParentGoal = await services.goalService.resolveTaskGoal(
            parentChoice.parent.filePath,
            parentChoice.parent.frontmatter,
            loaded,
          );
          if (resolvedParentGoal && resolvedParentGoal.source === 'task') {
            goal = { goal: resolvedParentGoal.goal, goalsFolder: goalsFolderOf(loaded), loaded };
            inheritedDirectGoal = true;
          }
        }
      }
    }

    const goalLines = goal?.goal
      ? await newTaskGoal(services.goalService, goal, filePath, frontmatter, { keepOwnGoalWhenMatchingProject: inheritedDirectGoal })
      : undefined;
    const actionLines = taskActionsFrontmatterLines(actions);

    await services.frontmatterService.createFile(filePath, frontmatter, bodyContent, [
      ...ai?.lines ?? [],
      ...goalLines?.lines ?? [],
      ...parentLines ?? [],
      ...actionLines,
    ]);

    const parentRef = parentChoice ? parentTaskRef(parentChoice) : undefined;
    const aiFields = ai && {
      isAiTask: isAiTask(ai.frontmatter),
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
        ...(goal && goalLines ? { goal: goalRef(goal), warnings: goalLines.warnings } : {}),
        ...(parentRef ? { parent: parentRef } : {}),
        ...(actions.length > 0 ? { actions } : {}),
      }, true));
    } else {
      console.log(`Created task: ${name}`);
      console.log(`  ID: ${taskId}`);
      console.log(`  Date: ${dateKey}`);
      console.log(`  File: ${filePath}`);
      if (frontmatter.scheduled_time) console.log(`  Time: ${frontmatter.scheduled_time}`);
      if (frontmatter.reminder_time) console.log(`  Reminder: ${frontmatter.reminder_time}`);
      if (goal?.goal) {
        const via = goalLines?.lines.length === 0 ? ', through its project' : '';
        console.log(`  Goal: ${goal.goal.name} (${goal.goal.path}${via})`);
      }
      if (parentRef) console.log(`  Parent: ${parentRef.title} (${parentRef.taskId})`);
      if (actions.length > 0) console.log(`  Actions: ${formatTaskActionsSummary(actions)}`);
      for (const warning of goalLines?.warnings ?? []) console.log(`Warning: ${warning.message}`);
      if (ai) console.log(aiTaskNotice(ai.spec.host, frontmatter.scheduled_time as string | undefined));
    }
  } catch (err) {
    failCommand(err, { json: options.json });
  }
}

/** Pick the next free vault path in `taskFolderPath` for `name`: `name.md`, `name (1).md`, ... */
function nextAvailableTaskFilePath(
  vault: Pick<ServiceContainer['vault'], 'fileExists'>,
  taskFolderPath: string,
  name: string,
): string {
  let fileName = name;
  let counter = 1;
  while (vault.fileExists(`${taskFolderPath}/${fileName}.md`)) {
    fileName = `${name} (${counter})`;
    counter++;
  }
  return `${taskFolderPath}/${fileName}.md`;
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
async function promptOf(options: AddOptions, readStdin: () => Promise<string>): Promise<string> {
  if (options.prompt !== undefined && options.promptFile !== undefined) {
    throw new TcoError('invalid_argument', '--prompt and --prompt-file cannot be used together.');
  }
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
