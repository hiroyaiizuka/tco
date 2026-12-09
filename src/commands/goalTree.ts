import type { ServiceContainer } from '../cli.js';
import type { GoalTreeItem, GoalTreeResult } from '../services/GoalService.js';
import { formatGoalWarnings } from './goalList.js';
import { GOAL_FEATURE_OFF_MESSAGE } from '../services/goalConfig.js';
import { formatOutput } from '../utils/output.js';
import { plural } from '../utils/table.js';

export interface GoalTreeOptions {
  json: boolean;
}

/**
 * Show goals as a parent-child tree ordered by the plugin's `compareGoals`.
 * Reads only; writes nothing to the vault or ~/.tcorc.
 */
export async function goalTreeCommand(
  services: ServiceContainer,
  options: GoalTreeOptions = { json: false },
): Promise<void> {
  try {
    const result = await services.goalService.buildGoalTree();
    if (options.json) {
      console.log(formatOutput({ success: true, ...result }, true));
    } else {
      console.log(formatGoalTree(result));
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

function countTreeNodes(nodes: readonly GoalTreeItem[]): number {
  let count = 0;
  for (const node of nodes) {
    count += 1 + countTreeNodes(node.children);
  }
  return count;
}

function formatGoalTree(result: GoalTreeResult): string {
  if (result.goalFeature === 'off') {
    return GOAL_FEATURE_OFF_MESSAGE;
  }
  const warningBlock = formatGoalWarnings(result.warnings);
  if (result.goals.length === 0) {
    const where = result.goalsFolder ? ` in ${result.goalsFolder}` : '';
    return `No goals found${where}.${warningBlock}`;
  }

  const total = countTreeNodes(result.goals);
  const lines = [`Goal tree in ${result.goalsFolder} (${plural(total, 'goal')}):`, ''];

  const renderNode = (node: GoalTreeItem, depth: number): void => {
    const indent = '  '.repeat(depth);
    const meta: string[] = [node.status];
    if (node.due) meta.push(`due ${node.due}`);
    meta.push(plural(node.projectCount, 'project'));
    meta.push(plural(node.taskCount, 'task'));
    lines.push(`${indent}${node.name} [${meta.join(', ')}]`);
    for (const child of node.children) {
      renderNode(child, depth + 1);
    }
  };

  for (const root of result.goals) {
    renderNode(root, 0);
  }

  return lines.join('\n') + warningBlock;
}
