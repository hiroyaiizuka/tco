import type { ServiceContainer } from '../cli.js';
import type { ProjectSummary } from '../services/ProjectService.js';
import { isProjectStatus, PROJECT_STATUSES, type ProjectCreateWarning } from '../services/ProjectCreateService.js';
import type { GoalWarning } from '../services/GoalService.js';
import type { ProjectRoom } from '../services/projectRoom.js';
import type { ProjectWarning } from '../services/ProjectService.js';
import { today } from '../utils/date.js';
import { formatOutput } from '../utils/output.js';
import { failCommand, TcoError } from '../utils/tcoError.js';
import { formatProjectWarnings } from './projectList.js';

export interface ProjectAddOptions {
  json: boolean;
  status?: string;
  /** A goal's vault path, note name or display name. */
  goal?: string;
}

export interface ProjectAddResult {
  success: true;
  action: 'project-add';
  /** As tco project list shows it, read from the vault after the note was made. */
  project: ProjectSummary;
  template: string | null;
  /**
   * Its AI room: made, or a folder of its name that no note linked to, completed. A new AGENTS.md is empty until
   * someone writes the project's instructions in it; one that was there is kept as it is (project.hasInstructions).
   */
  room: ProjectRoom;
  warnings: Array<ProjectCreateWarning | ProjectWarning | GoalWarning>;
}

/** `value` quoted for a POSIX shell. */
function shellQuoted(value: string): string {
  return `'${value.replace(/'/g, '\'\\\'\'')}'`;
}

/**
 * Make a project note as the plugin's project board does, optionally linked to
 * a goal, with its AI room. Writes the note, the room's files and the folders
 * they need, and nothing else.
 */
export async function projectAddCommand(
  services: ServiceContainer,
  name: string,
  options: ProjectAddOptions = { json: false },
): Promise<void> {
  try {
    const status = options.status ?? 'todo';
    if (!isProjectStatus(status)) {
      throw new TcoError('invalid_argument', `--status must be one of ${PROJECT_STATUSES.join(', ')} (got "${status}").`);
    }
    const plan = await services.projectCreateService.plan({ title: name, status, goal: options.goal ?? null }, today());
    await services.projectCreateService.write(plan);

    const detail = await services.projectService.showProject(plan.path).catch((err: unknown) => {
      throw new TcoError(
        'io_error',
        `${plan.path} was made, but reading it back failed (${err instanceof Error ? err.message : String(err)}). ` +
        'Do not run tco project add again for it; look at the note with tco project show.',
      );
    });
    const { path, name: shownName, status: shownStatus, goal, hasInstructions, taskCount, linkValue } = detail.project;
    const result: ProjectAddResult = {
      success: true,
      action: 'project-add',
      project: { path, name: shownName, status: shownStatus, goal, hasInstructions, taskCount, linkValue },
      template: plan.template,
      room: plan.room.room,
      warnings: [...plan.warnings, ...detail.warnings],
    };
    console.log(options.json ? formatOutput(result, true) : formatProjectAdded(result, plan.room.wasThere));
  } catch (err) {
    failCommand(err, { json: options.json });
  }
}

function formatProjectAdded({ project, template, room, warnings }: ProjectAddResult, roomWasThere: boolean): string {
  const field = (label: string, value: string): string => `  ${label.padEnd(9)}${value}`;
  return [
    `Created project "${project.name}"`,
    field('path', project.path),
    field('status', project.status),
    field('goal', project.goal ? `${project.goal.name} (${project.goal.path})` : '-'),
    field('link', project.linkValue),
    ...(template ? [field('template', template)] : []),
    field('AI room', room.path),
    '',
    project.hasInstructions
      ? `The AI room was there already: the instructions in ${room.agents} now go to every AI run of its tasks.`
      : `${roomWasThere ? 'The AI room was there already and is used with what is in it. ' : ''}` +
        `AI instructions for its tasks go in ${room.agents} (or the project's Edit dialog in Obsidian).`,
    ...(warnings.some(warning => warning.code === 'project-link-unresolvable')
      ? []
      : [`To link a task to it: tco edit <taskId> --project ${shellQuoted(project.linkValue)}`]),
  ].join('\n') + formatProjectWarnings(warnings);
}
