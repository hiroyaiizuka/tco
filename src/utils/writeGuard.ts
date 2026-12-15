import { WritePlan, type PlannedWrite } from './writePlan.js';
import { format } from 'node:util';
import { formatOutput } from './output.js';
import { isObject } from './object.js';
import { CliExit, exitAfterOutput, runInExitBoundary, type ErrorCode } from './tcoError.js';

/**
 * live writes; dry-run records and reports; readonly records and refuses with
 * exit 1; read-only-command is a command that only reads, run under either
 * switch: its output is as usual, and any write it plans is refused.
 */
export type WriteMode = 'live' | 'dry-run' | 'readonly' | 'read-only-command';

export const READONLY_ERROR = 'TCO_READONLY is set; refusing to write';
export const READ_COMMAND_WROTE_ERROR = 'This command only reads, yet it tried to write; refused under --dry-run / TCO_READONLY';

/**
 * TCO_READONLY=1 is the documented switch. Any other value but empty or "0"
 * (`true`, `yes`, `1 `) also counts: a safety switch that is not quite spelled
 * right must not leave writes on.
 */
export function isReadonlyEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env.TCO_READONLY?.trim() ?? '';
  return value !== '' && value !== '0';
}

/** --dry-run wins over TCO_READONLY: both set reports the plan with exit 0. */
export function writeModeOf(dryRun: boolean, env: NodeJS.ProcessEnv = process.env): WriteMode {
  if (dryRun) return 'dry-run';
  return isReadonlyEnv(env) ? 'readonly' : 'live';
}

/** What a command printed, as a JSON object, or null when it is not one (a line of human output). */
function printedObject(printed: unknown): Record<string, unknown> | null {
  try {
    const parsed: unknown = typeof printed === 'string' ? JSON.parse(printed) : printed;
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function successObject(printed: unknown): Record<string, unknown> | null {
  const parsed = printedObject(printed);
  return parsed?.success === true ? parsed : null;
}

function formatPlannedWrites(writes: PlannedWrite[]): string[] {
  if (writes.length === 0) return ['Nothing to write.'];
  return [
    `Planned writes (${writes.length}):`,
    ...writes.map(w => `  ${w.op.padEnd(6)} ${w.path}${w.bytes === undefined ? '' : ` (${w.bytes} bytes)`}`),
  ];
}

/**
 * Run a command that writes. Live, it just runs. Otherwise the command gets a
 * WritePlan, which its VaultService and ConfigService record writes into
 * instead of making them, and runs through all its reads. Its success output
 * is held back until it finishes and then reported here, in the one place:
 * dry-run adds `dryRun: true` and `plannedWrites` (human: a `[dry-run]` head
 * and the list), readonly replaces it with the refusal and exit 1. Failure
 * output (success:false, or anything on stderr) passes through as it is.
 * Readonly refuses whenever a write was planned, even if no success output was
 * seen; a run that plans no write is not refused: there is nothing to refuse.
 */
export async function runWriting(
  mode: WriteMode,
  json: boolean,
  run: (plan: WritePlan | null) => Promise<void>,
): Promise<void> {
  if (mode === 'live') {
    await run(null);
    return;
  }

  const plan = new WritePlan(mode === 'dry-run');
  const print = console.log;
  const held: unknown[] = [];
  // A failure goes out at once (the command exits right after). A write
  // command's success, or anything a read command prints (its JSON has no
  // `success`), waits for the end of the run.
  const passesThrough = (printed: unknown): boolean => mode === 'read-only-command'
    ? printedObject(printed)?.success === false
    : !successObject(printed);
  console.log = (...args: unknown[]): void => {
    if (json && passesThrough(args[0])) {
      print(...args);
      return;
    }
    held.push(json ? args[0] : format(...args));
  };
  let exited: CliExit | null = null;
  try {
    await runInExitBoundary(() => run(plan));
  } catch (err) {
    if (err instanceof CliExit) {
      exited = err;
    } else {
      throw err;
    }
  } finally {
    console.log = print;
  }

  if (exited?.errorReported) {
    for (const line of held) print(line);
    await exitAfterOutput(exited.exitCode);
    return;
  }

  const refuses = mode === 'readonly' || mode === 'read-only-command';
  if (refuses && plan.writes.length > 0) {
    const error = mode === 'readonly' ? READONLY_ERROR : READ_COMMAND_WROTE_ERROR;
    const code: ErrorCode = mode === 'readonly' ? 'readonly' : 'internal_error';
    if (json) {
      print(formatOutput({ success: false, error, code, plannedWrites: plan.writes }, true));
    } else {
      console.error([`Error: ${error}`, ...formatPlannedWrites(plan.writes)].join('\n'));
    }
    await exitAfterOutput(1);
    return;
  }

  if (refuses) {
    for (const line of held) print(line);
  } else if (held.length === 0) {
    if (plan.writes.length > 0) {
      print(json
        ? formatOutput({ success: true, dryRun: true, plannedWrites: plan.writes }, true)
        : formatPlannedWrites(plan.writes).map(line => `[dry-run] ${line}`).join('\n'));
    }
  } else if (json) {
    for (const line of held) {
      print(formatOutput({ ...successObject(line), dryRun: true, plannedWrites: plan.writes }, true));
    }
  } else {
    const lines = [...held.map(String).join('\n').split('\n'), ...formatPlannedWrites(plan.writes)];
    print(lines.map(line => `[dry-run] ${line}`).join('\n'));
  }

  if (exited !== null) {
    await exitAfterOutput(exited.exitCode);
  }
}
