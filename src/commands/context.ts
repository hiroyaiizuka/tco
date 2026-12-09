import type { ServiceContainer } from '../cli.js';
import type { TaskContext } from '../services/TaskContextService.js';
import { formatOutput } from '../utils/output.js';
import { formatProjectWarnings } from './projectList.js';

export interface ContextOptions {
  json: boolean;
  format?: string;
}

const PROMPT_FORMAT = 'prompt';

/** Refuses an option set before anything is read. */
function checkOptions(options: ContextOptions): void {
  if (options.format === undefined) return;
  if (options.format !== PROMPT_FORMAT) {
    throw new Error(`Unknown --format "${options.format}". The only format is "${PROMPT_FORMAT}".`);
  }
  if (options.json) throw new Error(`--json and --format ${PROMPT_FORMAT} cannot be used together.`);
}

/**
 * What one task is for: its goal path, project, AI instructions and recipe.
 * `--format prompt` prints the goal path and project instructions the plugin
 * puts ahead of an AI task's own request when it runs it, and nothing else: not
 * the progress request the plugin adds when the run has no recipe. Reads only;
 * writes nothing to the vault or ~/.tcorc.
 */
export async function contextCommand(services: ServiceContainer, taskId: string, options: ContextOptions): Promise<void> {
  try {
    checkOptions(options);
    const { context, prompt } = await services.taskContextService.contextOf(taskId);
    if (options.format === PROMPT_FORMAT) {
      console.log(prompt);
      if (prompt === '') {
        const why = context.warnings.length > 0 ? ` See the ${context.warnings.length} warning(s): tco context ${taskId}` : '';
        console.error(`tco: ${taskId} has no goal path and no AI instructions; the plugin adds nothing ahead of its request.${why}`);
      }
    } else if (options.json) {
      const { task, project, goal, goalPath, instructions, recipe, warnings } = context;
      console.log(formatOutput({ success: true, task, project, goal, goalPath, instructions, recipe, warnings }, true));
    } else {
      console.log(formatContext(context));
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (options.json) {
      console.log(formatOutput({ success: false, error: msg }, true));
    } else {
      console.error(`Error: ${msg}`);
    }
    process.exit(1);
  }
}

function formatContext(context: TaskContext): string {
  const { task, project, goal, goalPath, instructions, recipe } = context;
  const field = (label: string, value: string): string => `  ${label.padEnd(14)}${value}`;
  const names = goalPath.map(entry => entry.name).join(' > ');
  return [
    task.name,
    field('taskId', task.taskId),
    field('path', task.path),
    field('target', task.targetDate ?? '-'),
    field('AI task', task.isAiTask ? 'yes' : 'no'),
    field('project', project ? `${project.name} (${project.path})` : '-'),
    field('goal path', goal ? `${names}${goal.source === 'project' ? ' (from the project)' : ''}` : '-'),
    field('instructions', instructions?.path ?? 'none'),
    field('recipe', recipe?.path ?? '-'),
    '',
    `The goal path and instructions as the plugin words them for an AI run: tco context ${task.taskId} --format ${PROMPT_FORMAT}`,
  ].join('\n') + formatProjectWarnings(context.warnings);
}
