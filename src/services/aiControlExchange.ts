import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import { buildTaskchuteUri, type UriDispatchService } from './UriDispatchService.js';
import {
  ACTIVE_AI_RUN_STATUSES,
  AI_REQUESTS_FOLDER,
  mapPluginFailureToError,
  parseAiRequestResponse,
  type AiRequestResponse,
  type AiRequestRunInfo,
  type AiRequestTimerInfo,
} from './aiControlProtocol.js';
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

/**
 * Collect the timer instanceIds belonging to `resolvedTaskId` / `matched.taskPath`
 * from the step-1 `ai-status` answer. Returns a non-empty Set only when every
 * matching timer has a non-empty string `instanceId`, so we can reliably detect
 * when step-2 `stop-timer` stopped a different instance.
 */
export function expectedTimerInstanceIds(
  statusResponse: AiRequestResponse,
  resolvedTaskId: string,
  matched: AiRequestRunInfo,
): ReadonlySet<string> | null {
  return instanceIdsOf(timersOfRun(statusResponse, resolvedTaskId, matched));
}

function timersOfRun(
  statusResponse: AiRequestResponse,
  resolvedTaskId: string,
  matched: AiRequestRunInfo,
): AiRequestTimerInfo[] {
  return (statusResponse.timers ?? []).filter(
    timer => timer.taskId === resolvedTaskId || (matched.taskPath !== null && timer.path === matched.taskPath),
  );
}

function instanceIdsOf(matching: readonly AiRequestTimerInfo[]): ReadonlySet<string> | null {
  if (matching.length === 0) return null;
  if (!matching.every(timer => typeof timer.instanceId === 'string' && timer.instanceId.length > 0)) {
    return null;
  }
  return new Set(matching.map(timer => timer.instanceId!));
}

export type CliEndedTimers =
  | { kind: 'none' } |
  { kind: 'left' } |
  { kind: 'newer' | 'otherRun' | 'unreadableEnd' | 'unreadableStart'; timers: AiRequestTimerInfo[] };

function activeRunsOfTask(
  statusResponse: AiRequestResponse,
  resolvedTaskId: string,
  matched: AiRequestRunInfo,
): AiRequestRunInfo[] {
  return statusResponse.runs.filter(
    run => ACTIVE_AI_RUN_STATUSES.has(run.status) &&
      (run.taskId === resolvedTaskId || (matched.taskPath !== null && run.taskPath === matched.taskPath)),
  );
}

/**
 * Sort the task's timers in step-1 `ai-status` around a goal session's `cliEndedAt` (plugin
 * LEV-607). The plugin stops the timers started by then, but later and asynchronously, and a
 * reopened session times the same task under a newer run, which `stop-timer` would stop too.
 */
export function timersAtCliEnd(
  statusResponse: AiRequestResponse,
  resolvedTaskId: string,
  matched: AiRequestRunInfo,
  cliEndedAt: string,
): CliEndedTimers {
  const timers = timersOfRun(statusResponse, resolvedTaskId, matched);
  if (timers.length === 0) return { kind: 'none' };
  const endedAt = Date.parse(cliEndedAt);
  if (Number.isNaN(endedAt)) return { kind: 'unreadableEnd', timers };
  const startedAt = timers.map(timer => (timer.startedAt === null ? Number.NaN : Date.parse(timer.startedAt)));
  if (startedAt.some(Number.isNaN)) return { kind: 'unreadableStart', timers };
  const left = timers.filter((_, i) => startedAt[i] <= endedAt);
  if (left.length === 0) return { kind: 'none' };
  if (left.length < timers.length) return { kind: 'newer', timers };
  const otherRun = activeRunsOfTask(statusResponse, resolvedTaskId, matched).some(
    run => run.runId !== matched.runId &&
      (typeof run.cliEndedAt !== 'string' || Number.isNaN(Date.parse(run.cliEndedAt))),
  );
  if (otherRun) return { kind: 'otherRun', timers };
  return { kind: 'left' };
}

/** The plugin's task-wide `stop-timer` can stop another run even if its timer was never saved. */
export function buildCliEndedConflict(
  statusResponse: AiRequestResponse,
  matched: AiRequestRunInfo,
  resolvedTaskId: string,
  cliEndedAt: string,
  conflict: Extract<CliEndedTimers, { timers: AiRequestTimerInfo[] }>,
): TcoError {
  const why = {
    newer: `ended its CLI at ${cliEndedAt}, but a newer run is timing the same task (${resolvedTaskId}), so nothing was stopped. Stop the older timer in Obsidian, or run this again after the newer run ends.`,
    otherRun: `ended its CLI at ${cliEndedAt}, but stopping the timer could stop another run on the same task (${resolvedTaskId}), so nothing was stopped. Try again after the other run ends.`,
    unreadableStart: `ended its CLI at ${cliEndedAt}, but a timer of the same task (${resolvedTaskId}) has a start time tco cannot read, so nothing was stopped. Stop the timer in Obsidian.`,
    unreadableEnd: `has a CLI end time tco cannot read (${cliEndedAt}), so tco cannot tell which timers of the same task (${resolvedTaskId}) it left, and nothing was stopped. Stop the timer in Obsidian.`,
  }[conflict.kind];
  return new TcoError('conflict', `Run ${matched.runId} ${why}`, {
    details: {
      reason: 'run_replaced',
      expectedRunId: matched.runId,
      requestId: statusResponse.requestId,
      runs: activeRunsOfTask(statusResponse, resolvedTaskId, matched),
      timers: conflict.timers,
    },
  });
}

/**
 * Detect whether a newer run or timer instance replaced `expectedRunId` between
 * step-1 `ai-status` and step-2 `stop-timer`.
 */
export function buildRunReplacedError(
  expectedRunId: string,
  resolvedTaskId: string,
  expectedInstanceIds: ReadonlySet<string> | null,
  stopResponse: AiRequestResponse,
): TcoError | null {
  const runMismatch = stopResponse.runs.length > 0 && !stopResponse.runs.some(run => run.runId === expectedRunId);
  const unexpectedTimer = expectedInstanceIds !== null
    ? (stopResponse.timers ?? []).find(
        timer => typeof timer.instanceId === 'string' && timer.instanceId.length > 0 && !expectedInstanceIds.has(timer.instanceId),
      )
    : undefined;

  if (!runMismatch && !unexpectedTimer) return null;

  const message = runMismatch
    ? `Run ${expectedRunId} ended and a newer run (${stopResponse.runs[0].runId}) replaced it on task ${resolvedTaskId} before stop-timer completed.`
    : `Run ${expectedRunId} ended and a newer timer instance (${unexpectedTimer!.instanceId}) replaced it on task ${resolvedTaskId} before stop-timer completed.`;

  return new TcoError('conflict', message, {
    details: {
      reason: 'run_replaced',
      expectedRunId,
      requestId: stopResponse.requestId,
      runs: stopResponse.runs,
      timers: stopResponse.timers ?? [],
    },
  });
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
      throw new TcoError(
        'io_error',
        `Timed out waiting for TaskChute in Obsidian to answer request ${requestId} (${responseRelPath}). Check that the vault "${vaultName}" is open in Obsidian and TaskChute Plus 3.1.2+ is enabled.`,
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

  await uriDispatchService.dispatch(uri, { timeoutMs: Math.max(1, deadline - Date.now()) });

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
    throw attachWarningsToError(mapPluginFailureToError(response), warnings);
  }
  return { response, warnings };
}
