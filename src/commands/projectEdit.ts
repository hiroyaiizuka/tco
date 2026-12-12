import type { ServiceContainer } from '../cli.js';
import { GoalLookupError } from '../services/goalLookup.js';
import type { GoalWarning } from '../services/GoalService.js';
import { isProjectStatus, PROJECT_STATUSES } from '../services/ProjectCreateService.js';
import type { ProjectEditField, ProjectEditRequest } from '../services/ProjectEditService.js';
import { ProjectLookupError } from '../services/projectLookup.js';
import type { ProjectRoom } from '../services/projectRoom.js';
import type { ProjectInstructions, ProjectSummary, ProjectWarning } from '../services/ProjectService.js';
import { chooseTaskGoal, chooseTaskGoalAgain } from '../services/taskGoal.js';
import { formatOutput } from '../utils/output.js';
import { checkQuery } from '../utils/security.js';
import { readTextInput, stdinReader } from '../utils/textInput.js';
import { formatProjectWarnings } from './projectList.js';

const INSTRUCTIONS_FILE = { option: '--instructions-file', noun: 'instructions' };

class UsageError extends Error {}

export interface ProjectEditOptions {
  json: boolean;
  status?: string;
  /** A goal's vault path, note name or display name; `false` is --no-goal. */
  goal?: string | false;
  /** '' or whitespace clears the instructions. */
  instructions?: string;
  instructionsFile?: string;
  /** Every option given on the command line, by commander name ('goal', 'no-goal', …), to catch both together. */
  given?: ReadonlySet<string>;
  /** Printed after a usage error (human output only). */
  help?: string;
}

export interface ProjectEditResult {
  success: true;
  action: 'project-edit';
  changed: boolean;
  changedFields: ProjectEditField[];
  project: ProjectSummary;
  instructions: ProjectInstructions | null;
  room: ProjectRoom | null;
  warnings: Array<ProjectWarning | GoalWarning>;
}

/**
 * Edit a project note's status, goal, and AI instructions.
 * Leaves other frontmatter keys and the note body untouched byte for byte.
 */
export async function projectEditCommand(
  services: ServiceContainer,
  query: string,
  options: ProjectEditOptions = { json: false },
  readStdin: () => Promise<string> = stdinReader(INSTRUCTIONS_FILE),
): Promise<void> {
  try {
    const request = await buildRequest(services, options, readStdin);
    const plan = await services.projectEditService.plan(query, request);
    await services.projectEditService.write(plan);

    const detail = await services.projectService.showProject(plan.projectPath).catch((err: unknown) => {
      throw new Error(`${plan.projectPath} was updated, but reading it back failed (${err instanceof Error ? err.message : String(err)}). ` +
        'Look at the note with tco project show.');
    });
    const { path, name, status, goal, hasInstructions, taskCount, linkValue } = detail.project;
    const result: ProjectEditResult = {
      success: true,
      action: 'project-edit',
      changed: plan.changed,
      changedFields: plan.changedFields,
      project: { path, name, status, goal, hasInstructions, taskCount, linkValue },
      instructions: detail.instructions,
      room: plan.room,
      warnings: detail.warnings,
    };
    console.log(options.json ? formatOutput(result, true) : formatProjectEdited(result));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const candidates = err instanceof ProjectLookupError || err instanceof GoalLookupError ? err.candidates : [];
    if (options.json) {
      console.log(formatOutput({ success: false, error: msg, ...(candidates.length > 0 ? { candidates } : {}) }, true));
    } else {
      console.error(`Error: ${msg}`);
      if (err instanceof UsageError && options.help) console.error(`\n${options.help}`);
    }
    process.exit(1);
  }
}

async function buildRequest(
  services: ServiceContainer,
  options: ProjectEditOptions,
  readStdin: () => Promise<string>,
): Promise<ProjectEditRequest> {
  const given = options.given ?? new Set<string>();
  if (given.has('goal') && given.has('no-goal')) {
    throw new UsageError('--goal and --no-goal cannot be used together.');
  }
  if (options.instructions !== undefined && options.instructionsFile !== undefined) {
    throw new UsageError('--instructions and --instructions-file cannot be used together.');
  }

  const request: ProjectEditRequest = {};
  if (options.status !== undefined) {
    if (!isProjectStatus(options.status)) {
      throw new Error(`--status must be one of ${PROJECT_STATUSES.join(', ')} (got "${options.status}").`);
    }
    request.status = options.status;
  }
  if (options.goal !== undefined) {
    request.goal = await chooseTaskGoal(services.goalService, options.goal === false ? null : checkQuery('--goal', options.goal));
  }

  if (options.instructionsFile !== undefined) {
    const text = await readTextInput(INSTRUCTIONS_FILE, options.instructionsFile, readStdin);
    if (text.includes('\0')) throw new Error('The instructions must not contain null bytes.');
    if (text.trim() === '') {
      const source = options.instructionsFile === '-' ? 'got no text on stdin' : `"${options.instructionsFile}" has no text`;
      throw new Error(`--instructions-file ${source}; use --instructions '' to clear the instructions.`);
    }
    request.instructions = text;
  } else if (options.instructions !== undefined) {
    if (options.instructions.includes('\0')) throw new Error('The instructions must not contain null bytes.');
    request.instructions = options.instructions;
  }

  if (request.goal && options.instructionsFile === '-') {
    request.goal = await chooseTaskGoalAgain(services.goalService, request.goal);
  }

  if (Object.keys(request).length === 0) {
    throw new UsageError('Nothing to edit. Give at least one of --status, --goal/--no-goal, --instructions/--instructions-file.');
  }
  return request;
}

function formatProjectEdited({ changed, changedFields, project, instructions, room, warnings }: ProjectEditResult): string {
  const warningBlock = formatProjectWarnings(warnings);
  if (!changed) return `No changes to project "${project.name}" (${project.path})${warningBlock}`;
  const field = (label: string, value: string): string => `  ${label.padEnd(13)}${value}`;
  return [
    `Edited project "${project.name}" (${project.path})`,
    field('changed', changedFields.join(', ')),
    field('status', project.status),
    field('goal', project.goal ? `${project.goal.name} (${project.goal.path})` : '-'),
    field('instructions', instructions ? `${instructions.path} (${instructions.body.length} chars)` : '(none)'),
    ...(room ? [field('AI room', room.path)] : []),
  ].join('\n') + warningBlock;
}
