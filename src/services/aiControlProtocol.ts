import { isObject } from '../utils/object.js';
import { isSafeString } from '../utils/security.js';
import { TcoError, type ErrorCode } from '../utils/tcoError.js';

export const AI_REQUESTS_FOLDER = 'ai-requests';
export const AI_REQUEST_SCOPES = ['task', 'all'] as const;
export type AiRequestScope = (typeof AI_REQUEST_SCOPES)[number];

export type AiRequestReason =
  | 'unknown_op' |
  'invalid_params' |
  'unlicensed' |
  'ai_disabled' |
  'not_desktop' |
  'ai_unavailable' |
  'task_not_found' |
  'not_ai_task' |
  'run_not_found' |
  'run_replaced' |
  'already_running' |
  'queued' |
  'not_running' |
  'ambiguous' |
  'run_active' |
  'start_failed' |
  'stop_failed' |
  'view_unavailable' |
  'internal_error';

export interface AiRequestTaskInfo {
  taskId: string | null;
  path: string;
  name: string;
}

export interface AiRequestRunInfo {
  runId: string;
  kind: 'task' | 'session';
  status: string;
  taskId: string | null;
  taskPath: string | null;
  name: string;
  host: string;
  mode: string;
  startedAt: string;
  endedAt: string | null;
  parentRunId: string | null;
  tabOpen: boolean;
  /** Plugin LEV-607: when a goal or project session's AI CLI ended, which also closed its task timer. */
  cliEndedAt?: string | null;
}

export interface AiRequestTimerInfo {
  taskId: string | null;
  path: string;
  name: string;
  instanceId: string | null;
  startedAt: string | null;
}

export type RunTimerTarget = {
  taskId: string;
  runId: string;
  instanceId: string;
  timerStartedAt: string;
};

export interface AiRequestResponse {
  schemaVersion: number;
  requestId: string;
  op: string | null;
  ok: boolean;
  reason?: AiRequestReason;
  message?: string;
  handledAt: string;
  task?: AiRequestTaskInfo;
  runs: AiRequestRunInfo[];
  timers?: AiRequestTimerInfo[];
  candidates?: AiRequestTaskInfo[];
  /** On an `already_running` answer: false when the plugin is sure no AI of the task runs. Left out otherwise, also by versions that never say (LEV-705). */
  aiRunning?: unknown;
}

export interface AiControlOptions {
  timeoutMs?: number;
  pollIntervalMs?: number;
  deleteRetryDelaysMs?: readonly number[];
  env?: NodeJS.ProcessEnv;
}

export interface AiStartResult {
  requestId: string;
  taskId: string;
  title: string;
  filePath: string;
  runId: string | null;
  status: string | null;
  alreadyRunning: boolean;
  queued: boolean;
  reason: AiRequestReason | null;
  runs: AiRequestRunInfo[];
  handledAt: string;
  warnings?: string[];
}

export interface AiStopOptions {
  taskId?: string;
  runId?: string;
  timer: boolean;
}

export interface AiStopResult {
  op: 'stop-ai' | 'stop-timer' | 'ai-status';
  requestId: string;
  taskId: string | null;
  runId: string | null;
  timer: boolean;
  alreadyStopped: boolean;
  reason: AiRequestReason | null;
  runs: AiRequestRunInfo[];
  timers: AiRequestTimerInfo[];
  handledAt: string;
  warnings?: string[];
}

export interface AiCloseOptions {
  taskId?: string;
  runId?: string;
  scope: AiRequestScope;
}

export interface AiCloseResult {
  scope: AiRequestScope;
  requestId: string;
  taskId: string | null;
  runId: string | null;
  closedCount: number;
  runs: AiRequestRunInfo[];
  handledAt: string;
  warnings?: string[];
}

export const ACTIVE_AI_RUN_STATUSES: ReadonlySet<string> = new Set([
  'starting',
  'running',
  'stopping',
]);

const RUN_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;

export function validateRunId(raw: string): string {
  if (!isSafeString(raw)) {
    throw new TcoError('invalid_argument', 'Invalid --run value: must not contain control characters.');
  }
  const trimmed = raw.trim();
  if (!RUN_ID_RE.test(trimmed)) {
    throw new TcoError(
      'invalid_argument',
      `Invalid --run value: "${raw}". Expected 1-128 characters matching [A-Za-z0-9._:-].`,
    );
  }
  return trimmed;
}

function isValidRunInfo(value: unknown): value is AiRequestRunInfo {
  if (!isObject(value)) return false;
  return (
    typeof value.runId === 'string' &&
    value.runId.trim().length > 0 &&
    (value.kind === 'task' || value.kind === 'session') &&
    typeof value.status === 'string' &&
    (value.taskId === null || typeof value.taskId === 'string') &&
    (value.taskPath === null || typeof value.taskPath === 'string') &&
    typeof value.tabOpen === 'boolean' &&
    (value.cliEndedAt === undefined || value.cliEndedAt === null || typeof value.cliEndedAt === 'string')
  );
}

function isValidTaskInfo(value: unknown): value is AiRequestTaskInfo {
  if (!isObject(value)) return false;
  return (
    (value.taskId === null || typeof value.taskId === 'string') &&
    typeof value.path === 'string' &&
    typeof value.name === 'string'
  );
}

function isValidTimerInfo(value: unknown): value is AiRequestTimerInfo {
  if (!isObject(value)) return false;
  return (
    (value.taskId === null || typeof value.taskId === 'string') &&
    typeof value.path === 'string' &&
    typeof value.name === 'string' &&
    (value.instanceId === null || typeof value.instanceId === 'string') &&
    (value.startedAt === null || typeof value.startedAt === 'string')
  );
}

export function parseAiRequestResponse(
  raw: string,
  expectedRequestId: string,
  expectedOp: string,
  responseRelPath: string,
): AiRequestResponse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new TcoError(
      'io_error',
      `Failed to parse TaskChute response JSON (${responseRelPath}): ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
  if (
    !isObject(parsed) ||
    typeof parsed.ok !== 'boolean' ||
    typeof parsed.requestId !== 'string' ||
    typeof parsed.handledAt !== 'string' ||
    !Array.isArray(parsed.runs) ||
    (parsed.reason !== undefined && typeof parsed.reason !== 'string')
  ) {
    throw new TcoError('io_error', `Malformed TaskChute response in ${responseRelPath}.`);
  }
  if (parsed.schemaVersion !== 1) {
    throw new TcoError(
      'io_error',
      `Unsupported schemaVersion in ${responseRelPath}: expected 1, got ${String(parsed.schemaVersion)}.`,
    );
  }
  if (parsed.requestId !== expectedRequestId) {
    throw new TcoError(
      'io_error',
      `Mismatched requestId in ${responseRelPath}: expected ${expectedRequestId}, got ${parsed.requestId}.`,
    );
  }
  if (parsed.op !== expectedOp) {
    throw new TcoError(
      'io_error',
      `Mismatched op in ${responseRelPath}: expected ${expectedOp}, got ${String(parsed.op)}.`,
    );
  }
  if (!parsed.runs.every(isValidRunInfo)) {
    throw new TcoError('io_error', `Malformed run entry in TaskChute response (${responseRelPath}).`);
  }
  if (parsed.timers !== undefined && (!Array.isArray(parsed.timers) || !parsed.timers.every(isValidTimerInfo))) {
    throw new TcoError('io_error', `Malformed timers entry in TaskChute response (${responseRelPath}).`);
  }
  if (parsed.task !== undefined && !isValidTaskInfo(parsed.task)) {
    throw new TcoError('io_error', `Malformed task entry in TaskChute response (${responseRelPath}).`);
  }
  if (parsed.candidates !== undefined && (!Array.isArray(parsed.candidates) || !parsed.candidates.every(isValidTaskInfo))) {
    throw new TcoError('io_error', `Malformed candidates entry in TaskChute response (${responseRelPath}).`);
  }
  return parsed as unknown as AiRequestResponse;
}

function errorCodeForReason(reason: string | undefined): ErrorCode {
  switch (reason) {
    case 'task_not_found':
    case 'run_not_found':
      return 'not_found';
    case 'not_ai_task':
      return 'ai_task';
    case 'ambiguous':
      return 'ambiguous';
    case 'invalid_params':
    case 'unknown_op':
      return 'invalid_argument';
    case 'unlicensed':
    case 'ai_disabled':
    case 'not_desktop':
    case 'ai_unavailable':
    case 'run_active':
    case 'run_replaced':
    case 'start_failed':
    case 'stop_failed':
    case 'view_unavailable':
      return 'conflict';
    case 'internal_error':
    default:
      return 'internal_error';
  }
}

function messageForFailure(response: AiRequestResponse): string {
  if (response.op === 'stop-run-timer' && response.reason === 'unknown_op') {
    return 'Nothing was stopped: stopping one run together with its timer needs TaskChute 3.2.0 or later. ' +
      'In Obsidian, check that the run you want to stop is still the one at work, then press ■ on its task. ' +
      'Do not retry with the taskId, which can stop a newer run. ' +
      'Once 3.2.0 is released, update TaskChute only while no AI is running, because updating can stop every AI at work.';
  }
  switch (response.reason) {
    case 'unlicensed':
      return 'TaskChute Plus Pro license is not active in Obsidian; controlling AI tasks requires Pro.';
    case 'ai_disabled':
      return 'AI tasks are disabled in TaskChute settings.';
    case 'not_desktop':
      return response.message || 'AI tasks can only run in the desktop Obsidian app.';
    default:
      return response.message || `TaskChute rejected request (${response.reason ?? 'internal_error'}).`;
  }
}

/**
 * The details of a `run_replaced` error, whether tco or the plugin found the replacement.
 * They show only the run asked about and what belongs to its task (`task`, or the task the run names):
 * the AI of another task must not look like the one that took its place.
 */
export function runReplacedDetails(
  expectedRunId: string | undefined,
  response: AiRequestResponse,
  task?: { taskId: string | null; path: string | null },
): Record<string, unknown> {
  const isNamed = (run: AiRequestRunInfo) => run.runId === expectedRunId;
  const owners = response.runs.filter(isNamed).map(run => ({ taskId: run.taskId, path: run.taskPath }));
  if (task) owners.push(task);
  const ofTask = (taskId: string | null, path: string | null) => owners.some(owner =>
    (!!owner.taskId?.trim() && owner.taskId === taskId) || (!!owner.path?.trim() && owner.path === path));
  return {
    reason: 'run_replaced',
    expectedRunId,
    requestId: response.requestId,
    runs: response.runs.filter(run => isNamed(run) || ofTask(run.taskId, run.taskPath)),
    timers: (response.timers ?? []).filter(timer => ofTask(timer.taskId, timer.path)),
  };
}

/** `already_running` with no run: the AI may still be starting, and only `aiRunning: false` says that it is not (LEV-705). */
export function aiNotRunningError(response: AiRequestResponse, task: { title: string; filePath: string }): TcoError {
  // The plugin names a note by its file, so its name is used only for another note (two can share a taskId). Its paths are NFC whatever the disk holds.
  const answered = response.task;
  const title = answered && answered.path.normalize('NFC') !== task.filePath.normalize('NFC') ? answered.name : task.title;
  return new TcoError('conflict', `The timer of ${title} is on, but its AI is not running. In Obsidian, press Continue in its conversation if it is shown; if not, press ■ to stop the timer and then start it again.`, {
    details: {
      reason: 'ai_not_running',
      requestId: response.requestId,
      runs: response.runs,
      ...(response.timers ? { timers: response.timers } : {}),
    },
  });
}

export const NO_RUN_RETURNED_WARNING = 'TaskChute answered that the task is already running, but returned no running AI. The AI may still be starting; check in Obsidian.';

export function mapPluginFailureToError(response: AiRequestResponse, expectedRunId?: string): TcoError {
  const code = errorCodeForReason(response.reason);
  if (response.reason === 'run_replaced') {
    return new TcoError(code, messageForFailure(response), { details: runReplacedDetails(expectedRunId, response, response.task) });
  }
  const details: Record<string, unknown> = {
    reason: response.reason ?? 'internal_error',
    requestId: response.requestId,
    ...(response.candidates ? { candidates: response.candidates } : {}),
    ...(response.runs.length > 0 ? { runs: response.runs } : {}),
  };
  return new TcoError(code, messageForFailure(response), { details });
}
