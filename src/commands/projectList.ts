import type { ServiceContainer } from '../cli.js';
import type { ProjectListResult } from '../services/ProjectService.js';
import { formatOutput } from '../utils/output.js';
import { padRow, plural } from '../utils/table.js';

export interface ProjectListOptions {
  json: boolean;
  status?: string;
}

/**
 * List the project notes with their status, goal, AI instructions, linked task
 * count, and the `project` value a task links them with. Reads only; writes
 * nothing to the vault or ~/.tcorc.
 */
export async function projectListCommand(
  services: ServiceContainer,
  options: ProjectListOptions = { json: false },
): Promise<void> {
  try {
    const result = await services.projectService.listProjects({ status: options.status });
    if (options.json) {
      console.log(formatOutput({ success: true, ...result }, true));
    } else {
      console.log(formatProjectList(result, options.status));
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

export function formatProjectWarnings(warnings: ReadonlyArray<{ code: string; path: string; message: string }>): string {
  if (warnings.length === 0) return '';
  return ['', 'Warnings:', ...warnings.map(w => `  - [${w.code}] ${w.path}: ${w.message}`)].join('\n');
}

function formatProjectList(result: ProjectListResult, status: string | undefined): string {
  const warningBlock = formatProjectWarnings(result.warnings);
  const where = status === undefined ? result.projectsFolder : `${result.projectsFolder} with status "${status}"`;
  if (result.projects.length === 0) return `No projects found in ${where}.${warningBlock}`;

  const cells = result.projects.map(project => [
    project.status,
    String(project.taskCount),
    project.hasInstructions ? 'yes' : '-',
    project.goal?.name ?? '-',
    `${project.name}  ${project.linkValue}`,
  ]);
  const header = ['Status', 'Tasks', 'AI', 'Goal', 'Name  Link'];
  const widths = header.slice(0, -1).map((title, i) => Math.max(title.length, ...cells.map(cell => cell[i].length)));

  return [
    `Projects in ${where} (${plural(result.projects.length, 'project')}):`,
    '',
    padRow(header, widths),
    padRow(header.map(title => '-'.repeat(title.length)), widths),
    ...cells.map(cell => padRow(cell, widths)),
  ].join('\n') + warningBlock;
}
