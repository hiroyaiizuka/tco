import type { ServiceContainer } from '../cli.js';
import { GoalLookupError } from '../services/GoalService.js';
import type { GoalShowResult, GoalShowTask } from '../services/goalShow.js';
import { formatGoalWarnings } from './goalList.js';
import { formatOutput } from '../utils/output.js';
import { taskNoteName } from '../utils/taskTitle.js';

export interface GoalShowOptions {
  json: boolean;
}

/**
 * One goal: its note, purpose and success line, ancestors, child goals, linked
 * projects, and the tasks whose effective goal it is. Reads only; writes nothing
 * to the vault or ~/.tcorc.
 */
export async function goalShowCommand(
  services: ServiceContainer,
  query: string,
  options: GoalShowOptions = { json: false },
): Promise<void> {
  try {
    const result = await services.goalService.showGoal(query);
    if (options.json) {
      console.log(formatOutput({ success: true, ...result }, true));
    } else {
      console.log(formatGoalShow(result));
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const candidates = err instanceof GoalLookupError ? err.candidates : [];
    if (options.json) {
      console.log(formatOutput({ success: false, error: msg, ...(candidates.length > 0 ? { candidates } : {}) }, true));
    } else {
      console.error(`Error: ${msg}`);
    }
    process.exit(1);
  }
}

function indentBlock(text: string): string[] {
  return text ? text.split('\n').map(line => `  ${line}`) : ['  (none)'];
}

function taskLine(task: GoalShowTask, result: GoalShowResult): string {
  const projectPath = task.projectPath ?? '';
  const via = task.source === 'task'
    ? 'own goal'
    : `via ${result.projects.find(project => project.path === projectPath)?.name ?? taskNoteName(projectPath)}`;
  return `  ${task.name} [${via}]${task.taskId ? ` ${task.taskId}` : ''}`;
}

function formatGoalShow(result: GoalShowResult): string {
  const { goal } = result;
  const meta: string[] = [goal.status];
  if (goal.due) meta.push(`due ${goal.due}`);
  if (goal.order !== null) meta.push(`order ${goal.order}`);

  const lines = [
    `${goal.name} [${meta.join(', ')}]`,
    `Path: ${goal.path}`,
    `Ancestors: ${result.ancestors.length > 0 ? result.ancestors.map(a => a.name).join(' > ') : '(top-level)'}`,
    '',
    'Purpose:',
    ...indentBlock(result.purpose),
    'Success line:',
    ...indentBlock(result.successLine),
    '',
    `Child goals (${result.children.length}):`,
    ...result.children.map(child => `  ${child.name} [${child.status}]`),
    `Projects (${result.projects.length}):`,
    ...result.projects.map(project => `  ${project.name} [${project.status}] ${project.path}`),
    `Tasks (${result.tasks.length}):`,
    ...result.tasks.map(task => taskLine(task, result)),
  ];

  return lines.join('\n') + formatGoalWarnings(result.warnings);
}
