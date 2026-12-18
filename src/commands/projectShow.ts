import type { ServiceContainer } from '../cli.js';
import type { ProjectDetail } from '../services/ProjectService.js';
import { formatOutput } from '../utils/output.js';
import { failCommand } from '../utils/tcoError.js';
import { formatProjectWarnings } from './projectList.js';

const PREVIEW_LINES = 20;

/**
 * Show one project: its note, its goal and the goals above it, its linked
 * tasks, its AI instructions, and its memory. Reads only; writes nothing to the vault or ~/.tcorc.
 */
export async function projectShowCommand(
  services: ServiceContainer,
  query: string,
  options: { json: boolean } = { json: false },
): Promise<void> {
  try {
    const detail = await services.projectService.showProject(query, { withMemory: true });
    if (options.json) {
      console.log(formatOutput({ success: true, ...detail }, true));
    } else {
      console.log(formatProjectDetail(detail));
    }
  } catch (err) {
    failCommand(err, { json: options.json });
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
  const { project, goal, ancestors, tasks, instructions, memory } = detail;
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
    memory ? `Memory (${memory.path}):` : 'Memory: none',
    ...(memory ? preview(memory.body) : []),
    '',
    'Body:',
    ...preview(detail.body),
  ];
  return lines.join('\n') + formatProjectWarnings(detail.warnings);
}
