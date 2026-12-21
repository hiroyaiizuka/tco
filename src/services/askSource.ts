import type { ServiceContainer } from '../cli.js';
import { isValidTaskId } from '../utils/security.js';
import { readFrontMatter } from '../utils/obsidianFrontmatter.js';
import { TcoError, UsageError } from '../utils/tcoError.js';
import { ownersAmong, readLoggedRuns } from './aiRunHistory.js';
import { aiReportPath, isReportRunId, readAiReport } from './aiRunReport.js';
import { isProjectInstructionsFrontmatter, resolveTaskProjectPath } from './goalConfig.js';
import type { FoundTask } from './TaskMutationService.js';
import type { VaultService } from './VaultService.js';

export type AskSource = { runId: string } & (
  | { taskId: string; bot?: never } |
  { bot: string; taskId?: never }
);

function mismatch(runId: string): TcoError {
  return new TcoError('conflict', `${runId} belongs to a different source. Check the task or bot and its run.`, {
    details: { reason: 'run_task_mismatch' },
  });
}

const nonblank = (value?: string): string | undefined => value?.trim() ? value : undefined;

export function askSource(args: { task?: string; bot?: string; run?: string }, env: NodeJS.ProcessEnv): AskSource {
  const envTask = nonblank(env.TCO_TASK_ID);
  const envBot = nonblank(env.TCO_BOT_ID);
  const envRun = nonblank(env.TCO_RUN_ID);
  const explicit = args.task !== undefined || args.bot !== undefined;
  const taskId = explicit ? args.task : envTask;
  const bot = explicit ? args.bot : envBot;
  const runId = args.run ?? envRun;
  if ((taskId === undefined) === (bot === undefined)) {
    throw new UsageError('Give exactly one of --task or --bot, or set TCO_TASK_ID or TCO_BOT_ID.');
  }
  if (!runId || !isReportRunId(runId)) throw new UsageError('Give --run ai-run-<id> or set TCO_RUN_ID.');
  if (args.run === undefined && !envTask && !envBot) throw new UsageError('TCO_RUN_ID needs TCO_TASK_ID or TCO_BOT_ID. Give --run explicitly.');
  if (runId === envRun && (envTask || envBot) && (envTask !== taskId || envBot !== bot)) throw mismatch(runId);
  if (taskId !== undefined) {
    if (!isValidTaskId(taskId)) throw new UsageError('Expected a tc-task-<id> task ID.');
    return { taskId, runId };
  }
  if (!bot || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(bot)) throw new UsageError('Invalid bot ID.');
  return { bot, runId };
}

export type AskServices = Pick<ServiceContainer, 'vault' | 'pathService' | 'frontmatterService' | 'taskMutationService' | 'runLedgerService' | 'aiRunLogService'>;

/** A run can ask before it has a log. A newer run does not invalidate an earlier question. */
export async function checkAskRun(services: AskServices, { taskId, runId }: AskSource): Promise<void> {
  const { vault, pathService, runLedgerService, aiRunLogService } = services;
  const logs = pathService.getAiLogsPath();
  const ledger = await runLedgerService.read();
  if (ledger.kind === 'read' && ledger.runs.some(run => run.runId === runId && run.taskId !== null && run.taskId !== taskId)) {
    throw mismatch(runId);
  }
  const report = await readAiReport(vault, aiReportPath(logs, runId));
  if (report && (report.taskId !== taskId || report.runId !== runId)) throw mismatch(runId);

  const { runs } = await readLoggedRuns(services, logs);
  const matching = runs.filter(run => run.runId === runId);
  if (matching.some(({ claim }) => claim.by === 'taskId' && claim.taskId !== taskId)) throw mismatch(runId);
  const named = matching.filter(({ claim }) => claim.by === 'name');
  const ids = await aiRunLogService.taskIdsOf(named.map(({ claim, logPath }) => ({ claim, run: { logPath } })));
  if (ids.some(id => id !== null && id !== taskId)) throw mismatch(runId);
  if (taskId === undefined) {
    if (matching.some(({ claim }) => claim.by === 'path')) throw mismatch(runId);
    return;
  }
  // A path may still identify another task even if the log was renamed or the note was archived.
  const owner = ownersAmong(services, { taskId });
  for (const log of matching) {
    if (await owner(log) === 'other') throw mismatch(runId);
  }
}

/** Only a new question needs a current, unique task note. */
export async function creationTask({ taskMutationService }: AskServices, { taskId }: AskSource): Promise<FoundTask | null> {
  if (taskId === undefined) return null;
  const tasks = await taskMutationService.findTasksByTaskId(taskId);
  if (!tasks.length) throw new TcoError('not_found', `Task not found: ${taskId}`);
  if (tasks.length > 1) throw new TcoError('ambiguous', `Several notes have taskId ${taskId}.`);
  return tasks[0];
}

export async function questionProject(vault: VaultService, task: FoundTask | null): Promise<string | null> {
  if (!task) return null;
  try {
    const frontmatter = readFrontMatter(task.read.content.replace(/^\uFEFF/, ''));
    if (!frontmatter.project_path && !frontmatter.project) return null;
    const { files, unreadableDirs } = await vault.listMarkdownFilesPartial('');
    if (unreadableDirs.length && !frontmatter.project_path) return null;
    const path = resolveTaskProjectPath(task.filePath, frontmatter, files.sort());
    if (!path) return null;
    const text = await vault.readFrontmatterText(path);
    const project = readFrontMatter(text.replace(/^\uFEFF/, ''));
    return isProjectInstructionsFrontmatter(project) ? null : path;
  } catch {
    // An unreadable link or project is not a confirmed affiliation.
    return null;
  }
}
