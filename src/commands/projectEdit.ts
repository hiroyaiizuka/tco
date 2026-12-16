import type { ServiceContainer } from '../cli.js';
import type { GoalWarning } from '../services/GoalService.js';
import { isProjectStatus, PROJECT_STATUSES } from '../services/ProjectCreateService.js';
import type { ProjectEditField, ProjectEditRequest } from '../services/ProjectEditService.js';
import type { ProjectRoom } from '../services/projectRoom.js';
import type { ProjectInstructions, ProjectSummary, ProjectWarning } from '../services/ProjectService.js';
import { NoteReads } from '../services/noteEdits.js';
import { chooseTaskGoal, chooseTaskGoalAgain } from '../services/taskGoal.js';
import { formatOutput } from '../utils/output.js';
import { checkQuery } from '../utils/security.js';
import { failCommand, TcoError, UsageError } from '../utils/tcoError.js';
import { readTextInput, stdinReader } from '../utils/textInput.js';
import { formatProjectWarnings } from './projectList.js';

const INSTRUCTIONS_FILE = { option: '--instructions-file', noun: 'instructions' };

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
    const { request, notes } = await buildRequest(services, options, readStdin);
    const plan = await services.projectEditService.plan(query, request, notes);
    await services.projectEditService.write(plan);

    const detail = await services.projectService.showProject(plan.projectPath).catch((err: unknown) => {
      throw new TcoError(
        'io_error',
        `${plan.projectPath} was updated, but reading it back failed (${err instanceof Error ? err.message : String(err)}). ` +
        'Look at the note with tco project show.',
      );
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
    failCommand(err, { json: options.json, help: options.help });
  }
}

/** The edits asked for, and the notes read to choose them, which the edit goes by too. */
async function buildRequest(
  services: ServiceContainer,
  options: ProjectEditOptions,
  readStdin: () => Promise<string>,
): Promise<{ request: ProjectEditRequest; notes: NoteReads }> {
  const given = options.given ?? new Set<string>();
  if (given.has('goal') && given.has('no-goal')) {
    throw new UsageError('--goal and --no-goal cannot be used together.');
  }
  if (options.instructions !== undefined && options.instructionsFile !== undefined) {
    throw new UsageError('--instructions and --instructions-file cannot be used together.');
  }

  let notes = new NoteReads(services.vault);
  const request: ProjectEditRequest = {};
  if (options.status !== undefined) {
    if (!isProjectStatus(options.status)) {
      throw new TcoError('invalid_argument', `--status must be one of ${PROJECT_STATUSES.join(', ')} (got "${options.status}").`);
    }
    request.status = options.status;
  }
  if (options.goal !== undefined) {
    request.goal = await chooseTaskGoal(services.goalService, options.goal === false ? null : checkQuery('--goal', options.goal), notes.readText);
  }

  if (options.instructionsFile !== undefined) {
    const text = await readTextInput(INSTRUCTIONS_FILE, options.instructionsFile, readStdin);
    if (text.includes('\0')) throw new TcoError('invalid_argument', 'The instructions must not contain null bytes.');
    if (text.trim() === '') {
      const source = options.instructionsFile === '-' ? 'got no text on stdin' : `"${options.instructionsFile}" has no text`;
      throw new TcoError('invalid_argument', `--instructions-file ${source}; use --instructions '' to clear the instructions.`);
    }
    request.instructions = text;
  } else if (options.instructions !== undefined) {
    if (options.instructions.includes('\0')) throw new TcoError('invalid_argument', 'The instructions must not contain null bytes.');
    request.instructions = options.instructions;
  }

  if (options.instructionsFile === '-') {
    notes = new NoteReads(services.vault);
    if (request.goal) request.goal = await chooseTaskGoalAgain(services.goalService, request.goal, undefined, notes.readText);
  }

  if (Object.keys(request).length === 0) {
    throw new UsageError('Nothing to edit. Give at least one of --status, --goal/--no-goal, --instructions/--instructions-file.');
  }
  return { request, notes };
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
