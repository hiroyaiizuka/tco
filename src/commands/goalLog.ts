import type { ServiceContainer } from '../cli.js';
import type { GoalRef, GoalWarning } from '../services/GoalService.js';
import type { GoalLogTaskLink } from '../services/GoalLogService.js';
import { GOAL_FEATURE_OFF_MESSAGE, GOALS_FOLDER_UNSET_MESSAGE } from '../services/goalConfig.js';
import { GoalLookupError } from '../services/goalLookup.js';
import { normalizeGoalLogText } from '../services/goalSections.js';
import { parseTaskSelector, resolveTaskSelector } from '../services/taskSelector.js';
import { formatOutput } from '../utils/output.js';
import { checkQuery } from '../utils/security.js';
import { failCommand, TcoError } from '../utils/tcoError.js';
import { formatGoalWarnings } from './goalList.js';

export interface GoalLogOptions {
  json: boolean;
  task?: string;
}

export interface GoalLogResult {
  success: true;
  action: 'goal-log';
  goal: GoalRef;
  date: string;
  text: string;
  line: string;
  task: GoalLogTaskLink | null;
  addedNotesHeading: boolean;
  warnings: GoalWarning[];
}

/**
 * Append a dated 1-line progress entry to the end of a goal note, optionally
 * linking a task via `（[[wikilink]]）`.
 */
export async function goalLogCommand(
  services: ServiceContainer,
  query: string,
  text: string,
  options: GoalLogOptions = { json: false },
  now: Date = new Date(),
): Promise<void> {
  try {
    checkQuery('goal', query);
    const normalizedText = normalizeGoalLogText(text);
    if (options.task !== undefined) {
      parseTaskSelector(options.task);
    }

    if (!services.goalService.isEnabled()) {
      throw new GoalLookupError(GOAL_FEATURE_OFF_MESSAGE);
    }
    if (!services.goalService.getGoalsFolder()) {
      throw new TcoError('goal_feature_off', GOALS_FOLDER_UNSET_MESSAGE);
    }

    const taskId = options.task !== undefined
      ? (await resolveTaskSelector(services, options.task, { scope: 'task', now })).taskId
      : undefined;

    const plan = await services.goalLogService.plan({
      query,
      text: normalizedText,
      taskId,
      now,
    });
    await services.goalLogService.write(plan);

    const result: GoalLogResult = {
      success: true,
      action: 'goal-log',
      goal: plan.goal,
      date: plan.date,
      text: plan.text,
      line: plan.line,
      task: plan.task,
      addedNotesHeading: plan.addedNotesHeading,
      warnings: plan.warnings,
    };
    console.log(options.json ? formatOutput(result, true) : formatGoalLogged(result));
  } catch (err) {
    failCommand(err, { json: options.json });
  }
}

function formatGoalLogged(result: GoalLogResult): string {
  return `Logged to ${result.goal.name} (${result.goal.path}):\n  ${result.line}${formatGoalWarnings(result.warnings)}`;
}
