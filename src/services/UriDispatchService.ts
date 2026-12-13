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

export interface ProcessRunner {
  execFile(
    file: string,
    args: readonly string[],
    options?: { windowsHide?: boolean },
  ): Promise<ProcessExecResult>;
  spawn(
    file: string,
    args: readonly string[],
    options?: { windowsVerbatimArguments?: boolean; windowsHide?: boolean; stdio?: 'ignore' },
  ): Promise<ProcessExecResult>;
}

export interface UriDispatchOptions {
  platform?: NodeJS.Platform;
  runner?: ProcessRunner;
  env?: NodeJS.ProcessEnv;
}

function assertNotLiveInJest(): void {
  if (process.env.JEST_WORKER_ID !== undefined) {
    throw new Error('Refusing to dispatch a live OS URI inside Jest without a mocked ProcessRunner');
  }
}

function createDefaultProcessRunner(): ProcessRunner {
  return {
    execFile(file, args, options) {
      assertNotLiveInJest();
      return new Promise((resolve, reject) => {
        nodeExecFile(
          file,
          [...args],
          { windowsHide: options?.windowsHide ?? true, encoding: 'utf8' },
          (err, stdout, stderr) => {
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
      });
    },
    spawn(file, args, options) {
      assertNotLiveInJest();
      return new Promise((resolve, reject) => {
        const child = nodeSpawn(file, [...args], {
          windowsVerbatimArguments: options?.windowsVerbatimArguments,
          windowsHide: options?.windowsHide ?? true,
          stdio: options?.stdio ?? 'ignore',
        });
        child.once('error', reject);
        child.once('close', code => {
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
    this.runner = options.runner ?? createDefaultProcessRunner();
    this.env = options.env;
  }

  nextRequestId(): string {
    return `tco-req-${randomUUID()}`;
  }

  async isObsidianRunning(): Promise<boolean> {
    if (this.platform === 'darwin') {
      const result = await this.runner.execFile('pgrep', ['-xi', 'Obsidian']);
      return result.exitCode === 0;
    }
    if (this.platform === 'linux') {
      const result = await this.runner.execFile('pgrep', ['-xi', 'obsidian']);
      return result.exitCode === 0;
    }
    if (this.platform === 'win32') {
      const result = await this.runner.execFile(
        'tasklist',
        ['/FI', 'IMAGENAME eq Obsidian.exe', '/FO', 'CSV', '/NH'],
        { windowsHide: true },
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

  async assertObsidianRunning(): Promise<void> {
    if (!(await this.isObsidianRunning())) {
      throw new TcoError(
        'conflict',
        'Obsidian is not running. Open Obsidian with this vault first; tco does not launch Obsidian.',
        { details: { reason: 'obsidian_not_running' } },
      );
    }
  }

  async dispatch(uri: string): Promise<void> {
    validateTaskchuteUri(uri);
    await this.assertObsidianRunning();

    if (this.platform === 'darwin') {
      const result = await this.runner.execFile('open', ['-g', uri]);
      if (result.exitCode !== 0) {
        const detail = result.stderr.trim();
        throw new TcoError('io_error', `Failed to dispatch obsidian:// URI via open (exit ${result.exitCode})${detail ? `: ${detail}` : ''}.`);
      }
      return;
    }
    if (this.platform === 'linux') {
      const result = await this.runner.execFile('xdg-open', [uri]);
      if (result.exitCode !== 0) {
        const detail = result.stderr.trim();
        throw new TcoError('io_error', `Failed to dispatch obsidian:// URI via xdg-open (exit ${result.exitCode})${detail ? `: ${detail}` : ''}.`);
      }
      return;
    }
    if (this.platform === 'win32') {
      const env = this.env ?? process.env;
      const comspec = env.COMSPEC || 'cmd.exe';
      const escapedUri = uri.replace(/%/g, '%%');
      const result = await this.runner.spawn(
        comspec,
        ['/d', '/s', '/c', `"start "" "${escapedUri}""`],
        { windowsVerbatimArguments: true, windowsHide: true, stdio: 'ignore' },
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

  override async dispatch(uri: string): Promise<void> {
    validateTaskchuteUri(uri);
    this.plan.record('uri', uri);
  }
}
