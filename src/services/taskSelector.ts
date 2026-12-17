import type { RunningTaskRecord, TaskData } from '../types/index.js';
import type { FrontmatterService } from './FrontmatterService.js';
import type { RunningTaskService } from './RunningTaskService.js';
import type { TaskLoaderService } from './TaskLoaderService.js';
import type { FoundTask, TaskMutationService } from './TaskMutationService.js';
import type { VaultService } from './VaultService.js';
import { noteOfTimers, type TimerNote } from './runningNote.js';
import { candidateDetails, describeTasks, hasUsableTaskId, type NamedTask, type TaskCandidate } from './taskCandidates.js';
import { formatDate } from '../utils/date.js';
import { isSafeString, isValidTaskId, MAX_TASK_NAME_LENGTH } from '../utils/security.js';
import { displayTitle, taskNoteName } from '../utils/taskTitle.js';
import { TcoError } from '../utils/tcoError.js';

export type ParsedTaskSelector =
  | { kind: 'id'; taskId: string } |
  { kind: 'running' } |
  { kind: 'title'; query: string };

export interface TaskSelectorServices {
  vault: Pick<VaultService, 'isSameFile'>;
  taskLoaderService: TaskLoaderService;
  runningTaskService: RunningTaskService;
  frontmatterService: FrontmatterService;
  taskMutationService: TaskMutationService;
}

export interface ResolveTaskSelectorOptions {
  /** Reference date for `title:<name>` (and for `running` when `explicitDate` is true). */
  dateKey?: string;
  /** True when the caller explicitly gave `--date` / `--from`; scopes `running` to `dateKey`. */
  explicitDate?: boolean;
  /** Optional `--instance <instanceId>` filter for `running`. */
  instanceId?: string;
  /**
   * `'running-row'` for row-level running commands (`stop`, `comment`, `reset`), where
   * multiple running timers of the same task remain ambiguous without `--instance`.
   * `'task'` (default) for task-level commands, where multiple timers of the same taskId
   * resolve to that single taskId.
   */
  scope?: 'task' | 'running-row';
  /** For a task-level command that changes the task it is given: `running` is refused when that may be another note than the timer's (noteOfTimers). */
  changesTask?: boolean;
  /** With `changesTask`, for a command the plugin looks for the note of by the taskId, so that several notes are always refused: what to do instead, for the end of the error. */
  pluginInstead?: string;
  now?: Date;
}

export interface ResolvedTaskSelector {
  taskId: string;
  /** Board date of the resolved timer when `running` was used. */
  runningDate?: string;
  /** Instance ID of the resolved timer when `running` was used. */
  runningInstanceId?: string;
  /** The task's note as read to choose it by `title:`, or by `running` with `changesTask`: the one a command writes, never looked for again by taskId. */
  chosen?: FoundTask;
}

const TITLE_PREFIX = 'title:';

/**
 * Validate and parse a task selector before reading the vault:
 * `tc-task-<id>`, `running`, or `title:<display name>`.
 */
export function parseTaskSelector(input: string): ParsedTaskSelector {
  if (isValidTaskId(input)) {
    return { kind: 'id', taskId: input };
  }
  if (input === 'running') {
    return { kind: 'running' };
  }
  if (input.startsWith(TITLE_PREFIX)) {
    const rawTitle = input.slice(TITLE_PREFIX.length);
    if (!isSafeString(rawTitle)) {
      throw new TcoError('invalid_argument', 'Invalid title selector: title must not contain control characters.');
    }
    const query = rawTitle.normalize('NFC').trim();
    if (query === '') {
      throw new TcoError('invalid_argument', 'Invalid title selector: title must not be empty. Expected "title:<name>".');
    }
    if (query.length > MAX_TASK_NAME_LENGTH) {
      throw new TcoError(
        'invalid_argument',
        `Invalid title selector: too long (${query.length} chars). Maximum is ${MAX_TASK_NAME_LENGTH} characters.`,
      );
    }
    return { kind: 'title', query };
  }
  throw new TcoError(
    'invalid_argument',
    `Invalid taskId format: "${input}". Expected "tc-task-<id>", "running", or "title:<name>".`,
  );
}

/**
 * Resolve `tc-task-<id>`, `running`, or `title:<display name>` to a concrete `taskId`
 * (and for `running`, the matched timer's date and instanceId).
 */
export async function resolveTaskSelector(
  services: TaskSelectorServices,
  selector: string,
  options: ResolveTaskSelectorOptions = {},
): Promise<ResolvedTaskSelector> {
  const parsed = parseTaskSelector(selector);
  if (parsed.kind === 'id') {
    return { taskId: parsed.taskId };
  }
  if (parsed.kind === 'running') {
    return resolveRunning(services, options);
  }
  return resolveTitle(services, parsed.query, options);
}

async function resolveRunning(
  services: TaskSelectorServices,
  options: ResolveTaskSelectorOptions,
): Promise<ResolvedTaskSelector> {
  const scopedByDate = options.explicitDate === true && options.dateKey !== undefined;
  let records = scopedByDate
    ? await services.runningTaskService.listForDate(options.dateKey!)
    : await services.runningTaskService.listAll();

  const wantedInstance = options.instanceId?.trim();
  if (wantedInstance !== undefined) {
    records = records.filter(record => record.instanceId === wantedInstance);
  }

  if (records.length === 0) {
    if (wantedInstance !== undefined) {
      throw new TcoError(
        'not_found',
        scopedByDate
          ? `No running timer with instance ${wantedInstance} on ${options.dateKey}.`
          : `No running timer with instance ${wantedInstance}.`,
      );
    }
    throw new TcoError(
      'not_found',
      scopedByDate ? `No task is running on ${options.dateKey}.` : 'No task is currently running.',
    );
  }

  const described = await Promise.all(records.map(record => describeRunningRecord(services, record)));
  const entries = described.map(({ candidate }) => candidate);
  const scope = options.scope ?? 'task';

  if (scope === 'task') {
    const byTaskId = new Map<string, TaskCandidate>();
    for (const entry of entries) {
      if (!byTaskId.has(entry.taskId)) byTaskId.set(entry.taskId, entry);
    }
    const unique = [...byTaskId.values()];
    if (unique.length === 1) {
      const [{ taskId, date, instanceId }] = unique;
      const chosen = options.changesTask
        ? await noteOfTimers(services, taskId, described.map(({ note }) => note), options.pluginInstead)
        : undefined;
      return { taskId, runningDate: date, runningInstanceId: instanceId, ...(chosen ? { chosen } : {}) };
    }
    throw new TcoError(
      'ambiguous',
      `Multiple tasks are running (${unique.length}): ${formatRunningCandidates(unique, false)}. Specify a taskId.`,
      { details: { candidates: unique } },
    );
  }

  if (entries.length === 1) {
    return {
      taskId: entries[0].taskId,
      runningDate: entries[0].date,
      runningInstanceId: entries[0].instanceId,
    };
  }

  const sameTask = entries.every(entry => entry.taskId === entries[0].taskId);
  const message = sameTask
    ? `Multiple timers are running (${entries.length}): ${formatRunningCandidates(entries, true)}. Specify --instance.`
    : `Multiple tasks are running (${entries.length}): ${formatRunningCandidates(entries, false)}. Specify a taskId.`;
  throw new TcoError('ambiguous', message, { details: { candidates: entries } });
}

async function describeRunningRecord(
  services: TaskSelectorServices,
  record: RunningTaskRecord,
): Promise<{ candidate: TaskCandidate; note: TimerNote }> {
  const note: TimerNote = { taskPath: record.taskPath };
  const fm = await services.frontmatterService.parseFrontmatter(record.taskPath)
    .then(({ data }) => data)
    .catch((error: unknown) => {
      note.error = error;
      return null;
    });

  const fmTaskId = typeof fm?.taskId === 'string' && isValidTaskId(fm.taskId) ? fm.taskId : undefined;
  const recTaskId = typeof record.taskId === 'string' && isValidTaskId(record.taskId) ? record.taskId : undefined;
  const taskId = fmTaskId ?? recTaskId;

  if (!taskId) {
    throw new TcoError(
      'conflict',
      `Running task "${record.taskTitle}" (${record.taskPath}) has no valid taskId; operate on it in Obsidian.`,
    );
  }

  let title = record.taskTitle;
  let filePath = record.taskPath;
  if (fm) {
    title = displayTitle({ frontmatter: fm, name: record.taskTitle });
  } else {
    const moved = await services.taskMutationService.findTaskByTaskId(taskId).catch(() => null);
    if (moved) {
      title = displayTitle({ frontmatter: moved.frontmatter, name: taskNoteName(moved.filePath) });
      filePath = moved.filePath;
    }
  }

  return {
    candidate: {
      taskId,
      title,
      filePath,
      ...(record.instanceId ? { instanceId: record.instanceId } : {}),
      date: record.date,
    },
    note,
  };
}

async function resolveTitle(
  services: TaskSelectorServices,
  query: string,
  options: ResolveTaskSelectorOptions,
): Promise<ResolvedTaskSelector> {
  const now = options.now ?? new Date();
  const dateKey = options.dateKey ?? formatDate(now);
  // A run in a log tco cannot read may be of another task with this title, so any one match could be the wrong task.
  const day = await services.taskLoaderService.loadDay(dateKey, now, { versions: true, strictLog: true });

  // The task's first note, as a command given its taskId finds: not always the one whose title matched.
  const resolved = (taskId: string): ResolvedTaskSelector => {
    const note = day.tasks.find(task => task.taskId === taskId);
    return { taskId, ...(note?.read ? { chosen: { taskId, filePath: note.filePath, frontmatter: note.frontmatter, read: note.read } } : {}) };
  };

  const isMatch = (task: TaskData): boolean => displayTitle(task).normalize('NFC') === query;
  // The notes due on any day, and the day's rows of tasks without a note, or under the name one had when it ran.
  const matches = new Map<string, { task: TaskData; title: string }>();
  for (const task of [...day.instances.map(row => row.task), ...day.tasks].filter(isMatch)) {
    if (!hasUsableTaskId(task) || matches.has(task.taskId)) continue;
    matches.set(task.taskId, { task: day.tasks.find(note => note.taskId === task.taskId) ?? task, title: displayTitle(task) });
  }
  const withoutId = day.tasks.filter(task => isMatch(task) && !hasUsableTaskId(task) && !task.notATask);

  if (matches.size === 0) throw new TcoError('not_found', `Task not found with title: "${query}"`);
  const onDisk = new Set(day.tasks);
  const named = [...matches.values()].map(({ task, title }): NamedTask => ({ task, title, gone: !onDisk.has(task) }));
  // One taskId without a note and one note without a taskId: nothing says that they are two tasks (as in runsOfTasks).
  const isOneNote = named.length === 1 && named[0].gone && withoutId.length === 1 && !withoutId[0].taskId;
  if (named.length + withoutId.length === 1 || isOneNote) return resolved([...matches.keys()][0]);

  throw new TcoError(
    'ambiguous',
    `Multiple tasks match title "${query}": ${describeTasks([...named, ...withoutId.map(task => ({ task, title: displayTitle(task) }))])}. Specify a taskId.`,
    { details: candidateDetails(named) },
  );
}

function formatRunningCandidates(candidates: readonly TaskCandidate[], includeInstance: boolean): string {
  return candidates
    .map(c => (includeInstance && c.instanceId
      ? `"${c.title}" (${c.taskId}, instance ${c.instanceId})`
      : `"${c.title}" (${c.taskId})`))
    .join(', ');
}
