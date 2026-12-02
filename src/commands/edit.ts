import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import type { ServiceContainer } from '../cli.js';
import type { EditRequest, EditResult, NoteFields } from '../services/TaskEditService.js';
import { normalizeReminderTime } from '../services/FrontmatterService.js';
import { parseStrictInteger } from '../utils/number.js';
import { formatOutput } from '../utils/output.js';
import { isSafeString, isValidTaskId, MAX_ESTIMATE_MINUTES, MAX_TASK_NAME_LENGTH } from '../utils/security.js';

export interface EditOptions {
  json: boolean;
  title?: string;
  /** `false` is --no-time; likewise for estimate and project. */
  time?: string | false;
  estimate?: string | false;
  project?: string | false;
  body?: string;
  bodyFile?: string;
  /** Every option given on the command line, by commander name ('time', 'no-time', …), to catch a set and a clear of one field. */
  given?: ReadonlySet<string>;
  /** Printed after the error when no field is given (human output only). */
  help?: string;
}

class UsageError extends Error {}

const PAIRS = ['time', 'estimate', 'project'] as const;

/** Change a task note's display title, scheduled time, estimate, project or body; the file name stays. */
export async function editCommand(
  services: ServiceContainer,
  taskId: string,
  options: EditOptions = { json: false },
  readStdin: () => Promise<string> = readAllStdin,
): Promise<void> {
  try {
    if (!isValidTaskId(taskId)) {
      throw new Error(`Invalid taskId format: "${taskId}". Expected "tc-task-<id>".`);
    }
    const request = await editRequest(options, readStdin);
    const result = await services.taskEditService.edit(taskId, request);
    if (options.json) {
      console.log(formatOutput({ success: true, action: 'edit', ...result }, true));
    } else {
      console.log(describe(result));
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (options.json) {
      console.log(formatOutput({ success: false, error: msg }, true));
    } else {
      console.error(`Error: ${msg}`);
      if (err instanceof UsageError && options.help) console.error(`\n${options.help}`);
    }
    process.exit(1);
  }
}

/** Check every option before anything is read from the vault; a bad one writes nothing. */
async function editRequest(options: EditOptions, readStdin: () => Promise<string>): Promise<EditRequest> {
  const given = options.given ?? new Set<string>();
  for (const name of PAIRS) {
    if (given.has(name) && given.has(`no-${name}`)) {
      throw new UsageError(`--${name} and --no-${name} cannot be used together.`);
    }
  }
  if (options.body !== undefined && options.bodyFile !== undefined) {
    throw new UsageError('--body and --body-file cannot be used together.');
  }

  const request: EditRequest = {};
  if (options.title !== undefined) request.title = checkText('--title', options.title);
  if (options.time === false) {
    request.scheduledTime = null;
  } else if (options.time !== undefined) {
    const time = normalizeReminderTime(options.time);
    if (!time) throw new Error(`Invalid time format: "${options.time}". Use HH:mm (0-23 hours, 0-59 minutes).`);
    request.scheduledTime = time;
  }
  if (options.estimate === false) {
    request.estimatedMinutes = null;
  } else if (options.estimate !== undefined) {
    const minutes = parseStrictInteger(options.estimate);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_ESTIMATE_MINUTES) {
      throw new Error(`Invalid estimate value: "${options.estimate}". Must be a whole number of minutes from 1 to ${MAX_ESTIMATE_MINUTES}.`);
    }
    request.estimatedMinutes = minutes;
  }
  if (options.project === false) {
    request.project = null;
  } else if (options.project !== undefined) {
    request.project = checkText('--project', options.project);
  }

  const body = options.bodyFile === undefined ? options.body : await readBodyFile(options.bodyFile, readStdin);
  if (body !== undefined) {
    if (body.includes('\0')) throw new Error('The body must not contain null bytes.');
    // Clearing the body is spelled out (--body ''); an empty file or pipe is more likely a mistake.
    if (body === '' && options.bodyFile !== undefined) {
      throw new Error(`--body-file ${options.bodyFile === '-' ? 'got nothing on stdin' : `"${options.bodyFile}" is empty`}; use --body '' to clear the body.`);
    }
    request.body = body === '' || body.endsWith('\n') ? body : `${body}\n`;
  }

  if (Object.keys(request).length === 0) {
    throw new UsageError('Nothing to edit. Give at least one of --title, --time/--no-time, --estimate/--no-estimate, --project/--no-project, --body/--body-file.');
  }
  return request;
}

function checkText(option: string, value: string): string {
  if (value.trim() === '') throw new Error(`${option} must not be empty.`);
  if (!isSafeString(value)) throw new Error(`${option} must not contain control characters.`);
  if (value.length > MAX_TASK_NAME_LENGTH) {
    throw new Error(`${option} is too long (${value.length} chars). Maximum is ${MAX_TASK_NAME_LENGTH} characters.`);
  }
  return value;
}

/** A note body larger than this is surely a wrong file or pipe. */
const MAX_BODY_BYTES = 1024 * 1024;
const TOO_LARGE = `The body is larger than ${MAX_BODY_BYTES} bytes.`;

/**
 * The one file tco reads outside the vault: the body the caller hands over, as
 * it could through stdin. Only a regular file, and only up to MAX_BODY_BYTES.
 */
async function readBodyFile(path: string, readStdin: () => Promise<string>): Promise<string> {
  if (path === '-') return readStdin();
  // One handle for the check and the read, opened without blocking on a FIFO.
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    if (!(await handle.stat()).isFile()) throw new Error('not a regular file');
  } catch (err) {
    await handle?.close();
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Cannot read --body-file "${path}": ${reason}`);
  }
  try {
    const buffer = Buffer.allocUnsafe(MAX_BODY_BYTES + 1);
    let length = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
      if (bytesRead === 0) break;
      length += bytesRead;
      if (length > MAX_BODY_BYTES) throw new Error(TOO_LARGE);
    }
    return decodeBody(buffer.subarray(0, length), `--body-file "${path}"`);
  } finally {
    await handle.close();
  }
}

/**
 * UTF-8 only: text in another encoding (Shift_JIS, …) is refused rather than
 * written over the body as U+FFFD. A BOM belongs to the file, not to the body, and is dropped.
 */
function decodeBody(bytes: Uint8Array, source: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`${source} is not UTF-8 text.`);
  }
}

async function readAllStdin(): Promise<string> {
  if (process.stdin.isTTY) throw new Error('--body-file - reads the body from stdin; pipe it in.');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new Error(TOO_LARGE);
    chunks.push(buffer);
  }
  return decodeBody(Buffer.concat(chunks), 'stdin');
}

const SHOWN: Record<string, keyof NoteFields> = {
  title: 'title',
  scheduled_time: 'scheduledTime',
  estimatedMinutes: 'estimatedMinutes',
  project: 'project',
};

/** "title: old → new" per changed field, "body: 120 chars → 340 chars" for the body. */
function describe(result: EditResult): string {
  if (result.changed.length === 0) return `No changes to ${result.taskId} (${result.filePath})`;
  const shown = (v: NoteFields[keyof NoteFields]): string => (v === null ? '(none)' : String(v));
  const lines = [`Edited ${result.taskId} (${result.filePath})`];
  for (const key of result.changed) {
    const field = SHOWN[key];
    if (field) {
      lines.push(`  ${key}: ${shown(result.before[field])} → ${shown(result.after[field])}`);
    } else if (key === 'body') {
      lines.push(`  body: ${result.before.bodyLength} chars → ${result.after.bodyLength} chars`);
    } else {
      lines.push(`  ${key}: removed`);
    }
  }
  return lines.join('\n');
}
