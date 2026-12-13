import { parseTaskSelector, resolveTaskSelector, type TaskSelectorServices } from './taskSelector.js';
import { isAiTask } from '../utils/aiTask.js';
import { validateTaskActionUrl, type TaskAction, type TaskActionOpenIn } from '../utils/taskActions.js';
import { displayTitle, taskNoteName } from '../utils/taskTitle.js';
import { TcoError, UsageError } from '../utils/tcoError.js';

/** Raw action-option token recorded in exact command-line order. */
export type TaskActionToken =
  | { kind: 'url'; value: string } |
  { kind: 'open-in'; value: string } |
  { kind: 'ai'; value: string };

/** Parsed action spec before AI task selectors are resolved against the vault. */
export type PendingTaskAction =
  | { type: 'open_url'; url: string; openIn: TaskActionOpenIn } |
  { type: 'run_ai_task'; selector: string };

export interface ActionCliOptions {
  actionUrl?: readonly string[];
  openIn?: readonly string[];
  actionAi?: readonly string[];
  /** Exact CLI option order recorded by Commander; falls back to the arrays above for direct callers. */
  actionTokens?: readonly TaskActionToken[];
}

/** Build the ordered token stream from Commander's recorded tokens or direct-call option arrays. */
export function collectTaskActionTokens(options: ActionCliOptions): TaskActionToken[] {
  if (options.actionTokens !== undefined) {
    return [...options.actionTokens];
  }
  const tokens: TaskActionToken[] = [];
  const urls = options.actionUrl ?? [];
  const openIns = options.openIn ?? [];
  const ais = options.actionAi ?? [];
  if (urls.length === 0 && openIns.length > 0) {
    for (const value of openIns) tokens.push({ kind: 'open-in', value });
  } else if (openIns.length === 1 && urls.length > 1) {
    tokens.push({ kind: 'open-in', value: openIns[0] });
    for (const value of urls) tokens.push({ kind: 'url', value });
  } else {
    for (let i = 0; i < urls.length; i++) {
      tokens.push({ kind: 'url', value: urls[i] });
      if (i < openIns.length) tokens.push({ kind: 'open-in', value: openIns[i] });
    }
    for (let i = urls.length; i < openIns.length; i++) {
      tokens.push({ kind: 'open-in', value: openIns[i] });
    }
  }
  for (const value of ais) tokens.push({ kind: 'ai', value });
  return tokens;
}

function parseOpenInValue(raw: string): TaskActionOpenIn {
  if (raw === 'obsidian' || raw === 'browser') return raw;
  throw new UsageError(`Invalid --open-in value: "${raw}". Expected "obsidian" or "browser".`);
}

/**
 * Parse and validate an ordered list of `--action-url`, `--open-in`, and `--action-ai` tokens.
 * Preserves exact CLI order, binds `--open-in` unambiguously, validates URLs and AI task selectors.
 */
export function parseTaskActionTokens(tokens: readonly TaskActionToken[]): PendingTaskAction[] {
  if (tokens.length === 0) return [];

  for (const token of tokens) {
    if (token.kind === 'open-in') parseOpenInValue(token.value);
  }

  const firstUrlIndex = tokens.findIndex(token => token.kind === 'url');
  const openInIndices = tokens.reduce<number[]>((acc, token, index) => {
    if (token.kind === 'open-in') acc.push(index);
    return acc;
  }, []);

  if (firstUrlIndex === -1 && openInIndices.length > 0) {
    throw new UsageError('--open-in requires --action-url.');
  }

  const leadingOpenInIndices = openInIndices.filter(index => index < firstUrlIndex);
  let defaultOpenIn: TaskActionOpenIn = 'obsidian';
  let useLeadingDefault = false;

  if (leadingOpenInIndices.length > 0) {
    if (leadingOpenInIndices.length > 1) {
      throw new UsageError('Multiple --open-in options before --action-url are not allowed.');
    }
    if (openInIndices.length > 1) {
      throw new UsageError('Cannot combine a leading --open-in with additional --open-in options after --action-url.');
    }
    const leadingIndex = leadingOpenInIndices[0];
    if (leadingIndex > 0 && tokens[leadingIndex - 1].kind === 'ai') {
      throw new UsageError('--open-in cannot immediately follow --action-ai.');
    }
    defaultOpenIn = parseOpenInValue(tokens[leadingIndex].value);
    useLeadingDefault = true;
  }

  const actions: PendingTaskAction[] = [];
  let lastKind: TaskActionToken['kind'] | null = null;
  let lastUrlAction: Extract<PendingTaskAction, { type: 'open_url' }> | null = null;

  for (const token of tokens) {
    if (token.kind === 'open-in') {
      if (useLeadingDefault) {
        lastKind = 'open-in';
        continue;
      }
      if (lastKind === 'ai') {
        throw new UsageError('--open-in cannot immediately follow --action-ai.');
      }
      if (lastKind === 'open-in') {
        throw new UsageError('Multiple --open-in options for the same --action-url are not allowed.');
      }
      if (lastKind !== 'url' || !lastUrlAction) {
        throw new UsageError('--open-in must immediately follow --action-url.');
      }
      lastUrlAction.openIn = parseOpenInValue(token.value);
      lastKind = 'open-in';
      continue;
    }

    if (token.kind === 'url') {
      const url = validateTaskActionUrl(token.value);
      const entry: Extract<PendingTaskAction, { type: 'open_url' }> = {
        type: 'open_url',
        url,
        openIn: defaultOpenIn,
      };
      actions.push(entry);
      lastUrlAction = entry;
      lastKind = 'url';
      continue;
    }

    parseTaskSelector(token.value);
    actions.push({ type: 'run_ai_task', selector: token.value });
    lastKind = 'ai';
  }

  return actions;
}

export interface ResolveTaskActionsOptions {
  /** Task ID being edited; refused if referenced in `--action-ai` (mirrors TaskActionsFields.excludePath). */
  excludeTaskId?: string;
  now?: Date;
}

/** Verify no `run_ai_task` action starts the task itself. */
export function assertNoSelfTaskAction(taskId: string, actions: readonly TaskAction[] | undefined): void {
  if (!actions) return;
  for (const action of actions) {
    if (action.type === 'run_ai_task' && action.taskId === taskId) {
      throw new TcoError('conflict', `Task ${taskId} cannot start itself in --action-ai.`);
    }
  }
}

/**
 * Resolve pending actions against the vault: checks that every `--action-ai` target
 * resolves to an existing AI task (`ai_task: true`) and is not `excludeTaskId`.
 */
export async function resolvePendingTaskActions(
  services: TaskSelectorServices,
  pending: readonly PendingTaskAction[],
  options: ResolveTaskActionsOptions = {},
): Promise<TaskAction[]> {
  const resolved: TaskAction[] = [];
  for (const item of pending) {
    if (item.type === 'open_url') {
      resolved.push(item);
      continue;
    }
    const { taskId: resolvedAiTaskId } = await resolveTaskSelector(services, item.selector, {
      scope: 'task',
      now: options.now,
    });
    const target = await services.taskMutationService.findTaskByTaskId(resolvedAiTaskId);
    if (!target) {
      throw new TcoError('not_found', `Task not found: ${resolvedAiTaskId}`);
    }
    if (options.excludeTaskId !== undefined && resolvedAiTaskId === options.excludeTaskId) {
      throw new TcoError('conflict', `Task ${options.excludeTaskId} cannot start itself in --action-ai.`);
    }
    if (!isAiTask(target.frontmatter)) {
      const targetTitle = displayTitle({ frontmatter: target.frontmatter, name: taskNoteName(target.filePath) });
      throw new TcoError('ai_task', `${targetTitle} is not an AI task.`);
    }
    resolved.push({ type: 'run_ai_task', taskId: resolvedAiTaskId });
  }
  return resolved;
}

/**
 * Re-verify resolved `run_ai_task` targets after a slow stdin read: a target note
 * may have been deleted or turned into a human task while waiting on stdin.
 */
export async function revalidateResolvedTaskActions(
  services: Pick<TaskSelectorServices, 'taskMutationService'>,
  actions: readonly TaskAction[] | undefined,
  options: { excludeTaskId?: string } = {},
): Promise<void> {
  if (!actions) return;
  for (const action of actions) {
    if (action.type !== 'run_ai_task') continue;
    const target = await services.taskMutationService.findTaskByTaskId(action.taskId);
    if (!target) {
      throw new TcoError('not_found', `Task not found: ${action.taskId}`);
    }
    if (options.excludeTaskId !== undefined && action.taskId === options.excludeTaskId) {
      throw new TcoError('conflict', `Task ${options.excludeTaskId} cannot start itself in --action-ai.`);
    }
    if (!isAiTask(target.frontmatter)) {
      const targetTitle = displayTitle({ frontmatter: target.frontmatter, name: taskNoteName(target.filePath) });
      throw new TcoError('ai_task', `${targetTitle} is not an AI task.`);
    }
  }
}
