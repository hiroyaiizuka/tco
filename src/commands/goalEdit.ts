import type { ServiceContainer } from '../cli.js';
import type { GoalNote, GoalWarning } from '../services/GoalService.js';
import type { GoalEditField, GoalEditRequest } from '../services/GoalEditService.js';
import { GOAL_STATUSES, isGoalStatus, validateGoalDue } from '../services/goalConfig.js';
import { GoalLookupError } from '../services/goalLookup.js';
import { validateGoalSectionInput } from '../services/goalSections.js';
import { parseStrictInteger } from '../utils/number.js';
import { formatOutput } from '../utils/output.js';
import { checkQuery } from '../utils/security.js';
import { formatGoalWarnings } from './goalList.js';

class UsageError extends Error {}

export interface GoalEditOptions {
  json: boolean;
  /** Parent goal query, or `false` for --no-parent. */
  parent?: string | false;
  status?: string;
  /** Due date (YYYY-MM-DD), or `false` for --no-due. */
  due?: string | false;
  purpose?: string;
  successLine?: string;
  order?: string;
  /** Every option given on the command line, by commander name ('parent', 'no-parent', …). */
  given?: ReadonlySet<string>;
  /** Printed after a usage error (human output only). */
  help?: string;
}

export interface GoalEditResult {
  success: true;
  action: 'goal-edit';
  changed: boolean;
  changedFields: GoalEditField[];
  rewrittenSiblings: string[];
  goal: GoalNote;
  purpose: string;
  successLine: string;
  warnings: GoalWarning[];
}

/**
 * Edit an existing goal note's parent, status, due date, purpose / success-line
 * sections, and sibling order.
 */
export async function goalEditCommand(
  services: ServiceContainer,
  query: string,
  options: GoalEditOptions = { json: false },
): Promise<void> {
  try {
    const request = buildRequest(options);
    const plan = await services.goalEditService.plan(query, request);
    await services.goalEditService.write(plan);

    const detail = await services.goalService.showGoal(plan.goalPath).catch((err: unknown) => {
      throw new Error(
        `${plan.goalPath} was updated, but reading it back failed (${err instanceof Error ? err.message : String(err)}). ` +
        'Look at the note with tco goal show.',
      );
    });
    const result: GoalEditResult = {
      success: true,
      action: 'goal-edit',
      changed: plan.changed,
      changedFields: plan.changedFields,
      rewrittenSiblings: plan.rewrittenSiblings,
      goal: detail.goal,
      purpose: detail.purpose,
      successLine: detail.successLine,
      warnings: detail.warnings,
    };
    console.log(options.json ? formatOutput(result, true) : formatGoalEdited(result));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const candidates = err instanceof GoalLookupError ? err.candidates : [];
    if (options.json) {
      console.log(formatOutput({ success: false, error: msg, ...(candidates.length > 0 ? { candidates } : {}) }, true));
    } else {
      console.error(`Error: ${msg}`);
      if (err instanceof UsageError && options.help) console.error(`\n${options.help}`);
    }
    process.exit(1);
  }
}

function buildRequest(options: GoalEditOptions): GoalEditRequest {
  const given = options.given ?? new Set<string>();
  if (given.has('parent') && given.has('no-parent')) {
    throw new UsageError('--parent and --no-parent cannot be used together.');
  }
  if (given.has('due') && given.has('no-due')) {
    throw new UsageError('--due and --no-due cannot be used together.');
  }

  const request: GoalEditRequest = {};
  if (options.parent === false) {
    request.parent = null;
  } else if (options.parent !== undefined) {
    request.parent = checkQuery('--parent', options.parent);
  }

  if (options.status !== undefined) {
    if (!isGoalStatus(options.status)) {
      throw new Error(`--status must be one of ${GOAL_STATUSES.join(', ')} (got "${options.status}").`);
    }
    request.status = options.status;
  }

  if (options.due === false) {
    request.due = null;
  } else if (options.due !== undefined) {
    request.due = validateGoalDue(options.due);
  }

  if (options.purpose !== undefined) {
    request.purpose = validateGoalSectionInput('--purpose', options.purpose);
  }

  if (options.successLine !== undefined) {
    request.successLine = validateGoalSectionInput('--success-line', options.successLine);
  }

  if (options.order !== undefined) {
    const order = parseStrictInteger(options.order);
    if (!Number.isSafeInteger(order) || order < 1) {
      throw new Error(`--order must be an integer >= 1 (got "${options.order}").`);
    }
    request.order = order;
  }

  if (Object.keys(request).length === 0) {
    throw new UsageError(
      'Nothing to edit. Give at least one of --parent/--no-parent, --status, --due/--no-due, --purpose, --success-line, --order.',
    );
  }
  return request;
}

function formatGoalEdited({ changed, changedFields, rewrittenSiblings, goal, warnings }: GoalEditResult): string {
  const warningBlock = formatGoalWarnings(warnings);
  if (!changed) return `No changes to goal "${goal.name}" (${goal.path})${warningBlock}`;
  const field = (label: string, value: string): string => `  ${label.padEnd(13)}${value}`;
  return [
    `Edited goal "${goal.name}" (${goal.path})`,
    field('changed', changedFields.join(', ')),
    field('parent', goal.parent ? `${goal.parent.name} (${goal.parent.path})` : '-'),
    field('status', goal.status),
    field('due', goal.due ?? '-'),
    field('order', goal.order !== null ? String(goal.order) : '-'),
    ...(rewrittenSiblings.length > 0 ? [field('siblings', rewrittenSiblings.join(', '))] : []),
  ].join('\n') + warningBlock;
}
