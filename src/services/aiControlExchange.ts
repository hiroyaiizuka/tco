import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import { buildTaskchuteUri, type UriDispatchService } from './UriDispatchService.js';
import {
  ACTIVE_AI_RUN_STATUSES,
  AI_REQUESTS_FOLDER,
  mapPluginFailureToError,
  parseAiRequestResponse,
  runReplacedDetails,
  type AiRequestResponse,
  type AiRequestRunInfo,
  type RunTimerTarget,
} from './aiControlProtocol.js';
import { isSafeString, isValidTaskId } from '../utils/security.js';
import { classifyError, TcoError } from '../utils/tcoError.js';

export interface RequestExchangeResult {
  response: AiRequestResponse;
  warnings: string[];
}

export interface ExchangeConfig {
  timeoutMs: number;
  pollIntervalMs: number;
  deleteRetryDelaysMs: readonly number[];
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export function withWarnings<T extends object>(result: T, warnings: string[]): T & { warnings?: string[] } {
  return warnings.length > 0 ? { ...result, warnings } : result;
}

export function extractErrorWarnings(err: unknown): string[] {
  if (!(err instanceof TcoError) || !Array.isArray(err.details?.warnings)) return [];
  return err.details.warnings.filter((w): w is string => typeof w === 'string');
}

/**
 * Attach non-fatal cleanup warnings onto an error without losing its ErrorCode,
 * message, or existing details. Preserves chronological warning order when
 * `prepend` is true (e.g. step-1 warnings prepended onto a step-2 error).
 */
export function attachWarningsToError(
  err: unknown,
  warnings: readonly string[],
  { prepend = false }: { prepend?: boolean } = {},
): unknown {
  if (warnings.length === 0) return err;
  const classified = classifyError(err);
  const existing = Array.isArray(classified.details?.warnings)
    ? classified.details.warnings.filter((w): w is string => typeof w === 'string')
    : [];
  const merged = prepend ? [...warnings, ...existing] : [...existing, ...warnings];
  return new TcoError(classified.code, classified.message, {
    exitCode: classified.exitCode,
    cause: err instanceof TcoError ? err.cause : err,
    details: { ...classified.details, warnings: merged },
  });
}

const FINISHED_STATUSES = new Set(['interrupted', 'succeeded', 'failed', 'stopped']);

// Date.parse also accepts local times and normalizes invalid days such as February 30.
function instant(value: string | null | undefined): number {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return NaN;
  const day = value.slice(0, 10);
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(day).toISOString().startsWith(day) ? time : NaN;
}

function hasCliEnd(run: AiRequestRunInfo): boolean {
  return Number.isFinite(instant(run.cliEndedAt));
}

function endedByLookup(run: AiRequestRunInfo, handledAt: number): boolean {
  const startedAt = instant(run.startedAt);
  const cliEnd = instant(run.cliEndedAt);
  if (FINISHED_STATUSES.has(run.status)) {
    const end = instant(run.endedAt);
    return startedAt <= end && end <= handledAt &&
      (run.cliEndedAt == null || (startedAt <= cliEnd && cliEnd <= end));
  }
  // A goal or project shell can stay open after its CLI has exited.
  return ACTIVE_AI_RUN_STATUSES.has(run.status) && run.endedAt === null && startedAt <= cliEnd && cliEnd <= handledAt;
}

function replaced(
  response: AiRequestResponse,
  expectedRunId: string,
  message: string,
  task?: { taskId: string; path: string | null },
): TcoError {
  return new TcoError('conflict', message, { details: runReplacedDetails(expectedRunId, response, task) });
}

export function resolveRunTimer(
  response: AiRequestResponse,
  runId: string,
): { run: AiRequestRunInfo; target: RunTimerTarget | null } {
  const matches = response.runs.filter(run => run.runId === runId);
  const run = matches[0];
  if (!run) {
    throw new TcoError('not_found', `No run has runId ${runId}.`, {
      details: { reason: 'run_not_found', requestId: response.requestId },
    });
  }
  const shown = { ...response, runs: response.runs.filter(other => other.runId === runId || !FINISHED_STATUSES.has(other.status)) };
  const conflict = (why = `Cannot identify a unique timer for run ${runId}.`) => replaced(shown, runId, `${why} No stop request was sent.`);
  if (matches.length !== 1 || response.reason !== undefined) throw conflict();
  if (FINISHED_STATUSES.has(run.status)) return { run, target: null };
  if (!ACTIVE_AI_RUN_STATUSES.has(run.status)) throw conflict();

  const { taskId, taskPath } = run;
  if (!taskId?.trim()) {
    throw new TcoError('conflict', `Run ${runId} has no taskId, so tco cannot stop its timer; omit --timer to stop its AI run, and stop the timer in Obsidian.`, {
      details: { reason: 'not_ai_task', requestId: response.requestId },
    });
  }
  if (!isValidTaskId(taskId)) {
    throw new TcoError('io_error', `TaskChute returned an invalid taskId for active run ${runId}.`, {
      details: { requestId: response.requestId, runId },
    });
  }
  if (!taskPath || taskPath.trim() !== taskPath || !isSafeString(taskPath) || !response.timers) throw conflict();
  if (response.task && (response.task.taskId !== taskId || response.task.path !== taskPath)) throw conflict();
  const timers = response.timers.filter(timer => timer.taskId === taskId || timer.path === taskPath);
  // As the plugin counts them: a shell left after its CLI ended no longer holds the task, also while it closes.
  const otherRun = response.runs.some(other => other !== run && !FINISHED_STATUSES.has(other.status) &&
    (other.taskId === taskId || other.taskPath === taskPath) && !hasCliEnd(other));

  const { cliEndedAt } = run;
  if (typeof cliEndedAt === 'string') {
    const endedAt = instant(cliEndedAt);
    const starts = timers.map(timer => instant(timer.startedAt));
    const left = starts.filter(start => start <= endedAt);
    const reject = (kind: CliEndedConflict) => replaced(shown, runId, `Run ${runId} ${cliEndedMessage(kind, taskId, cliEndedAt)}`);
    if (Number.isNaN(endedAt)) throw reject('unreadableEnd');
    if (starts.some(Number.isNaN)) throw reject('unreadableStart');
    if (left.length === 0) return { run, target: null };
    if (left.length < timers.length) throw reject('newer');
    if (otherRun) throw reject('otherRun');
    // The plugin refuses this stop too, and asking it would only lose this reason. Only a goal or project session has a
    // CLI end, and the plugin ends its timer itself, which may not be done yet.
    throw reject('timerLeft');
  }

  if (otherRun) {
    throw conflict(`Another run is at work on the same task (${taskId}). Leaving out --timer stops the AI of run ${runId}, but ` +
      'in a goal or project session it also ends every timer of the task and can stop the other run. Stop its timer in Obsidian after the other run ends.');
  }
  if (timers.length === 0) {
    // A previous stop can remove the timer before the AI finishes stopping.
    const handledAt = instant(response.handledAt);
    if (run.status === 'stopping' && run.endedAt === null && instant(run.startedAt) <= handledAt) {
      const validPath = (path: string | null) => !!path && path.trim() === path && isSafeString(path);
      const otherTask = (id: string | null, path: string | null) =>
        id !== null && isValidTaskId(id) && id !== taskId && validPath(path) && path !== taskPath;
      const ids = new Set(response.runs.map(other => other.runId));
      const noOtherRun = response.runs.every(other => {
        if (other === run) return true;
        if (other.kind === 'session') {
          if (other.taskId !== null || other.taskPath !== null) return false;
          return (ACTIVE_AI_RUN_STATUSES.has(other.status) && other.endedAt === null &&
            other.cliEndedAt == null && instant(other.startedAt) <= handledAt) || endedByLookup(other, handledAt);
        }
        if (otherTask(other.taskId, other.taskPath)) return true;
        // TaskChute keeps the old path on finished runs when the note moves.
        return other.taskId === taskId && validPath(other.taskPath) &&
          (other.taskPath === taskPath || FINISHED_STATUSES.has(other.status)) && endedByLookup(other, handledAt);
      });
      if (ids.size === response.runs.length && noOtherRun && response.timers.every(timer => otherTask(timer.taskId, timer.path))) {
        return { run, target: null };
      }
    }
    throw conflict(`TaskChute reported no timer of the task (${taskId}). Look at runningTasks in "tco today --json": one may still be running. ` +
      `Leaving out --timer stops the AI of run ${runId}, but ` +
      'in a goal or project session it also ends every timer of the task.');
  }
  if (timers.length > 1) {
    throw conflict(`${timers.length} timers of the same task (${taskId}) are running, and tco cannot tell which one is of run ${runId}. ` +
      'Leaving out --timer stops its AI, but in a goal or project session it also ends every timer of the task. ' +
      'With ■ in Obsidian, the AI goes on while another row of that day, or the row that started it, is running. ' +
      'To stop the AI too, stop the timers of the other rows first: once ■ has stopped the last one, the AI has stopped as well.');
  }
  const { instanceId, startedAt } = timers[0];
  if (timers[0].taskId !== taskId || timers[0].path !== taskPath ||
    !instanceId || instanceId.trim() !== instanceId || !isSafeString(instanceId) ||
    !startedAt || Number.isNaN(instant(startedAt))) throw conflict();
  return { run, target: { taskId, runId, instanceId, timerStartedAt: startedAt } };
}

type CliEndedConflict = 'newer' | 'otherRun' | 'timerLeft' | 'unreadableEnd' | 'unreadableStart';

function cliEndedMessage(kind: CliEndedConflict, taskId: string, cliEndedAt: string): string {
  const stopLeftTimer = 'Check in Obsidian that no newer run is at work on the task, then stop the timer with ■ if it is still running.';
  return {
    newer: `ended its CLI at ${cliEndedAt}, but a newer run is timing the same task (${taskId}), so nothing was stopped. After the newer run ends, stop the older timer in Obsidian if it is still running.`,
    otherRun: `ended its CLI at ${cliEndedAt}, but stopping the timer could stop another run on the same task (${taskId}), so nothing was stopped. After the other run ends, stop the timer in Obsidian if it is still running.`,
    timerLeft: `ended its CLI at ${cliEndedAt}, but a timer of its task (${taskId}) is still running, so nothing was stopped. ${stopLeftTimer}`,
    unreadableStart: `ended its CLI at ${cliEndedAt}, but a timer of the same task (${taskId}) has a start time tco cannot read, so nothing was stopped. ${stopLeftTimer}`,
    unreadableEnd: `has a CLI end time tco cannot read (${cliEndedAt}), so tco cannot tell which timers of the same task (${taskId}) it left, and nothing was stopped. ${stopLeftTimer}`,
  }[kind];
}

export function verifyRunTimerStop(response: AiRequestResponse, target: RunTimerTarget, path: string | null): void {
  const { task, runs, timers = [], reason } = response;
  const run = runs[0];
  const timer = timers[0];
  const matchesTask = task?.taskId === target.taskId && task.path === path;
  const matchesRun = runs.length === 1 && run.runId === target.runId &&
    run.taskId === target.taskId && run.taskPath === path;
  const ended = matchesRun && (FINISHED_STATUSES.has(run.status) || (run.status === 'running' && hasCliEnd(run)));
  const timerStartedAt = instant(target.timerStartedAt);
  if (reason === 'not_running') {
    if ((!task || matchesTask) && (runs.length === 0 || ended) && timers.length === 0) return;
  } else if (reason === undefined && matchesTask && (ended || (matchesRun && run.status === 'stopping')) &&
    timers.length === 1 &&
    timer.taskId === target.taskId && timer.path === path && timer.instanceId === target.instanceId &&
    instant(timer.startedAt) === timerStartedAt &&
    (run.cliEndedAt == null || timerStartedAt <= instant(run.cliEndedAt))) {
    return;
  }
  throw replaced(response, target.runId, `TaskChute did not confirm the requested run ${target.runId} and timer. Check the result in Obsidian.`, { taskId: target.taskId, path });
}

async function consumeResponseFile(
  vault: VaultService,
  responseRelPath: string,
  retryDelaysMs: readonly number[],
): Promise<string | null> {
  let lastError: unknown;
  const attempts = retryDelaysMs.length + 1;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await vault.deleteFile(responseRelPath);
      return null;
    } catch (err) {
      lastError = err;
      const delay = retryDelaysMs[attempt];
      if (delay !== undefined) await sleep(delay);
    }
  }
  const detail = lastError instanceof Error ? lastError.message : String(lastError);
  return `Failed to delete response file ${responseRelPath} after reading: ${detail}`;
}

const STOP_TIMEOUT_ADVICE = 'The run or its timer may have stopped, or may still stop. Check both in Obsidian before trying again.';

async function waitForResponse(
  vault: VaultService,
  pathService: PathService,
  requestId: string,
  expectedOp: string,
  vaultName: string,
  deadline: number,
  config: ExchangeConfig,
): Promise<RequestExchangeResult> {
  const responseRelPath = `${pathService.getLogDataPath()}/${AI_REQUESTS_FOLDER}/${requestId}.json`;

  for (;;) {
    if (vault.fileExists(responseRelPath)) {
      let parsed: AiRequestResponse | undefined;
      let parseErr: unknown;
      try {
        const raw = await vault.readFile(responseRelPath);
        parsed = parseAiRequestResponse(raw, requestId, expectedOp, responseRelPath);
      } catch (err) {
        parseErr = err;
      }
      const deleteWarning = await consumeResponseFile(vault, responseRelPath, config.deleteRetryDelaysMs);
      const warnings = deleteWarning ? [deleteWarning] : [];
      if (parseErr !== undefined) {
        throw attachWarningsToError(parseErr, warnings);
      }
      return { response: parsed!, warnings };
    }
    if (Date.now() >= deadline) {
      const advice = expectedOp === 'stop-run-timer'
        ? STOP_TIMEOUT_ADVICE
        : `Check that the vault "${vaultName}" is open in Obsidian and TaskChute Plus 3.1.2+ is enabled.`;
      throw new TcoError(
        'io_error',
        `Timed out waiting for TaskChute in Obsidian to answer request ${requestId} (${responseRelPath}). ${advice}`,
        { details: { reason: 'timeout', requestId } },
      );
    }
    const remaining = deadline - Date.now();
    await sleep(Math.min(config.pollIntervalMs, Math.max(1, remaining)));
  }
}

/**
 * Send one `obsidian://taskchute` URI request, wait for the plugin's JSON answer
 * under the shared timeout budget, consume/delete the answer file (with retries),
 * and attach any delete failure warnings onto both successes and thrown errors.
 */
export async function exchangeAiRequest(
  vault: VaultService,
  pathService: PathService,
  uriDispatchService: UriDispatchService,
  op: string,
  params: Record<string, string | undefined>,
  config: ExchangeConfig,
): Promise<RequestExchangeResult> {
  const requestId = uriDispatchService.nextRequestId();
  const vaultName = vault.getVaultName();
  const uri = buildTaskchuteUri(vaultName, { op, requestId, ...params });
  const deadline = Date.now() + config.timeoutMs;

  try {
    await uriDispatchService.dispatch(uri, { timeoutMs: Math.max(1, deadline - Date.now()) });
  } catch (err) {
    if (op !== 'stop-run-timer' || !(err instanceof TcoError) || err.details?.reason !== 'timeout') throw err;
    throw new TcoError(err.code, `${err.message} ${STOP_TIMEOUT_ADVICE}`, {
      exitCode: err.exitCode, details: err.details, cause: err.cause,
    });
  }

  if (uriDispatchService.isPlanned) {
    return {
      response: {
        schemaVersion: 1,
        requestId,
        op,
        ok: true,
        handledAt: new Date().toISOString(),
        runs: [],
        timers: [],
      },
      warnings: [],
    };
  }

  const { response, warnings } = await waitForResponse(
    vault,
    pathService,
    requestId,
    op,
    vaultName,
    deadline,
    config,
  );
  if (!response.ok) {
    throw attachWarningsToError(mapPluginFailureToError(response, params.runId), warnings);
  }
  return { response, warnings };
}
