import type { ServiceContainer } from '../cli.js';
import type { GoalNote, GoalWarning } from '../services/GoalService.js';
import { GoalLookupError } from '../services/goalLookup.js';
import { formatOutput } from '../utils/output.js';
import { formatGoalWarnings } from './goalList.js';

export interface GoalAddOptions {
  json: boolean;
  parent?: string;
  due?: string;
  purpose?: string;
  successLine?: string;
}

export interface GoalAddResult {
  success: true;
  action: 'goal-add';
  goal: GoalNote;
  purpose: string;
  successLine: string;
  warnings: GoalWarning[];
}

/**
 * Create a new goal note in `goalsFolder` as the TaskChute plugin's
 * GoalRepository.create does, optionally setting parent, due date, purpose,
 * and success line.
 */
export async function goalAddCommand(
  services: ServiceContainer,
  name: string,
  options: GoalAddOptions = { json: false },
): Promise<void> {
  try {
    const plan = await services.goalCreateService.plan({
      name,
      parent: options.parent,
      due: options.due,
      purpose: options.purpose,
      successLine: options.successLine,
    });
    await services.goalCreateService.write(plan);

    const detail = await services.goalService.showGoal(plan.path).catch((err: unknown) => {
      throw new Error(
        `${plan.path} was made, but reading it back failed (${err instanceof Error ? err.message : String(err)}). ` +
        'Do not run tco goal add again for it; look at the note with tco goal show.',
      );
    });
    const result: GoalAddResult = {
      success: true,
      action: 'goal-add',
      goal: detail.goal,
      purpose: detail.purpose,
      successLine: detail.successLine,
      warnings: detail.warnings,
    };
    console.log(options.json ? formatOutput(result, true) : formatGoalAdded(result));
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

function formatGoalAdded({ goal, purpose, successLine, warnings }: GoalAddResult): string {
  const field = (label: string, value: string): string => `  ${label.padEnd(13)}${value}`;
  return [
    `Created goal "${goal.name}"`,
    field('path', goal.path),
    field('parent', goal.parent ? `${goal.parent.name} (${goal.parent.path})` : '-'),
    field('status', goal.status),
    field('due', goal.due ?? '-'),
    ...(purpose ? [field('purpose', purpose)] : []),
    ...(successLine ? [field('successLine', successLine)] : []),
  ].join('\n') + formatGoalWarnings(warnings);
}
