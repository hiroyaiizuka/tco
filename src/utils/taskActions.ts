import { isDeepStrictEqual } from 'node:util';
import { stringify } from 'yaml';
import { loadFrontmatter, WrittenAs } from './noteText.js';
import { hasObsidianFrontMatter, readFrontMatter } from './obsidianFrontmatter.js';
import { isSafeString } from './security.js';
import { TcoError } from './tcoError.js';

/**
 * Task start actions (`task_actions`), aligned 1:1 with the TaskChute plugin's
 * `src/features/task-actions/TaskActionsConfig.ts` (LEV-338 / LEV-477).
 */

export const TASK_ACTIONS_KEY = 'task_actions';
export const TASK_ACTION_OPEN_IN_KEY = 'open_in';

export type TaskActionOpenIn = 'obsidian' | 'browser';

export interface OpenUrlTaskAction {
  type: 'open_url';
  url: string;
  openIn: TaskActionOpenIn;
}

export interface RunAiTaskAction {
  type: 'run_ai_task';
  taskId: string;
}

export type TaskAction = OpenUrlTaskAction | RunAiTaskAction;

const SUPPORTED_TRIGGERS = new Set<string>(['start']);
const BLOCKED_SCHEMES = new Set(['javascript', 'data', 'vbscript']);
const SCHEME_PATTERN = /^([a-z][a-z0-9+.-]*):/i;
const UNSAFE_URL_UNICODE = /[\u0080-\u009F\u2028\u2029]/u;

/** Read the start actions of a task, in order. Never throws (mirrors TaskActionsConfig.readTaskActions). */
export function readTaskActions(
  frontmatter: Record<string, unknown> | null | undefined,
): TaskAction[] {
  if (!frontmatter || typeof frontmatter !== 'object') return [];
  const raw = frontmatter[TASK_ACTIONS_KEY];
  if (!Array.isArray(raw)) return [];
  const actions: TaskAction[] = [];
  for (const entry of raw) {
    const action = readTaskAction(entry);
    if (action) actions.push(action);
  }
  return actions;
}

/**
 * Read `task_actions` using Obsidian's own YAML 1.2 parser (`yaml` v2), which
 * does not expand YAML 1.1 merge keys (`<<`). Falls back to `{}` / `[]` on
 * frontmatter YAML 1.2 cannot parse, matching Obsidian's metadataCache.
 */
export function readObsidianTaskActions(raw: string): {
  hasBlock: boolean;
  frontmatter: Record<string, unknown>;
  actions: TaskAction[];
} {
  const unbommed = raw.replace(/^\uFEFF/, '');
  if (!hasObsidianFrontMatter(unbommed)) {
    return { hasBlock: false, frontmatter: {}, actions: [] };
  }
  try {
    const frontmatter = readFrontMatter(unbommed);
    return { hasBlock: true, frontmatter, actions: readTaskActions(frontmatter) };
  } catch {
    return { hasBlock: false, frontmatter: {}, actions: [] };
  }
}

function readTaskAction(entry: unknown): TaskAction | null {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const record = entry as Record<string, unknown>;
  const trigger = record.trigger;
  if (trigger !== undefined && (typeof trigger !== 'string' || !SUPPORTED_TRIGGERS.has(trigger))) {
    return null;
  }
  switch (record.type) {
    case 'open_url': {
      const url = typeof record.url === 'string' ? record.url.trim() : '';
      if (!url) return null;
      const openIn: TaskActionOpenIn =
        record[TASK_ACTION_OPEN_IN_KEY] === 'browser' ? 'browser' : 'obsidian';
      return { type: 'open_url', url, openIn };
    }
    case 'run_ai_task': {
      const taskId = typeof record.taskId === 'string' ? record.taskId.trim() : '';
      return taskId ? { type: 'run_ai_task', taskId } : null;
    }
    default:
      return null;
  }
}

/**
 * The scheme of `url`, lower-cased, or null. Whitespace and control characters
 * are stripped first, as browsers do, so `\tjavascript:` is read as javascript.
 */
function taskActionUrlScheme(url: string): string | null {
  // eslint-disable-next-line no-control-regex -- stripping control characters matches TaskActionsConfig.ts
  const match = SCHEME_PATTERN.exec(url.replace(/[\u0000- ]+/g, ''));
  return match ? match[1].toLowerCase() : null;
}

/** Whether `url` may be opened: it has a scheme, and not a blocked one. */
export function isOpenableTaskActionUrl(url: string): boolean {
  const scheme = taskActionUrlScheme(url);
  return scheme !== null && !BLOCKED_SCHEMES.has(scheme);
}

/** Validate a CLI `--action-url` value and return the trimmed URL. */
export function validateTaskActionUrl(rawUrl: string): string {
  if (!isSafeString(rawUrl) || UNSAFE_URL_UNICODE.test(rawUrl)) {
    throw new TcoError('invalid_argument', 'Invalid action URL: must not contain control characters.');
  }
  const url = rawUrl.trim();
  if (url === '') {
    throw new TcoError('invalid_argument', '--action-url must not be empty.');
  }
  if (!isOpenableTaskActionUrl(url)) {
    throw new TcoError(
      'invalid_argument',
      `Invalid action URL: "${rawUrl}". Must start with an allowed scheme (e.g. https://, obsidian://, zoommtg://).`,
    );
  }
  return url;
}

/** The frontmatter value for `actions`, or undefined when empty (mirrors TaskActionsConfig.serializeTaskActions). */
export function serializeTaskActions(
  actions: readonly TaskAction[],
): Array<Record<string, string>> | undefined {
  if (actions.length === 0) return undefined;
  return actions.map((action): Record<string, string> => {
    if (action.type === 'run_ai_task') {
      return { type: 'run_ai_task', taskId: action.taskId };
    }
    return action.openIn === 'browser'
      ? { type: 'open_url', url: action.url, [TASK_ACTION_OPEN_IN_KEY]: 'browser' }
      : { type: 'open_url', url: action.url };
  });
}

/**
 * Format `task_actions` as exact YAML lines matching Obsidian's `processFrontMatter`
 * (`yaml` package stringify options in obsidianFrontmatter.ts), verified via readback.
 */
export function taskActionsWrittenAs(actions: readonly TaskAction[]): WrittenAs | undefined {
  const serialized = serializeTaskActions(actions);
  if (!serialized) return undefined;
  const yamlText = stringify({ [TASK_ACTIONS_KEY]: serialized }, null, {
    nullStr: '',
    lineWidth: 0,
    aliasDuplicateObjects: false,
  });
  const lines = yamlText.replace(/\n$/, '').split('\n');
  const parsed = loadFrontmatter(lines.map(line => `${line}\n`));
  if (!isDeepStrictEqual(parsed, { [TASK_ACTIONS_KEY]: serialized })) {
    throw new TcoError('io_error', 'tco could not write task_actions so that they read back as given; nothing was written.');
  }
  return new WrittenAs(serialized, lines);
}

/** Exact frontmatter lines for `tco add` (`FrontmatterService.createFile` verbatimLines). */
export function taskActionsFrontmatterLines(actions: readonly TaskAction[]): readonly string[] {
  return taskActionsWrittenAs(actions)?.lines ?? [];
}

/**
 * Idempotent frontmatter updates for `tco edit`:
 * - `requested.length === 0` (`--no-action`): removes `task_actions` only when the key exists.
 * - `requested.length > 0`: skips rewriting only when both `before` (js-yaml) and `obsidianBefore`
 *   (YAML 1.2, when provided) already hold an array of the exact same length that reads back
 *   identically through `readTaskActions`.
 */
export function taskActionsFrontmatterUpdates(
  requested: readonly TaskAction[],
  before: Record<string, unknown>,
  obsidianBefore?: Record<string, unknown>,
): Array<[string, unknown]> {
  if (requested.length === 0) {
    const hasKey = Object.hasOwn(before, TASK_ACTIONS_KEY) ||
      (obsidianBefore !== undefined && Object.hasOwn(obsidianBefore, TASK_ACTIONS_KEY));
    return hasKey ? [[TASK_ACTIONS_KEY, undefined]] : [];
  }
  const matches = (fm: Record<string, unknown>): boolean => {
    const existing = fm[TASK_ACTIONS_KEY];
    return Array.isArray(existing) &&
      existing.length === requested.length &&
      isDeepStrictEqual(readTaskActions(fm), requested);
  };
  if (matches(before) && (obsidianBefore === undefined || matches(obsidianBefore))) {
    return [];
  }
  return [[TASK_ACTIONS_KEY, taskActionsWrittenAs(requested)]];
}

export function formatTaskAction(action: TaskAction): string {
  if (action.type === 'run_ai_task') return `run_ai_task ${action.taskId}`;
  return `open_url ${action.url} (${action.openIn})`;
}

export function formatTaskActionsSummary(actions: readonly TaskAction[]): string {
  return actions.length === 0 ? '(none)' : actions.map(formatTaskAction).join(', ');
}
