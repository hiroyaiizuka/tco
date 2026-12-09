import type { ServiceContainer } from '../cli.js';
import type { GoalListResult, GoalWarning } from '../services/GoalService.js';
import { GOAL_FEATURE_OFF_MESSAGE } from '../services/goalConfig.js';
import { formatOutput } from '../utils/output.js';
import { padRow, plural } from '../utils/table.js';

export interface GoalListOptions {
  json: boolean;
}

/**
 * List all goals in `goalsFolder` with status, due, order, parent, linked project count,
 * and effective task count. Reads only; writes nothing to the vault or ~/.tcorc.
 */
export async function goalListCommand(
  services: ServiceContainer,
  options: GoalListOptions = { json: false },
): Promise<void> {
  try {
    const result = await services.goalService.listGoals();
    if (options.json) {
      console.log(formatOutput({ success: true, ...result }, true));
    } else {
      console.log(formatGoalList(result));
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

export function formatGoalWarnings(warnings: readonly GoalWarning[]): string {
  if (warnings.length === 0) return '';
  return [
    '',
    'Warnings:',
    ...warnings.map(w => `  - [${w.code}] ${w.path}: ${w.message}`),
  ].join('\n');
}

function formatGoalList(result: GoalListResult): string {
  if (result.goalFeature === 'off') {
    return GOAL_FEATURE_OFF_MESSAGE;
  }
  const warningBlock = formatGoalWarnings(result.warnings);
  if (result.goals.length === 0) {
    const where = result.goalsFolder ? ` in ${result.goalsFolder}` : '';
    return `No goals found${where}.${warningBlock}`;
  }

  const cells = result.goals.map(goal => [
    goal.status,
    goal.due ?? '-',
    goal.order === null ? '-' : String(goal.order),
    String(goal.projectCount),
    String(goal.taskCount),
    goal.parent ? `${goal.name} (parent: ${goal.parent.name})` : goal.name,
  ]);

  const header = ['Status', 'Due', 'Order', 'Projects', 'Tasks', 'Name'];
  const widths = header.slice(0, -1).map((title, i) => Math.max(title.length, ...cells.map(cell => cell[i].length)));

  const lines = [
    `Goals in ${result.goalsFolder} (${plural(result.goals.length, 'goal')}):`,
    '',
    padRow(header, widths),
    padRow(header.map(title => '-'.repeat(title.length)), widths),
    ...cells.map(cell => padRow(cell, widths)),
  ];

  return lines.join('\n') + warningBlock;
}
