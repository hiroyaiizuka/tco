import type { ServiceContainer } from '../cli.js';
import type { EditedAiTask, EditRequest, EditResult, NoteFields } from '../services/TaskEditService.js';
import { normalizeReminderTime } from '../services/FrontmatterService.js';
import {
  assertNoSelfTaskAction, collectTaskActionTokens, parseTaskActionTokens, resolvePendingTaskActions,
  revalidateResolvedTaskActions, type PendingTaskAction, type TaskActionToken,
} from '../services/taskActionInput.js';
import { PARENT_TASK_KEY } from '../services/goalConfig.js';
import { chooseTaskGoal, chooseTaskGoalAgain } from '../services/taskGoal.js';
import { assertObsidianEditTarget, chooseParentTask, revalidateParentTaskChoice } from '../services/taskParent.js';
import type { FoundTask } from '../services/TaskMutationService.js';
import { isRunPlace } from '../services/TaskLoaderService.js';
import { parseTaskSelector, resolveTaskSelector } from '../services/taskSelector.js';
import { aiTaskNotice } from '../utils/aiTask.js';
import type { AiEdit } from '../utils/aiTaskEdit.js';
import { checkPrompt, parseAiTaskHost, tokenizeArgString } from '../utils/aiTaskNote.js';
import { formatDate } from '../utils/date.js';
import { parseStrictInteger } from '../utils/number.js';
import { formatOutput } from '../utils/output.js';
import { checkQuery, checkText, isSafeString, MAX_ESTIMATE_MINUTES } from '../utils/security.js';
import { formatTaskActionsSummary, TASK_ACTIONS_KEY } from '../utils/taskActions.js';
import { failCommand, TcoError, UsageError } from '../utils/tcoError.js';
import { readTextInput, stdinReader } from '../utils/textInput.js';

const BODY_FILE = { option: '--body-file', noun: 'body' };
const PROMPT_FILE = { option: '--prompt-file', noun: 'prompt' };

export interface EditOptions {
  json: boolean;
  title?: string;
  /** `false` is --no-time; likewise for estimate and project. */
  time?: string | false;
  estimate?: string | false;
  project?: string | false;
  /** The task's own goal by vault path, note name or display name; `false` is --no-goal. */
  goal?: string | false;
  /** Parent task selector (`tc-task-<id>`, `"running"`, or `"title:<name>"`). */
  parent?: string;
  /** `true` is --no-parent (remove `parent_task`). */
  noParent?: boolean;
  body?: string;
  bodyFile?: string;
  /** `true` is --ai (make it an AI task), `false` is --no-ai (back to a human task). */
  ai?: boolean;
  host?: string;
  /** One shell-like string, written as its argv tokens; '' removes ai_task_args. */
  args?: string;
  /** '' removes ai_task_cwd. */
  cwd?: string;
  prompt?: string;
  promptFile?: string;
  actionUrl?: string[];
  openIn?: string[];
  actionAi?: string[];
  /** `true` is --no-action (remove `task_actions`). */
  noAction?: boolean;
  /** Exact CLI option order for action flags, recorded by Commander. */
  actionTokens?: readonly TaskActionToken[];
  /** Every option given on the command line, by commander name ('time', 'no-time', …), to catch a set and a clear of one field. */
  given?: ReadonlySet<string>;
  /** Printed after the error when no field is given (human output only). */
  help?: string;
}

const PAIRS = ['time', 'estimate', 'project', 'goal', 'parent', 'ai'] as const;

const AI_OPTIONS = { host: '--host', args: '--args', cwd: '--cwd', prompt: '--prompt', promptFile: '--prompt-file' } as const;

/**
 * Change a task note's display title, scheduled time, estimate, project, own
 * goal, body or AI-task settings; the file name stays. `readStdin` serves the one `-` file option.
 */
export async function editCommand(
  services: ServiceContainer,
  taskId: string,
  options: EditOptions = { json: false },
  readStdin: () => Promise<string> = stdinReader(options.promptFile === '-' ? PROMPT_FILE : BODY_FILE),
  now: Date = new Date(),
): Promise<void> {
  try {
    parseTaskSelector(taskId);
    const parsed = parseEditOptions(options);
    const { taskId: resolvedTaskId, chosen } = await resolveTaskSelector(services, taskId, { scope: 'task', changesTask: true, now });
    // Read once, before stdin, which may take long: a change to the note from here on is never written over.
    const task = chosen ?? await services.taskMutationService.findTaskByTaskId(resolvedTaskId);
    if (!task) throw new TcoError('not_found', `Task not found: ${resolvedTaskId}`);
    const request = await resolveEditRequest(parsed, options, readStdin, services, task, now);
    assertNoSelfTaskAction(resolvedTaskId, request.actions);
    const result = await services.taskEditService.edit(task, request);
    const warning = await autoRunWarning(services, result, now);
    if (options.json) {
      console.log(formatOutput({ success: true, action: 'edit', ...result, ...(warning ? { warning } : {}) }, true));
    } else {
      const warnings = [...(result.warnings ?? []).map(w => w.message), ...(warning ? [warning] : [])];
      console.log([describe(result), ...warnings.map(w => `Warning: ${w}`)].join('\n'));
    }
  } catch (err) {
    failCommand(err, { json: options.json, help: options.help });
  }
}

/**
 * After --ai made the note an AI task: when it has a scheduled time and is on
 * today's board, the plugin's automatic run (AiTaskAmbientScheduler, every
 * 60 s, for a time at or before now) will start it. The plugin's own type
 * change marks today's run as done (skipAmbientRunToday), but that ledger is
 * Obsidian's device-local storage, which tco does not reach.
 */
async function autoRunWarning(services: ServiceContainer, result: EditResult, now: Date): Promise<string | undefined> {
  // The plugin skips a time it cannot normalize, as here.
  const time = result.after.scheduledTime === null ? null : normalizeReminderTime(result.after.scheduledTime);
  if (!result.ai || !result.changed.includes('ai_task') || !time) return undefined;
  const fix = 'Clear the time with --no-time or move it with --time HH:mm now to avoid it.';
  let willNotStart: boolean;
  try {
    const day = await services.taskLoaderService.loadDay(formatDate(now), now);
    willNotStart = !day.instances.some(row => row.task.filePath === result.filePath) || isRunPlace(day, result.filePath);
  } catch {
    // The note is already written: say what may happen rather than report a failure.
    return `tco could not read today's board; if this task is on today and its scheduled_time ${time} has passed, ` +
      `the plugin may start the AI run within 60 seconds while Obsidian is open and Pro is enabled. ${fix}`;
  }
  // The plugin's run starts only when every row of the task today is idle (one started or done marks the day run).
  if (willNotStart) return undefined;
  const [hour, minute] = time.split(':').map(Number);
  if (hour * 60 + minute <= now.getHours() * 60 + now.getMinutes()) {
    return `This task has scheduled_time ${time} earlier than now; if Obsidian is open and Pro is enabled, ` +
      `the plugin may start the AI run within 60 seconds. ${fix}`;
  }
  return `This task has scheduled_time ${time} later today; if Obsidian is open and Pro is enabled, ` +
    `the plugin will start the AI run at ${time}. ${fix}`;
}

interface ParsedEditOptions {
  request: EditRequest;
  goalQuery?: string | null;
  parentSelector?: string;
  pendingActions?: PendingTaskAction[];
  hasFileInput: boolean;
}

/** Pure CLI-option validation (no vault I/O and no stdin reads). */
function parseEditOptions(options: EditOptions): ParsedEditOptions {
  const given = options.given ?? new Set<string>();
  for (const name of PAIRS) {
    if (given.has(name) && given.has(`no-${name}`)) {
      throw new UsageError(`--${name} and --no-${name} cannot be used together.`);
    }
  }
  if (options.noParent && options.parent !== undefined) {
    throw new UsageError('--parent and --no-parent cannot be used together.');
  }
  const actionTokens = collectTaskActionTokens(options);
  if (options.noAction && actionTokens.length > 0) {
    throw new UsageError('--no-action cannot be used with --action-url, --open-in, or --action-ai.');
  }
  if (options.body !== undefined && options.bodyFile !== undefined) {
    throw new UsageError('--body and --body-file cannot be used together.');
  }
  if (options.prompt !== undefined && options.promptFile !== undefined) {
    throw new UsageError('--prompt and --prompt-file cannot be used together.');
  }
  if (options.bodyFile === '-' && options.promptFile === '-') {
    throw new UsageError('--body-file - and --prompt-file - cannot both read stdin.');
  }

  const request: EditRequest = {};
  if (options.title !== undefined) request.title = checkText('--title', options.title);
  if (options.time === false) {
    request.scheduledTime = null;
  } else if (options.time !== undefined) {
    const time = normalizeReminderTime(options.time);
    if (!time) throw new TcoError('invalid_argument', `Invalid time format: "${options.time}". Use HH:mm (0-23 hours, 0-59 minutes).`);
    request.scheduledTime = time;
  }
  if (options.estimate === false) {
    request.estimatedMinutes = null;
  } else if (options.estimate !== undefined) {
    const minutes = parseStrictInteger(options.estimate);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_ESTIMATE_MINUTES) {
      throw new TcoError('invalid_argument', `Invalid estimate value: "${options.estimate}". Must be a whole number of minutes from 1 to ${MAX_ESTIMATE_MINUTES}.`);
    }
    request.estimatedMinutes = minutes;
  }
  if (options.project === false) {
    request.project = null;
  } else if (options.project !== undefined) {
    request.project = checkText('--project', options.project);
  }
  const goalQuery = options.goal === undefined
    ? undefined
    : (options.goal === false ? null : checkQuery('--goal', options.goal));

  let parentSelector: string | undefined;
  if (options.noParent) {
    request.parent = { parent: null };
  } else if (options.parent !== undefined) {
    parseTaskSelector(options.parent);
    parentSelector = options.parent;
  }

  let pendingActions: PendingTaskAction[] | undefined;
  if (options.noAction) {
    request.actions = [];
  } else if (actionTokens.length > 0) {
    pendingActions = parseTaskActionTokens(actionTokens);
  }

  const ai = parseAiEdit(options);
  if (ai) request.ai = ai;

  if (options.body !== undefined) {
    if (options.body.includes('\0')) throw new TcoError('invalid_argument', 'The body must not contain null bytes.');
    request.body = options.body === '' || options.body.endsWith('\n') ? options.body : `${options.body}\n`;
  }

  const hasFileInput = options.bodyFile !== undefined || options.promptFile !== undefined;
  if (
    Object.keys(request).length === 0 &&
    goalQuery === undefined &&
    parentSelector === undefined &&
    pendingActions === undefined &&
    !hasFileInput
  ) {
    throw new UsageError('Nothing to edit. Give at least one of --title, --time/--no-time, --estimate/--no-estimate, ' +
      '--project/--no-project, --goal/--no-goal, --parent/--no-parent, --body/--body-file, --ai/--no-ai, --host, --args, --cwd, --prompt/--prompt-file, ' +
      '--action-url, --action-ai, --no-action.');
  }
  return { request, goalQuery, parentSelector, pendingActions, hasFileInput };
}

/** Resolve vault lookups (goal, parent, --action-ai with self-check) before reading stdin, then revalidate after stdin. */
async function resolveEditRequest(
  parsed: ParsedEditOptions,
  options: EditOptions,
  readStdin: () => Promise<string>,
  services: ServiceContainer,
  task: FoundTask,
  now: Date,
): Promise<EditRequest> {
  const { request } = parsed;
  if (parsed.goalQuery !== undefined) {
    request.goal = await chooseTaskGoal(services.goalService, parsed.goalQuery);
  }
  if (parsed.parentSelector !== undefined) {
    request.parent = await chooseParentTask(services, parsed.parentSelector, {
      child: task,
      now,
    });
  } else if (options.noParent) {
    assertObsidianEditTarget(task.read.content, task.taskId);
  }
  if (parsed.pendingActions !== undefined) {
    request.actions = await resolvePendingTaskActions(services, parsed.pendingActions, {
      excludeTaskId: task.taskId,
      now,
    });
  }

  // Before --body-file / --prompt-file: stdin is not drained for a request refused above.
  if (options.promptFile !== undefined && request.ai?.kind === 'set') {
    request.ai.prompt = await readPromptFile(options.promptFile, readStdin);
  }
  if (options.bodyFile !== undefined) {
    const body = await readTextInput(BODY_FILE, options.bodyFile, readStdin);
    if (body.includes('\0')) throw new TcoError('invalid_argument', 'The body must not contain null bytes.');
    // Clearing the body is spelled out (--body ''); an empty file or pipe is more likely a mistake.
    if (body === '') {
      throw new TcoError('invalid_argument', `--body-file ${options.bodyFile === '-' ? 'got nothing on stdin' : `"${options.bodyFile}" is empty`}; use --body '' to clear the body.`);
    }
    request.body = body.endsWith('\n') ? body : `${body}\n`;
  }

  const readFromStdin = options.bodyFile === '-' || options.promptFile === '-';
  // What follows looks at the vault as it is now, so the task must still be the one read.
  if (readFromStdin) await services.vault.assertUnchanged(task.filePath, task.read);
  if (readFromStdin && request.goal) {
    request.goal = await chooseTaskGoalAgain(services.goalService, request.goal);
  }
  if (readFromStdin && request.parent) {
    request.parent = await revalidateParentTaskChoice(services, request.parent, { child: task });
  }
  if (readFromStdin && request.actions?.some(action => action.type === 'run_ai_task')) {
    await revalidateResolvedTaskActions(services, request.actions, { excludeTaskId: task.taskId });
  }
  return request;
}

/** Pure CLI validation of AI-task options (without reading --prompt-file yet). */
function parseAiEdit(options: EditOptions): AiEdit | undefined {
  const given = (Object.keys(AI_OPTIONS) as Array<keyof typeof AI_OPTIONS>).filter(key => options[key] !== undefined);
  if (options.ai === false) {
    if (given.length > 0) {
      throw new UsageError(`--no-ai cannot be used with ${given.map(key => AI_OPTIONS[key]).join(', ')}.`);
    }
    return { kind: 'to-human' };
  }
  if (options.ai === undefined && given.length === 0) return undefined;

  const edit: AiEdit = { kind: 'set', toAi: options.ai === true };
  if (options.host !== undefined) edit.host = parseAiTaskHost(options.host);
  // Only '' removes: a blank value is more likely an unset shell variable ("$DIR") than a request to remove.
  if (options.args !== undefined) {
    if (options.args.includes('\0')) throw new TcoError('invalid_argument', '--args must not contain null bytes.');
    const args = tokenizeArgString(options.args);
    if (options.args !== '' && args.length === 0) throw new TcoError('invalid_argument', '--args is blank; use --args \'\' to remove the arguments.');
    edit.args = args.length > 0 ? args : null;
  }
  if (options.cwd !== undefined) {
    const cwd = options.cwd.trim();
    if (options.cwd !== '' && cwd === '') throw new TcoError('invalid_argument', '--cwd is blank; use --cwd \'\' to remove the folder.');
    if (!isSafeString(cwd)) throw new TcoError('invalid_argument', '--cwd must not contain control characters.');
    edit.cwd = cwd === '' ? null : cwd;
  }
  if (options.prompt !== undefined) edit.prompt = checkPrompt(options.prompt);
  return edit;
}

/** --prompt-file's text without the line break that ends the file. */
async function readPromptFile(promptFile: string, readStdin: () => Promise<string>): Promise<string> {
  const text = await readTextInput(PROMPT_FILE, promptFile, readStdin);
  // Clearing the prompt is spelled out (--prompt ''); a file or pipe with no text is more likely a mistake.
  if (text.trim() === '') {
    const source = promptFile === '-' ? 'got no text on stdin' : `"${promptFile}" has no text`;
    throw new TcoError('invalid_argument', `--prompt-file ${source}; use --prompt '' to clear the prompt.`);
  }
  return checkPrompt(text.replace(/\r?\n$/, ''));
}

const SHOWN: Record<string, keyof NoteFields> = {
  title: 'title',
  scheduled_time: 'scheduledTime',
  estimatedMinutes: 'estimatedMinutes',
  project: 'project',
  goal: 'goal',
  [PARENT_TASK_KEY]: 'parentTask',
};

/** The AI settings each AI key holds after the edit, as the plugin reads them. */
const AI_SHOWN: Record<string, (ai: EditedAiTask) => string> = {
  ai_task: () => 'true',
  ai_task_host: ai => ai.host,
  ai_task_args: ai => (ai.args.length > 0 ? JSON.stringify(ai.args) : '(none)'),
  ai_task_cwd: ai => ai.cwd ?? '(none)',
};

/**
 * "title: old → new" per changed field, "body: 120 chars → 340 chars" for the
 * body (and the prompt in it), an AI key's value after the edit, and one line
 * for a switch of type.
 */
function describe(result: EditResult): string {
  if (result.changed.length === 0) return `No changes to ${result.taskId} (${result.filePath})`;
  const shown = (v: NoteFields[keyof NoteFields]): string => (v === null ? '(none)' : String(v));
  const lines = [`Edited ${result.taskId} (${result.filePath})`];
  for (const key of result.changed) {
    const field = SHOWN[key];
    if (key === PARENT_TASK_KEY && result.before.parentTask === null && result.after.parentTask === null) {
      lines.push(`  ${key}: removed`);
    } else if (field) {
      lines.push(`  ${key}: ${shown(result.before[field])} → ${shown(result.after[field])}`);
    } else if (key === 'target_date') {
      lines.push(`  ${key}: (none) → ${result.warnings?.find(w => w.code === 'target-date-written')?.targetDate}`);
    } else if (key === 'body') {
      lines.push(`  body: ${result.before.bodyLength} chars → ${result.after.bodyLength} chars`);
      if (result.ai || result.before.promptLength !== result.after.promptLength) {
        lines.push(`  prompt: ${result.before.promptLength} chars → ${result.after.promptLength} chars`);
      }
    } else if (key === TASK_ACTIONS_KEY) {
      if (result.before.actions.length === 0 && result.after.actions.length === 0) {
        lines.push(`  ${key}: removed`);
      } else {
        lines.push(`  ${key}: ${formatTaskActionsSummary(result.before.actions)} → ${formatTaskActionsSummary(result.after.actions)}`);
      }
    } else if (result.ai && key in AI_SHOWN) {
      lines.push(`  ${key}: ${AI_SHOWN[key](result.ai)}`);
    } else {
      lines.push(`  ${key}: removed`);
    }
  }
  if (result.ai && result.changed.includes('ai_task')) {
    lines.push(aiTaskNotice(result.ai.host, normalizeReminderTime(result.after.scheduledTime ?? '') ?? undefined));
  } else if (!result.ai && result.changed.includes('ai_task')) {
    lines.push('  Now a human task; the body, its Prompt section included, stays.');
  }
  return lines.join('\n');
}
