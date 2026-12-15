import type { ServiceContainer } from '../cli.js';
import { checkReportContent, isReportRunId } from '../services/aiRunReport.js';
import { parseTaskSelector, resolveTaskSelector } from '../services/taskSelector.js';
import { isAiTask } from '../utils/aiTask.js';
import { formatOutput } from '../utils/output.js';
import { isValidTaskId } from '../utils/security.js';
import { displayTitle, taskNoteName } from '../utils/taskTitle.js';
import { failCommand, TcoError, UsageError } from '../utils/tcoError.js';

export interface AiReportCommandOptions {
  json: boolean;
  run?: string;
  outcome: string;
  summary: string;
  artifact?: string[];
  help?: string;
}

/** An environment variable the plugin sets for the run; a blank one is none. */
function fromEnv(env: NodeJS.ProcessEnv, name: 'TCO_TASK_ID' | 'TCO_RUN_ID'): string | undefined {
  const value = env[name];
  return value === undefined || value.trim() === '' ? undefined : value;
}

/** The task given, else the one of TCO_TASK_ID. */
async function taskIdOf(services: ServiceContainer, given: string | undefined, env: NodeJS.ProcessEnv, now: Date): Promise<string> {
  if (given !== undefined) return (await resolveTaskSelector(services, given, { scope: 'task', now })).taskId;
  const taskId = fromEnv(env, 'TCO_TASK_ID');
  if (taskId === undefined) {
    throw new UsageError('No task to report on: TCO_TASK_ID is not set. Give the task and its run both as arguments, ' +
      'tco ai report <taskId> --run <runId>: TCO_RUN_ID counts only together with TCO_TASK_ID.');
  }
  if (!isValidTaskId(taskId)) throw new TcoError('invalid_argument', `Invalid TCO_TASK_ID: "${taskId}". Expected tc-task-<id>.`);
  return taskId;
}

/** `--run`, else TCO_RUN_ID, which is a run of TCO_TASK_ID: for any other task it would name the wrong run. */
function runIdOf(given: string | undefined, taskId: string, env: NodeJS.ProcessEnv): string {
  if (given !== undefined) return checkRunId('--run', given);
  const runId = fromEnv(env, 'TCO_RUN_ID');
  if (runId === undefined) throw new UsageError('No run to report for: give --run <runId>, or run this where TCO_RUN_ID is set.');
  const runsTask = fromEnv(env, 'TCO_TASK_ID');
  if (runsTask === undefined) {
    throw new UsageError('TCO_TASK_ID is not set, so tco cannot tell whose run TCO_RUN_ID is: give --run <runId> too.');
  }
  if (runsTask !== taskId) {
    throw new UsageError(`TCO_RUN_ID is a run of the task in TCO_TASK_ID, which is not ${taskId}: give --run <runId>.`);
  }
  return checkRunId('TCO_RUN_ID', runId);
}

function checkRunId(source: string, runId: string): string {
  if (isReportRunId(runId)) return runId;
  throw new TcoError('invalid_argument', `Invalid ${source}: "${runId}". Expected "ai-run-" followed by lowercase letters, digits, "-" or "_", ` +
    'at most 128 characters in all.');
}

/** Record how an AI run's work ended, once per run, beside the plugin's run logs. */
export async function aiReportCommand(
  services: ServiceContainer,
  task: string | undefined,
  options: AiReportCommandOptions,
  now: Date = new Date(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  try {
    const content = checkReportContent({ outcome: options.outcome, summary: options.summary, artifacts: options.artifact ?? [] });
    if (task !== undefined) parseTaskSelector(task);
    if (options.run !== undefined) checkRunId('--run', options.run);

    const taskId = await taskIdOf(services, task, env, now);
    const runId = runIdOf(options.run, taskId, env);
    const found = await services.taskMutationService.findTaskByTaskId(taskId);
    if (!found) throw new TcoError('not_found', `Task not found: ${taskId}`);
    const name = taskNoteName(found.filePath);
    const title = displayTitle({ frontmatter: found.frontmatter, name });
    if (!isAiTask(found.frontmatter)) throw new TcoError('ai_task', `${title} is not an AI task.`);

    const { report, changed, reportPath, warning } = await services.aiReportService.report(
      { task: { taskId, filePath: found.filePath, name }, runId, ...content }, now,
    );

    if (options.json) {
      console.log(formatOutput({
        success: true,
        action: 'ai-report',
        taskId: report.taskId,
        runId: report.runId,
        outcome: report.outcome,
        summary: report.summary,
        artifacts: report.artifacts,
        changed,
        reportPath,
        reportedAt: report.reportedAt,
        ...(warning === undefined ? {} : { warning }),
      }, true));
      return;
    }
    const line = changed
      ? `Reported ${report.outcome} for ${title} (${runId}) in ${reportPath}.`
      : `${title} (${runId}) had already reported this in ${reportPath}; nothing was written.`;
    console.log(warning === undefined ? line : `${line}\nWarning: ${warning}`);
  } catch (err) {
    failCommand(err, { json: options.json, help: options.help });
  }
}
