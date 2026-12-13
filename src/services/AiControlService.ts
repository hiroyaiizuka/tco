import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import type { TaskMutationService } from './TaskMutationService.js';
import { buildTaskchuteUri, type UriDispatchService } from './UriDispatchService.js';
import {
  ACTIVE_AI_RUN_STATUSES,
  AI_REQUESTS_FOLDER,
  mapPluginFailureToError,
  parseAiRequestResponse,
  validateRunId,
  type AiRequestReason,
  type AiRequestResponse,
  type AiRequestRunInfo,
  type AiRequestScope,
  type AiRequestTimerInfo,
} from './aiControlProtocol.js';
import { isAiTask } from '../utils/aiTask.js';
import { isSafeString } from '../utils/security.js';
import { displayTitle, taskNoteName } from '../utils/taskTitle.js';
import { TcoError } from '../utils/tcoError.js';

export interface AiControlOptions {
  timeoutMs?: number;
  pollIntervalMs?: number;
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
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_POLL_INTERVAL_MS = 100;

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Controls AI tasks running in Obsidian via `obsidian://taskchute` URIs (LEV-459 / LEV-484)
 * and reads each response back from `<logFolder>/ai-requests/<requestId>.json`, deleting
 * the response file once consumed.
 */
export class AiControlService {
  private readonly timeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly env?: NodeJS.ProcessEnv;

  constructor(
    private readonly vault: VaultService,
    private readonly pathService: PathService,
    private readonly taskMutationService: TaskMutationService,
    private readonly uriDispatchService: UriDispatchService,
    options: AiControlOptions = {},
  ) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.env = options.env;
  }

  async start(taskId: string): Promise<AiStartResult> {
    const task = await this.verifyAiTask(taskId);
    const caller = this.callerEnvParams();
    const response = await this.sendRequest('start-ai', {
      taskId: task.taskId,
      ...caller,
    });
    const reason = response.reason ?? null;
    const firstRun = response.runs[0];
    return {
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
    };
  }

  async stop(options: AiStopOptions): Promise<AiStopResult> {
    if (options.taskId !== undefined) {
      const task = await this.verifyAiTask(options.taskId);
      const op = options.timer ? 'stop-timer' : 'stop-ai';
      const response = await this.sendRequest(op, { taskId: task.taskId });
      return {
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
      };
    }

    const runId = validateRunId(options.runId ?? '');
    if (!options.timer) {
      const response = await this.sendRequest('stop-ai', { runId });
      return {
        op: 'stop-ai',
        requestId: response.requestId,
        taskId: response.task?.taskId ?? response.runs[0]?.taskId ?? null,
        runId: response.runs[0]?.runId ?? runId,
        timer: false,
        alreadyStopped: response.reason === 'not_running',
        reason: response.reason ?? null,
        runs: response.runs,
        timers: response.timers ?? [],
        handledAt: response.handledAt,
      };
    }

    // Safety guard: the plugin's `op=stop-timer` ignores `runId` and stops any
    // single running AI task when `taskId` is omitted. Always inspect `ai-status`
    // first and only send `stop-timer&taskId=<taskId>` if this exact run is still active.
    const statusResponse = await this.sendRequest('ai-status', {});
    if (this.uriDispatchService.isPlanned) {
      return {
        op: 'ai-status',
        requestId: statusResponse.requestId,
        taskId: null,
        runId,
        timer: true,
        alreadyStopped: false,
        reason: null,
        runs: [],
        timers: [],
        handledAt: statusResponse.handledAt,
      };
    }

    const matched = statusResponse.runs.find(run => run.runId === runId);
    if (!matched) {
      throw new TcoError('not_found', `No run has runId ${runId}.`, {
        details: { reason: 'run_not_found', requestId: statusResponse.requestId },
      });
    }
    if (!ACTIVE_AI_RUN_STATUSES.has(matched.status)) {
      return {
        op: 'stop-timer',
        requestId: statusResponse.requestId,
        taskId: matched.taskId,
        runId: matched.runId,
        timer: true,
        alreadyStopped: true,
        reason: 'not_running',
        runs: [matched],
        timers: [],
        handledAt: statusResponse.handledAt,
      };
    }
    if (matched.kind !== 'task' || !matched.taskId) {
      throw new TcoError(
        'conflict',
        `Run ${runId} is a session without a task timer; omit --timer to stop its AI run.`,
        { details: { reason: 'not_ai_task', requestId: statusResponse.requestId } },
      );
    }

    const stopResponse = await this.sendRequest('stop-timer', { taskId: matched.taskId });
    return {
      op: 'stop-timer',
      requestId: stopResponse.requestId,
      taskId: stopResponse.task?.taskId ?? matched.taskId,
      runId: matched.runId,
      timer: true,
      alreadyStopped: stopResponse.reason === 'not_running',
      reason: stopResponse.reason ?? null,
      runs: stopResponse.runs.length > 0 ? stopResponse.runs : [matched],
      timers: stopResponse.timers ?? [],
      handledAt: stopResponse.handledAt,
    };
  }

  async close(options: AiCloseOptions): Promise<AiCloseResult> {
    let taskId: string | undefined;
    let runId: string | undefined;

    if (options.taskId !== undefined) {
      const task = await this.verifyAiTask(options.taskId);
      taskId = task.taskId;
    } else if (options.runId !== undefined) {
      runId = validateRunId(options.runId);
    }

    const response = await this.sendRequest('close-ai-tabs', {
      ...(taskId !== undefined ? { taskId } : {}),
      ...(runId !== undefined ? { runId } : {}),
      scope: options.scope,
    });
    const resolvedTaskId = taskId !== undefined
      ? (response.task?.taskId ?? taskId)
      : (runId !== undefined ? (response.task?.taskId ?? response.runs[0]?.taskId ?? null) : null);

    return {
      scope: options.scope,
      requestId: response.requestId,
      taskId: resolvedTaskId,
      runId: runId ?? null,
      closedCount: response.runs.filter(run => !run.tabOpen).length,
      runs: response.runs,
      handledAt: response.handledAt,
    };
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

  private async sendRequest(
    op: string,
    params: Record<string, string | undefined>,
  ): Promise<AiRequestResponse> {
    const requestId = this.uriDispatchService.nextRequestId();
    const vaultName = this.vault.getVaultName();
    const uri = buildTaskchuteUri(vaultName, { op, requestId, ...params });
    await this.uriDispatchService.dispatch(uri);

    if (this.uriDispatchService.isPlanned) {
      return {
        schemaVersion: 1,
        requestId,
        op,
        ok: true,
        handledAt: new Date().toISOString(),
        runs: [],
        timers: [],
      };
    }

    const response = await this.waitForResponse(requestId, vaultName);
    if (!response.ok) {
      throw mapPluginFailureToError(response);
    }
    return response;
  }

  private async waitForResponse(requestId: string, vaultName: string): Promise<AiRequestResponse> {
    const responseRelPath = `${this.pathService.getLogDataPath()}/${AI_REQUESTS_FOLDER}/${requestId}.json`;
    const deadline = Date.now() + this.timeoutMs;

    for (;;) {
      if (this.vault.fileExists(responseRelPath)) {
        try {
          const raw = await this.vault.readFile(responseRelPath);
          return parseAiRequestResponse(raw, requestId, responseRelPath);
        } finally {
          await this.vault.deleteFile(responseRelPath).catch(() => undefined);
        }
      }
      if (Date.now() >= deadline) {
        throw new TcoError(
          'io_error',
          `Timed out waiting for TaskChute in Obsidian to answer request ${requestId} (${responseRelPath}). Check that the vault "${vaultName}" is open in Obsidian and TaskChute Plus 3.1.2+ is enabled.`,
          { details: { reason: 'timeout', requestId } },
        );
      }
      const remaining = deadline - Date.now();
      await sleep(Math.min(this.pollIntervalMs, Math.max(1, remaining)));
    }
  }
}
