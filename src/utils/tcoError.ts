import { AsyncLocalStorage } from 'node:async_hooks';

export const ERROR_CODES = [
  'not_found',
  'ambiguous',
  'readonly',
  'invalid_argument',
  'ai_task',
  'goal_feature_off',
  'conflict',
  'io_error',
  'internal_error',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface TcoErrorOptions {
  exitCode?: number;
  details?: Record<string, unknown>;
  cause?: unknown;
}

/** Structured CLI error with a machine-readable code, exit status, and optional JSON details. */
export class TcoError extends Error {
  readonly code: ErrorCode;
  readonly exitCode: number;
  readonly details?: Record<string, unknown>;

  constructor(code: ErrorCode, message: string, options: TcoErrorOptions = {}) {
    super(message);
    this.name = 'TcoError';
    this.code = code;
    this.exitCode = options.exitCode ?? 1;
    this.details = options.details;
    if (options.cause !== undefined) {
      this.cause = options.cause;
    }
  }
}

/** Usage / flag-combination error; human mode also prints the command's help text when provided. */
export class UsageError extends TcoError {
  constructor(message: string) {
    super('invalid_argument', message);
    this.name = 'UsageError';
  }
}

/** Internal exit signal caught by writeGuard so buffered stdout is flushed before process.exit. */
export class CliExit {
  readonly errorReported: boolean;

  constructor(readonly exitCode: number, options: { errorReported?: boolean } = {}) {
    this.errorReported = options.errorReported ?? false;
  }
}

const exitBoundary = new AsyncLocalStorage<boolean>();

export function runInExitBoundary<T>(fn: () => Promise<T>): Promise<T> {
  return exitBoundary.run(true, fn);
}

/** Exit immediately, or unwind cleanly through writeGuard when running inside a write-guard boundary. */
export function exitCli(exitCode: number, options?: { errorReported?: boolean }): void {
  if (exitBoundary.getStore() === true) {
    throw new CliExit(exitCode, options);
  }
  process.exit(exitCode);
}

/** Exit once what was printed is out: process.exit drops what a slow reader of a pipe has not taken yet. */
export async function exitAfterOutput(exitCode: number): Promise<void> {
  for (const stream of [process.stdout, process.stderr]) {
    // A reader that closed its end is an error here, and no reason to wait on.
    if (stream.writableLength > 0) await new Promise(done => stream.once('error', done).write('', done));
  }
  process.exit(exitCode);
}

export interface ClassifiedError {
  message: string;
  code: ErrorCode;
  exitCode: number;
  details?: Record<string, unknown>;
}

const NODE_ERRNO_RE = /^E[A-Z0-9]+$/;

function errorMessageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null && 'message' in error && typeof (error as { message: unknown }).message === 'string') {
    return (error as { message: string }).message;
  }
  return String(error);
}

/** Extract a NodeJS ErrnoException code even across VM realms (e.g. Jest). */
export function nodeErrnoOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  const code = (error as { code: unknown }).code;
  return typeof code === 'string' && NODE_ERRNO_RE.test(code) ? code : undefined;
}

/** Classify any thrown value into a message, ErrorCode, exitCode, and optional JSON details. */
export function classifyError(error: unknown): ClassifiedError {
  if (error instanceof TcoError) {
    return {
      message: error.message,
      code: error.code,
      exitCode: error.exitCode,
      details: error.details,
    };
  }
  const errno = nodeErrnoOf(error);
  if (errno !== undefined) {
    return {
      message: errorMessageOf(error),
      code: errno === 'ENOENT' ? 'not_found' : 'io_error',
      exitCode: 1,
    };
  }
  return { message: errorMessageOf(error), code: 'internal_error', exitCode: 1 };
}

/** Build the standard `{ success: false, error, code, ...details }` payload for `--json`. */
export function errorJsonPayload(error: unknown, extra?: Record<string, unknown>): Record<string, unknown> {
  const info = classifyError(error);
  return {
    success: false,
    error: info.message,
    code: info.code,
    ...info.details,
    ...extra,
  };
}

export interface FailCommandOptions {
  json: boolean;
  help?: string;
  extra?: Record<string, unknown>;
  humanMessage?: string;
}

/** Print a command's error in JSON or human mode and exit with the error's exitCode. */
export function failCommand(error: unknown, options: FailCommandOptions): void {
  const info = classifyError(error);
  if (options.json) {
    console.log(JSON.stringify(errorJsonPayload(error, options.extra), null, 2));
  } else {
    console.error(options.humanMessage ?? `Error: ${info.message}`);
    if (error instanceof UsageError && options.help) {
      console.error(`\n${options.help}`);
    }
  }
  exitCli(info.exitCode, { errorReported: true });
}
