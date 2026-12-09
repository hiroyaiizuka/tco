import type { ServiceContainer } from '../cli.js';
import type { ProjectDetail } from '../services/ProjectService.js';
import { ProjectLookupError } from '../services/projectLookup.js';
import { formatOutput } from '../utils/output.js';
import { formatProjectWarnings } from './projectList.js';

const PREVIEW_LINES = 20;

/**
 * Show one project: its note, its goal and the goals above it, its linked
 * tasks, and its AI instructions. Reads only; writes nothing to the vault or ~/.tcorc.
 */
export async function projectShowCommand(
  services: ServiceContainer,
  query: string,
  options: { json: boolean } = { json: false },
): Promise<void> {
  try {
    const detail = await services.projectService.showProject(query);
    if (options.json) {
      console.log(formatOutput({ success: true, ...detail }, true));
    } else {
      console.log(formatProjectDetail(detail));
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const candidates = err instanceof ProjectLookupError ? err.candidates : [];
    if (options.json) {
      console.log(formatOutput({ success: false, error: msg, ...(candidates.length > 0 ? { candidates } : {}) }, true));
    } else {
      console.error(`Error: ${msg}`);
    }
    process.exit(1);
  }
}

function preview(text: string): string[] {
  const lines = text.replace(/^\n+/, '').replace(/\n+$/, '').split('\n');
  if (lines.length === 1 && lines[0] === '') return ['  (empty)'];
  const shown = lines.slice(0, PREVIEW_LINES).map(line => `  ${line}`);
  if (lines.length > PREVIEW_LINES) shown.push(`  … (+${lines.length - PREVIEW_LINES} lines)`);
  return shown;
}

function formatProjectDetail(detail: ProjectDetail): string {
  const { project, goal, ancestors, tasks, instructions } = detail;
  const field = (label: string, value: string): string => `  ${label.padEnd(8)}${value}`;
  const goalPath = goal ? [...ancestors, goal].map(g => g.name).join(' > ') : '-';
  const lines = [
    project.name,
    field('path', project.path),
    field('status', project.status),
    field('goal', goal ? `${goalPath} (${goal.path})` : '-'),
    field('link', project.linkValue),
    '',
    `Tasks (${tasks.length}):`,
    ...(tasks.length === 0 ? ['  (none)'] : tasks.map(task => `  - ${task.name}  ${task.taskId ?? task.path}`)),
    '',
    instructions ? `AI instructions (${instructions.path}):` : 'AI instructions: none',
    ...(instructions ? preview(instructions.body) : []),
    '',
    'Body:',
    ...preview(detail.body),
  ];
  return lines.join('\n') + formatProjectWarnings(detail.warnings);
}
