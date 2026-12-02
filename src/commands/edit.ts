import { readFile } from 'node:fs/promises';
import type { ServiceContainer } from '../cli.js';
import type { EditRequest, EditResult, NoteFields } from '../services/TaskEditService.js';
import { isValidTime } from '../utils/date.js';
import { formatOutput } from '../utils/output.js';
import { isSafeString, isValidTaskId, MAX_ESTIMATE_MINUTES, MAX_TASK_NAME_LENGTH } from '../utils/security.js';

export interface EditOptions {
  json: boolean;
  title?: string;
  /** `false` is --no-time; likewise for estimate and project. */
  time?: string | false;
  estimate?: number | false;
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
    if (!isValidTime(options.time)) {
      throw new Error(`Invalid time format: "${options.time}". Use HH:mm (0-23 hours, 0-59 minutes).`);
    }
    const [h, m] = options.time.split(':');
    request.scheduledTime = `${h.padStart(2, '0')}:${m}`;
  }
  if (options.estimate === false) {
    request.estimatedMinutes = null;
  } else if (options.estimate !== undefined) {
    if (!Number.isInteger(options.estimate) || options.estimate < 1 || options.estimate > MAX_ESTIMATE_MINUTES) {
      throw new Error(`Invalid estimate value: "${options.estimate}". Must be a whole number of minutes from 1 to ${MAX_ESTIMATE_MINUTES}.`);
    }
    request.estimatedMinutes = options.estimate;
  }
  if (options.project === false) {
    request.project = null;
  } else if (options.project !== undefined) {
    request.project = checkText('--project', options.project);
  }

  const body = options.bodyFile === undefined ? options.body : await readBodyFile(options.bodyFile, readStdin);
  if (body !== undefined) {
    if (body.includes('\0')) throw new Error('The body must not contain null bytes.');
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

async function readBodyFile(path: string, readStdin: () => Promise<string>): Promise<string> {
  if (path === '-') return readStdin();
  try {
    return await readFile(path, 'utf8');
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Cannot read --body-file "${path}": ${reason}`);
  }
}

async function readAllStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
  return Buffer.concat(chunks).toString('utf8');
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
