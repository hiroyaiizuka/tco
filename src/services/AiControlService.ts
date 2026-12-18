import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import type { TaskMutationService } from './TaskMutationService.js';
import type { UriDispatchService } from './UriDispatchService.js';
import {
  ACTIVE_AI_RUN_STATUSES,
  validateRunId,
  type AiCloseOptions,
  type AiCloseResult,
  type AiControlOptions,
  type AiStartResult,
  type AiStopOptions,
  type AiStopResult,
} from './aiControlProtocol.js';
import {
  attachWarningsToError,
  buildRunReplacedError,
  exchangeAiRequest,
  expectedTimerInstanceIds,
  timersAtCliEnd,
  withWarnings,
  type ExchangeConfig,
  type RequestExchangeResult,
} from './aiControlExchange.js';
import { isAiTask } from '../utils/aiTask.js';
import { isSafeString, isValidTaskId } from '../utils/security.js';
import { displayTitle, taskNoteName } from '../utils/taskTitle.js';
import { TcoError } from '../utils/tcoError.js';

export type { AiCloseOptions, AiCloseResult, AiControlOptions, AiStartResult, AiStopOptions, AiStopResult };

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_POLL_INTERVAL_MS = 100;
const DEFAULT_DELETE_RETRY_DELAYS_MS: readonly number[] = [25, 50];

/**
 * Controls AI tasks running in Obsidian via `obsidian://taskchute` URIs (LEV-459 / LEV-484)
 * and reads each response back from `<logFolder>/ai-requests/<requestId>.json`, deleting
 * the response file once consumed.
 */
export class AiControlService {
  private readonly exchangeConfig: ExchangeConfig;
  private readonly env?: NodeJS.ProcessEnv;

  constructor(
    private readonly vault: VaultService,
    private readonly pathService: PathService,
    private readonly taskMutationService: TaskMutationService,
    private readonly uriDispatchService: UriDispatchService,
    options: AiControlOptions = {},
  ) {
    this.exchangeConfig = {
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      pollIntervalMs: options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
      deleteRetryDelaysMs: options.deleteRetryDelaysMs ?? DEFAULT_DELETE_RETRY_DELAYS_MS,
    };
    this.env = options.env;
  }

  async start(taskId: string): Promise<AiStartResult> {
    const task = await this.verifyAiTask(taskId);
    const { response, warnings } = await this.send('start-ai', {
      taskId: task.taskId,
      ...this.callerEnvParams(),
    });
    const reason = response.reason ?? null;
    const firstRun = response.runs[0];
    return withWarnings({
      requestId: response.requestId,
      taskId: response.task?.taskId ?? task.taskId,
      title: response.task?.name ?? task.title,
      filePath: response.task?.path ?? task.filePath,
      runId: firstRun?.runId ?? null,
      status: firstRun?.status ?? (reason === 'queued' ? 'queued' : null),
      alreadyRunning: reason === 'already_running',
      queued: reason === 'queued',
      reason,
      runs: response.runs,
      handledAt: response.handledAt,
    }, warnings);
  }

  async stop(options: AiStopOptions): Promise<AiStopResult> {
    if (options.taskId !== undefined) {
      const task = await this.verifyAiTask(options.taskId);
      const op = options.timer ? 'stop-timer' : 'stop-ai';
      const { response, warnings } = await this.send(op, { taskId: task.taskId });
      return withWarnings({
        op,
        requestId: response.requestId,
        taskId: response.task?.taskId ?? task.taskId,
        runId: response.runs[0]?.runId ?? null,
        timer: options.timer,
        alreadyStopped: response.reason === 'not_running',
        reason: response.reason ?? null,
        runs: response.runs,
        timers: response.timers ?? [],
        handledAt: response.handledAt,
      }, warnings);
    }

    const runId = validateRunId(options.runId ?? '');
    if (!options.timer) {
      const { response, warnings } = await this.send('stop-ai', { runId });
      return withWarnings({
        op: 'stop-ai' as const,
        requestId: response.requestId,
        taskId: response.task?.taskId ?? response.runs[0]?.taskId ?? null,
        runId: response.runs[0]?.runId ?? runId,
        timer: false,
        alreadyStopped: response.reason === 'not_running',
        reason: response.reason ?? null,
        runs: response.runs,
        timers: response.timers ?? [],
        handledAt: response.handledAt,
      }, warnings);
    }

    return this.stopRunWithTimer(runId);
  }

  async close(options: AiCloseOptions): Promise<AiCloseResult> {
    let taskId: string | undefined;
    let runId: string | undefined;

    if (options.taskId !== undefined) {
      taskId = (await this.verifyAiTask(options.taskId)).taskId;
    } else if (options.runId !== undefined) {
      runId = validateRunId(options.runId);
    }

    const { response, warnings } = await this.send('close-ai-tabs', {
      ...(taskId !== undefined ? { taskId } : {}),
      ...(runId !== undefined ? { runId } : {}),
      scope: options.scope,
    });
    const resolvedTaskId = taskId !== undefined
      ? (response.task?.taskId ?? taskId)
      : (runId !== undefined ? (response.task?.taskId ?? response.runs[0]?.taskId ?? null) : null);

    return withWarnings({
      scope: options.scope,
      requestId: response.requestId,
      taskId: resolvedTaskId,
      runId: runId ?? null,
      closedCount: response.runs.filter(run => !run.tabOpen).length,
      runs: response.runs,
      handledAt: response.handledAt,
    }, warnings);
  }

  /**
   * Two-step stop for `--run <runId> --timer`: plugin v3.1.3 `op=stop-timer` only
   * reads `taskId` and stops any single running AI task when `taskId` is omitted.
   * Query `ai-status` first, verify run & taskId, then pass both `taskId` and `runId`.
   */
  private async stopRunWithTimer(runId: string): Promise<AiStopResult> {
    const statusExchange = await this.send('ai-status', {});
    const statusResponse = statusExchange.response;
    if (this.uriDispatchService.isPlanned) {
      return withWarnings({
        op: 'ai-status' as const,
        requestId: statusResponse.requestId,
        taskId: null,
        runId,
        timer: true,
        alreadyStopped: false,
        reason: null,
        runs: [],
        timers: [],
        handledAt: statusResponse.handledAt,
      }, statusExchange.warnings);
    }

    const matched = statusResponse.runs.find(run => run.runId === runId);
    if (!matched) {
      throw attachWarningsToError(
        new TcoError('not_found', `No run has runId ${runId}.`, {
          details: { reason: 'run_not_found', requestId: statusResponse.requestId },
        }),
        statusExchange.warnings,
      );
    }
    const alreadyStopped = (): AiStopResult => withWarnings({
      op: 'stop-timer' as const,
      requestId: statusResponse.requestId,
      taskId: matched.taskId,
      runId: matched.runId,
      timer: true,
      alreadyStopped: true,
      reason: 'not_running' as const,
      runs: [matched],
      timers: [],
      handledAt: statusResponse.handledAt,
    }, statusExchange.warnings);
    if (!ACTIVE_AI_RUN_STATUSES.has(matched.status)) return alreadyStopped();

    const resolvedTaskId = matched.taskId?.trim() ?? '';
    if (resolvedTaskId === '') {
      throw attachWarningsToError(
        new TcoError('conflict', `Run ${runId} has no task, so it has no timer to stop; omit --timer to stop its AI run.`, {
          details: { reason: 'not_ai_task', requestId: statusResponse.requestId },
        }),
        statusExchange.warnings,
      );
    }
    if (!isValidTaskId(resolvedTaskId)) {
      throw attachWarningsToError(
        new TcoError('io_error', `TaskChute returned an invalid taskId for active run ${runId}.`, {
          details: { requestId: statusResponse.requestId, runId },
        }),
        statusExchange.warnings,
      );
    }

    let expectedInstanceIds = expectedTimerInstanceIds(statusResponse, resolvedTaskId, matched);
    if (typeof matched.cliEndedAt === 'string') {
      const atCliEnd = timersAtCliEnd(statusResponse, resolvedTaskId, matched, matched.cliEndedAt);
      if (atCliEnd.kind === 'none') return alreadyStopped();
      if (atCliEnd.kind !== 'left') {
        const which = atCliEnd.kind === 'newer'
          ? 'a newer run is timing the same task'
          : 'a timer of the same task started at a time tco cannot place before or after it';
        throw attachWarningsToError(
          new TcoError(
            'conflict',
            `Run ${runId} ended its CLI at ${matched.cliEndedAt}, but ${which} (${resolvedTaskId}), so nothing was stopped. Stop the older timer in Obsidian, or run this again after the newer run ends.`,
            {
              details: {
                reason: 'run_replaced',
                expectedRunId: runId,
                requestId: statusResponse.requestId,
                runs: [matched],
                timers: atCliEnd.timers,
              },
            },
          ),
          statusExchange.warnings,
        );
      }
      expectedInstanceIds = atCliEnd.expectedInstanceIds;
    }
    let stopExchange: RequestExchangeResult;
    try {
      stopExchange = await this.send('stop-timer', { taskId: resolvedTaskId, runId: matched.runId });
    } catch (err) {
      throw attachWarningsToError(err, statusExchange.warnings, { prepend: true });
    }

    const allWarnings = [...statusExchange.warnings, ...stopExchange.warnings];
    const stopResponse = stopExchange.response;
    const replacedError = buildRunReplacedError(runId, resolvedTaskId, expectedInstanceIds, stopResponse);
    if (replacedError !== null) {
      throw attachWarningsToError(replacedError, allWarnings);
    }

    return withWarnings({
      op: 'stop-timer' as const,
      requestId: stopResponse.requestId,
      taskId: stopResponse.task?.taskId ?? resolvedTaskId,
      runId: stopResponse.runs[0]?.runId ?? matched.runId,
      timer: true,
      alreadyStopped: stopResponse.reason === 'not_running',
      reason: stopResponse.reason ?? null,
      runs: stopResponse.runs,
      timers: stopResponse.timers ?? [],
      handledAt: stopResponse.handledAt,
    }, allWarnings);
  }

  private send(op: string, params: Record<string, string | undefined>): Promise<RequestExchangeResult> {
    return exchangeAiRequest(this.vault, this.pathService, this.uriDispatchService, op, params, this.exchangeConfig);
  }

  private async verifyAiTask(taskId: string): Promise<{ taskId: string; title: string; filePath: string }> {
    const found = await this.taskMutationService.findTaskByTaskId(taskId);
    if (!found) {
      throw new TcoError('not_found', `Task not found: ${taskId}`);
    }
    const title = displayTitle({ frontmatter: found.frontmatter, name: taskNoteName(found.filePath) });
    if (!isAiTask(found.frontmatter)) {
      throw new TcoError('ai_task', `${title} is not an AI task.`);
    }
    return { taskId, title, filePath: found.filePath };
  }

  private callerEnvParams(): { callerRunId?: string; callerBotId?: string } {
    const env = this.env ?? process.env;
    const readEnv = (key: string): string | undefined => {
      const raw = env[key];
      if (raw === undefined || !isSafeString(raw)) return undefined;
      const trimmed = raw.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    };
    const callerRunId = readEnv('TCO_RUN_ID');
    const callerBotId = readEnv('TCO_BOT_ID');
    return {
      ...(callerRunId !== undefined ? { callerRunId } : {}),
      ...(callerBotId !== undefined ? { callerBotId } : {}),
    };
  }
}
