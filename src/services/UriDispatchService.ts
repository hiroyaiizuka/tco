import { execFile as nodeExecFile, spawn as nodeSpawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { PLANNED_REQUEST_ID, type WritePlan } from '../utils/writePlan.js';
import { TcoError } from '../utils/tcoError.js';

const TASKCHUTE_URI_RE = /^obsidian:\/\/taskchute\?[A-Za-z0-9_.~%&=-]+$/;
const QUERY_KEY_RE = /^[A-Za-z0-9_-]+$/;

export interface ProcessExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface ProcessExecFileOptions {
  windowsHide?: boolean;
  timeoutMs?: number;
}

export interface ProcessSpawnOptions {
  windowsVerbatimArguments?: boolean;
  windowsHide?: boolean;
  stdio?: 'ignore';
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

export interface DispatchCallOptions {
  timeoutMs?: number;
}

export interface ProcessRunner {
  execFile(
    file: string,
    args: readonly string[],
    options?: ProcessExecFileOptions,
  ): Promise<ProcessExecResult>;
  spawn(
    file: string,
    args: readonly string[],
    options?: ProcessSpawnOptions,
  ): Promise<ProcessExecResult>;
}

export interface UriDispatchOptions {
  platform?: NodeJS.Platform;
  runner?: ProcessRunner;
  env?: NodeJS.ProcessEnv;
}

function assertLiveDispatchAllowed(env: NodeJS.ProcessEnv): void {
  if (process.env.JEST_WORKER_ID !== undefined) {
    throw new Error('Refusing to dispatch a live OS URI inside Jest without a mocked ProcessRunner');
  }
  if (env.TCO_DISABLE_LIVE_URI === '1') {
    throw new Error('Refusing to dispatch a live OS URI because TCO_DISABLE_LIVE_URI=1 is set');
  }
}

function timeoutError(label: string, timeoutMs: number): TcoError {
  return new TcoError('io_error', `Timed out running ${label} after ${timeoutMs}ms.`, {
    details: { reason: 'timeout' },
  });
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number | undefined, label: string): Promise<T> {
  if (timeoutMs === undefined) return promise;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(timeoutError(label, timeoutMs));
        }, Math.max(1, timeoutMs));
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function createDefaultProcessRunner(getEnv: () => NodeJS.ProcessEnv): ProcessRunner {
  return {
    execFile(file, args, options) {
      assertLiveDispatchAllowed(getEnv());
      return new Promise((resolve, reject) => {
        let settled = false;
        const child = nodeExecFile(
          file,
          [...args],
          { windowsHide: options?.windowsHide ?? true, encoding: 'utf8' },
          (err, stdout, stderr) => {
            if (settled) return;
            settled = true;
            if (timer !== undefined) clearTimeout(timer);
            if (!err) {
              resolve({ exitCode: 0, stdout: stdout ?? '', stderr: stderr ?? '' });
              return;
            }
            const code = (err as NodeJS.ErrnoException & { code?: string | number | null }).code;
            if (typeof code === 'number') {
              resolve({ exitCode: code, stdout: stdout ?? '', stderr: stderr ?? '' });
              return;
            }
            reject(err);
          },
        );
        const timer = options?.timeoutMs !== undefined
          ? setTimeout(() => {
              if (settled) return;
              settled = true;
              child.kill();
              reject(timeoutError(file, options.timeoutMs!));
            }, Math.max(1, options.timeoutMs))
          : undefined;
      });
    },
    spawn(file, args, options) {
      assertLiveDispatchAllowed(options?.env ?? getEnv());
      return new Promise((resolve, reject) => {
        let settled = false;
        const child = nodeSpawn(file, [...args], {
          windowsVerbatimArguments: options?.windowsVerbatimArguments,
          windowsHide: options?.windowsHide ?? true,
          stdio: options?.stdio ?? 'ignore',
          ...(options?.env !== undefined ? { env: options.env } : {}),
        });
        const timer = options?.timeoutMs !== undefined
          ? setTimeout(() => {
              if (settled) return;
              settled = true;
              child.kill();
              reject(timeoutError(file, options.timeoutMs!));
            }, Math.max(1, options.timeoutMs))
          : undefined;
        child.once('error', err => {
          if (settled) return;
          settled = true;
          if (timer !== undefined) clearTimeout(timer);
          reject(err);
        });
        child.once('close', code => {
          if (settled) return;
          settled = true;
          if (timer !== undefined) clearTimeout(timer);
          resolve({ exitCode: code ?? 1, stdout: '', stderr: '' });
        });
      });
    },
  };
}

/** RFC 3986 percent-encoding: keeps spaces as %20 (never '+') and escapes !'()* for shell safety. */
export function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function validateTaskchuteUri(uri: string): void {
  if (!TASKCHUTE_URI_RE.test(uri)) {
    throw new TcoError('invalid_argument', `Invalid TaskChute URI: "${uri}".`);
  }
}

/**
 * Build an `obsidian://taskchute?...` URI with `vault` first and RFC 3986 encoding.
 * Both `vaultName` and `params.op` are required.
 */
export function buildTaskchuteUri(vaultName: string, params: Record<string, string | undefined>): string {
  if (vaultName.trim() === '') {
    throw new TcoError('invalid_argument', 'Vault name must not be empty when building an obsidian://taskchute URI.');
  }
  const op = params.op;
  if (!op || op.trim() === '') {
    throw new TcoError('invalid_argument', 'Operation (op) is required when building an obsidian://taskchute URI.');
  }

  const entries: Array<[string, string]> = [['vault', vaultName]];
  for (const [key, value] of Object.entries(params)) {
    if (key === 'vault' || value === undefined) continue;
    if (!QUERY_KEY_RE.test(key)) {
      throw new TcoError('invalid_argument', `Invalid URI query parameter name: "${key}".`);
    }
    entries.push([key, value]);
  }

  const query = entries.map(([key, value]) => `${encodeRfc3986(key)}=${encodeRfc3986(value)}`).join('&');
  const uri = `obsidian://taskchute?${query}`;
  validateTaskchuteUri(uri);
  return uri;
}

/**
 * Dispatches `obsidian://taskchute` URIs to a running Obsidian desktop instance
 * without launching Obsidian if it is closed and without touching `~/.obsidian-cli.sock`.
 */
export class UriDispatchService {
  readonly isPlanned: boolean = false;
  private readonly platform: NodeJS.Platform;
  private readonly runner: ProcessRunner;
  private readonly env?: NodeJS.ProcessEnv;

  constructor(options: UriDispatchOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.env = options.env;
    this.runner = options.runner ?? createDefaultProcessRunner(() => this.env ?? process.env);
  }

  nextRequestId(): string {
    return `tco-req-${randomUUID()}`;
  }

  async isObsidianRunning(options: DispatchCallOptions = {}): Promise<boolean> {
    const timeoutMs = options.timeoutMs;
    const execOpts: ProcessExecFileOptions | undefined = timeoutMs !== undefined ? { timeoutMs } : undefined;

    if (this.platform === 'darwin') {
      const result = await withTimeout(
        this.runner.execFile('pgrep', ['-xi', 'Obsidian'], execOpts),
        timeoutMs,
        'pgrep',
      );
      return result.exitCode === 0;
    }
    if (this.platform === 'linux') {
      const result = await withTimeout(
        this.runner.execFile('pgrep', ['-xi', 'obsidian'], execOpts),
        timeoutMs,
        'pgrep',
      );
      return result.exitCode === 0;
    }
    if (this.platform === 'win32') {
      const result = await withTimeout(
        this.runner.execFile(
          'tasklist',
          ['/FI', 'IMAGENAME eq Obsidian.exe', '/FO', 'CSV', '/NH'],
          { windowsHide: true, ...(timeoutMs !== undefined ? { timeoutMs } : {}) },
        ),
        timeoutMs,
        'tasklist',
      );
      if (result.exitCode !== 0) return false;
      return result.stdout
        .split(/\r?\n/)
        .some(line => line.trim().toLowerCase().startsWith('"obsidian.exe",'));
    }
    throw new TcoError(
      'conflict',
      `Unsupported platform for obsidian:// URI dispatch: ${this.platform}.`,
      { details: { reason: 'unsupported_platform' } },
    );
  }

  async assertObsidianRunning(options: DispatchCallOptions = {}): Promise<void> {
    if (!(await this.isObsidianRunning(options))) {
      throw new TcoError(
        'conflict',
        'Obsidian is not running. Open Obsidian with this vault first; tco does not launch Obsidian.',
        { details: { reason: 'obsidian_not_running' } },
      );
    }
  }

  async dispatch(uri: string, options: DispatchCallOptions = {}): Promise<void> {
    validateTaskchuteUri(uri);
    const deadline = options.timeoutMs !== undefined ? Date.now() + options.timeoutMs : undefined;
    const remainingTimeout = (): number | undefined => {
      if (deadline === undefined) return undefined;
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw timeoutError('obsidian:// URI dispatch', options.timeoutMs!);
      }
      return remaining;
    };

    await this.assertObsidianRunning({ timeoutMs: remainingTimeout() });
    const dispatchTimeout = remainingTimeout();
    const execOpts: ProcessExecFileOptions | undefined = dispatchTimeout !== undefined
      ? { timeoutMs: dispatchTimeout }
      : undefined;

    if (this.platform === 'darwin') {
      const result = await withTimeout(
        this.runner.execFile('open', ['-g', uri], execOpts),
        dispatchTimeout,
        'open',
      );
      if (result.exitCode !== 0) {
        const detail = result.stderr.trim();
        throw new TcoError('io_error', `Failed to dispatch obsidian:// URI via open (exit ${result.exitCode})${detail ? `: ${detail}` : ''}.`);
      }
      return;
    }
    if (this.platform === 'linux') {
      const result = await withTimeout(
        this.runner.execFile('xdg-open', [uri], execOpts),
        dispatchTimeout,
        'xdg-open',
      );
      if (result.exitCode !== 0) {
        const detail = result.stderr.trim();
        throw new TcoError('io_error', `Failed to dispatch obsidian:// URI via xdg-open (exit ${result.exitCode})${detail ? `: ${detail}` : ''}.`);
      }
      return;
    }
    if (this.platform === 'win32') {
      const baseEnv = this.env ?? process.env;
      const comspec = baseEnv.COMSPEC || 'cmd.exe';
      // Pass URI via child env so cmd.exe performs single-pass %VAR% expansion without
      // mangling percent-encoded sequences (%20, %E6%97%A5) or %% literals.
      const result = await withTimeout(
        this.runner.spawn(
          comspec,
          ['/d', '/s', '/c', '"start "" "%TCO_TASKCHUTE_URI%""'],
          {
            windowsVerbatimArguments: true,
            windowsHide: true,
            stdio: 'ignore',
            env: { ...baseEnv, TCO_TASKCHUTE_URI: uri },
            ...(dispatchTimeout !== undefined ? { timeoutMs: dispatchTimeout } : {}),
          },
        ),
        dispatchTimeout,
        'cmd.exe start',
      );
      if (result.exitCode !== 0) {
        throw new TcoError('io_error', `Failed to dispatch obsidian:// URI via cmd.exe start (exit ${result.exitCode}).`);
      }
      return;
    }
    throw new TcoError(
      'conflict',
      `Unsupported platform for obsidian:// URI dispatch: ${this.platform}.`,
      { details: { reason: 'unsupported_platform' } },
    );
  }
}

/**
 * Planned URI dispatcher for --dry-run and TCO_READONLY: validates the URI and records
 * `{ op: 'uri', path: uri }` into WritePlan without checking OS processes or firing a URI.
 */
export class PlannedUriDispatchService extends UriDispatchService {
  override readonly isPlanned = true;

  constructor(private readonly plan: WritePlan, options: UriDispatchOptions = {}) {
    super(options);
  }

  override nextRequestId(): string {
    return PLANNED_REQUEST_ID;
  }

  override async dispatch(uri: string, _options?: DispatchCallOptions): Promise<void> {
    validateTaskchuteUri(uri);
    this.plan.record('uri', uri);
  }
}
