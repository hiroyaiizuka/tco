import type { ServiceContainer } from '../cli.js';
import { AiWaitService, type WaitClock, type WaitResult, type WaitTask } from '../services/AiWaitService.js';
import { isReportRunId } from '../services/aiRunReport.js';
import type { WaitRun } from '../services/aiWaitSettle.js';
import { parseTaskSelector, resolveTaskSelector } from '../services/taskSelector.js';
import { isAiTask } from '../utils/aiTask.js';
import { formatOutput } from '../utils/output.js';
import { printable, truncate } from '../utils/table.js';
import { displayTitle, taskNoteName } from '../utils/taskTitle.js';
import { classifyError, failCommand, TcoError } from '../utils/tcoError.js';

export interface AiWaitOptions {
  json: boolean;
  run?: string;
  any?: boolean;
  timeout?: string;
  help?: string;
}

/** What a test gives instead of the clock and stderr. */
export interface AiWaitDeps {
  clock?: WaitClock;
  note?: (line: string) => void;
}

const MAX_TIMEOUT_MINUTES = 1440;
const TIMEOUT_RE = /^(?:\d+(?:\.\d*)?|\.\d+)$/;

/** --timeout in minutes: more than 0, at most a day, decimals too. */
function timeoutOf(value: string | undefined): number {
  const minutes = value !== undefined && TIMEOUT_RE.test(value.trim()) ? Number(value.trim()) : NaN;
  if (!(minutes > 0 && minutes <= MAX_TIMEOUT_MINUTES)) {
    throw new TcoError('invalid_argument', `Invalid --timeout: ${value === undefined ? 'none given' : `"${value}"`}. ` +
      `Give the minutes to wait at most, more than 0 and at most ${MAX_TIMEOUT_MINUTES} (decimals too, as 0.5).`);
  }
  return minutes;
}

/** Waits, reading only, until the runs of AI tasks end, and tells how they did (LEV-483). */
export async function aiWaitCommand(
  services: ServiceContainer,
  selectors: string[],
  options: AiWaitOptions,
  deps: AiWaitDeps = {},
  now: Date = new Date(),
): Promise<void> {
  try {
    const minutes = timeoutOf(options.timeout);
    if (selectors.length === 0) throw new TcoError('invalid_argument', 'Give the AI task to wait for: tco ai wait <taskId>... --timeout <minutes>.');
    if (options.run !== undefined && selectors.length > 1) {
      throw new TcoError('invalid_argument', '--run waits for one run of one task: give one <taskId> with it.');
    }
    if (options.run !== undefined && !isReportRunId(options.run)) {
      throw new TcoError('invalid_argument', `Invalid --run: "${options.run}". Expected "ai-run-" followed by lowercase letters, digits, "-" or "_", ` +
        'at most 128 characters in all.');
    }
    for (const selector of selectors) parseTaskSelector(selector);

    const tasks = await tasksOf(services, selectors, now);
    const wait = new AiWaitService({ ...services, clock: deps.clock, note: deps.note ?? (line => console.error(line)) });
    const result = await wait.wait({
      tasks,
      runId: options.run,
      any: options.any === true,
      timeoutMs: minutes * 60_000,
      timeoutText: `${minutes}m`,
      begunAt: now,
    });
    if (result.kind !== 'done') throw unfinished(result, minutes);

    if (options.json) {
      console.log(formatOutput({ success: true, action: 'ai-wait', runs: result.runs }, true));
      return;
    }
    console.log(printable(runLines(result.runs)));
  } catch (err) {
    // The messages carry ids and paths read from the ledger, logs and reports: no control character reaches a terminal.
    const runs = err instanceof TcoError && Array.isArray(err.details?.runs) ? `\n${runLines(err.details.runs as WaitRun[])}` : '';
    failCommand(err, {
      json: options.json,
      help: options.help,
      humanMessage: printable(`Error: ${classifyError(err).message}${runs}`),
    });
  }
}

/** The tasks given, each an AI task and given once. */
async function tasksOf(services: ServiceContainer, selectors: string[], now: Date): Promise<WaitTask[]> {
  const tasks: WaitTask[] = [];
  for (const selector of selectors) {
    const { taskId } = await resolveTaskSelector(services, selector, { scope: 'task', now });
    if (tasks.some(task => task.taskId === taskId)) {
      throw new TcoError('invalid_argument', `${selector} is ${taskId}, which is given already: give each task once.`);
    }
    const found = await services.taskMutationService.findTaskByTaskId(taskId);
    if (!found) throw new TcoError('not_found', `Task not found: ${taskId}`);
    const name = taskNoteName(found.filePath);
    const title = displayTitle({ frontmatter: found.frontmatter, name });
    if (!isAiTask(found.frontmatter)) throw new TcoError('ai_task', `${title} is not an AI task.`);
    tasks.push({ taskId, title, note: { taskId, filePath: found.filePath, name } });
  }
  return tasks;
}

/** A wait that ended without the runs: exit 2, with what came of them so far. */
function unfinished(result: WaitResult, minutes: number): TcoError {
  const open = result.runs.filter(run => !run.done).length;
  const { runs } = result;
  if (result.kind === 'timed-out') {
    // tco stops no run, yet cannot tell one goes on: a ledger Obsidian left as it quit still says running.
    const quiet = result.quietLedgerSince === null
      ? ''
      : ` The run ledger was last written at ${result.quietLedgerSince}, over 3 minutes before: Obsidian may have quit, and the ledger no longer tells whether a run is at work.`;
    return new TcoError('conflict', `Timed out after ${minutes}m: ${open} of ${runs.length} ${runs.length === 1 ? 'run' : 'runs'} ${open === 1 ? 'has' : 'have'} not ended. ` +
      `Nothing was written and tco stopped no run: see tco ai logs to know whether ${open === 1 ? 'it' : 'they'} ended.${quiet}`,
    { exitCode: 2, details: { reason: 'wait_timed_out', timedOut: true, runs } });
  }
  const replaced = runs.filter(run => !run.done && run.newRunId !== null).map(run => `${run.runId} by ${run.newRunId}`);
  return new TcoError('conflict', `A newer run of the task started before the run waited for ended: ${replaced.join(', ')}. ` +
    'Nothing was written.', { exitCode: 2, details: { reason: 'run_replaced', superseded: true, runs } });
}

const SUMMARY_LENGTH = 100;

/** The runs as people read them: one line each, then what it reported, a newer run, and its warnings. */
function runLines(runs: WaitRun[]): string {
  return runs.flatMap(run => {
    const head = `${run.title} (${run.runId}): ${stateOf(run)}`;
    const cost = run.costUsd === null ? '' : `, $${run.costUsd}`;
    const time = run.durationSec === null ? '' : `, ${run.durationSec}s`;
    return [
      `${head}${run.done ? `${time}${cost}` : ''}`,
      ...(run.outcome === null ? [] : [`  reported ${run.outcome}: ${truncate((run.summary ?? '').replace(/\s+/g, ' '), SUMMARY_LENGTH)}`]),
      ...(run.newRunId === null ? [] : [`  a newer run of the task: ${run.newRunId}`]),
      ...(run.warnings ?? []).map(warning => `  Warning: ${warning.message}`),
    ];
  }).join('\n');
}

function stateOf(run: WaitRun): string {
  if (run.warnings?.some(({ code }) => code === 'terminal-still-open')) return 'reported, its terminal still open';
  // A run whose CLI ended keeps running in the ledger while its tab stays open (cliEndedAt).
  if (run.done && run.status === 'running') return 'its CLI ended';
  if (run.done) return `ended ${run.status ?? '(no status)'}`;
  if (run.queued) return 'queued';
  if (run.newRunId !== null) return `replaced, ${run.status ?? 'no status'}`;
  return `not ended${run.status === null ? '' : `, ${run.status}`}`;
}
