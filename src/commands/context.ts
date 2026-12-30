import type { ServiceContainer } from '../cli.js';
import type { TaskContext } from '../services/TaskContextService.js';
import { resolveTaskSelector } from '../services/taskSelector.js';
import { formatOutput } from '../utils/output.js';
import { failCommand, TcoError } from '../utils/tcoError.js';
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
    throw new TcoError('invalid_argument', `Unknown --format "${options.format}". The only format is "${PROMPT_FORMAT}".`);
  }
  if (options.json) throw new TcoError('invalid_argument', `--json and --format ${PROMPT_FORMAT} cannot be used together.`);
}

/**
 * What one task is for: its goal path, project, AI instructions, project memory and recipe.
 * `--format prompt` prints the goal path, project instructions and project memory the
 * plugin puts ahead of an AI task's own request when it runs it, and nothing else: not
 * the progress request the plugin adds when the run has no recipe. Reads only;
 * writes nothing to the vault or ~/.tcorc.
 */
export async function contextCommand(
  services: ServiceContainer,
  taskId: string,
  options: ContextOptions,
  now: Date = new Date(),
): Promise<void> {
  try {
    checkOptions(options);
    const { taskId: resolvedTaskId } = await resolveTaskSelector(services, taskId, { scope: 'task', now });
    const { context, prompt } = await services.taskContextService.contextOf(resolvedTaskId);
    if (options.format === PROMPT_FORMAT) {
      console.log(prompt);
      const warned = context.warnings.length > 0
        ? ` ${context.warnings.length} warning(s): run it without --format ${PROMPT_FORMAT} to see them.`
        : '';
      if (prompt === '') {
        // With a warning, a part may be there and unread, so the line does not call it absent.
        console.error(warned
          ? `tco: ${resolvedTaskId}: the prompt is empty, but parts of it may be missing.${warned}`
          : `tco: ${resolvedTaskId} has no goal path, no AI instructions and no project memory; the plugin adds nothing ahead of its request.`);
      } else if (warned) {
        console.error(`tco:${warned}`);
      }
    } else if (options.json) {
      const { task, project, goal, goalPath, instructions, memory, recipe, warnings } = context;
      console.log(formatOutput({ success: true, task, project, goal, goalPath, instructions, memory, recipe, warnings }, true));
    } else {
      console.log(formatContext(context));
    }
  } catch (err) {
    failCommand(err, { json: options.json });
  }
}

function formatContext(context: TaskContext): string {
  const { task, project, goal, goalPath, instructions, memory, recipe } = context;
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
    field('memory', memory?.path ?? 'none'),
    field('recipe', recipe?.path ?? '-'),
    '',
    `Add --format ${PROMPT_FORMAT} for the goal path${memory?.body ? ', instructions and memory' : ' and instructions'} as the plugin words them for an AI run.`,
  ].join('\n') + formatProjectWarnings(context.warnings);
}
