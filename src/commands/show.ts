import type { ServiceContainer } from '../cli.js';
import type { DayComment, RoutineRule, TaskInstance } from '../types/index.js';
import { RoutineService } from '../services/RoutineService.js';
import { isValidTaskId } from '../utils/security.js';
import { formatDate, resolveDate } from '../utils/date.js';
import { instanceComments, normalizeDayComments } from '../utils/dayComments.js';
import { formatOutput, formatState, taskRow } from '../utils/output.js';
import { describeRoutine } from '../utils/routineText.js';

const BODY_PREVIEW_LINES = 20;

/**
 * Everything about one task: its note, its routine rule, and its rows on a day
 * as `tco list` builds them. Reads only; writes nothing to the vault or ~/.tcorc.
 */
export async function showCommand(
  services: ServiceContainer,
  taskId: string,
  options: { json: boolean; date?: string } = { json: false },
  now: Date = new Date(),
): Promise<void> {
  try {
    if (!isValidTaskId(taskId)) {
      throw new Error(`Invalid taskId format: "${taskId}". Expected "tc-task-<id>".`);
    }
    const dateKey = options.date ? resolveDate(options.date) : formatDate(now);
    const { instances: day, tasks } = await services.taskLoaderService.loadDay(dateKey, now);
    // The first note with this taskId, as TaskMutationService.findTaskByTaskId picks it.
    const task = tasks.find(candidate => candidate.taskId === taskId);
    if (!task) throw new Error(`Task not found: ${taskId}`);

    // This note's rows, plus logged runs of this taskId whose note is gone or renamed.
    // A copy of the note that kept the taskId has rows of its own and is left out.
    const notePaths = new Set(tasks.map(candidate => candidate.filePath));
    const instances = day.filter(i =>
      i.task.filePath === task.filePath || (i.task.taskId === taskId && !notePaths.has(i.task.filePath)));
    const note = await services.frontmatterService.readNote(task.filePath);
    const comments = normalizeDayComments((await services.dayStateService.loadDay(dateKey)).comments);
    const routine = RoutineService.parseFrontmatter(task.frontmatter);

    if (options.json) {
      console.log(formatOutput({
        success: true,
        taskId,
        name: task.name,
        filePath: task.filePath,
        frontmatter: note.frontmatter,
        body: note.body,
        scheduledTime: task.scheduledTime ?? null,
        estimatedMinutes: task.estimatedMinutes ?? null,
        project: task.project ?? null,
        projectPath: task.projectPath ?? null,
        reminderTime: task.reminderTime ?? null,
        isRoutine: task.isRoutine === true,
        routine,
        targetDate: task.targetDate ?? null,
        date: dateKey,
        instances: instances.map(i => taskRow(i, comments)),
        shownOnDate: instances.length > 0,
      }, true));
    } else {
      console.log(formatDetail({ taskId, task, body: note.body, routine, dateKey, instances, comments }));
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

interface Detail {
  taskId: string;
  task: TaskInstance['task'];
  body: string;
  routine: RoutineRule | null;
  dateKey: string;
  instances: TaskInstance[];
  comments: DayComment[];
}

function formatDetail({ taskId, task, body, routine, dateKey, instances, comments }: Detail): string {
  const field = (label: string, value: string | undefined): string => `  ${label.padEnd(11)}${value || '-'}`;
  const project = task.project && task.projectPath ? `${task.project} (${task.projectPath})` : task.project || task.projectPath;
  const lines = [
    task.name,
    field('taskId', taskId),
    field('path', task.filePath),
    field('scheduled', task.scheduledTime),
    field('estimate', task.estimatedMinutes === undefined ? undefined : `${task.estimatedMinutes}m`),
    field('project', project),
    field('reminder', task.reminderTime),
    field('target', task.targetDate),
    field('routine', routine ? describeRoutine(routine) : undefined),
    '',
    `On ${dateKey}:`,
  ];
  if (instances.length === 0) lines.push('  not on the list');
  for (const inst of instances) {
    const count = instanceComments(comments, inst.instanceId).length;
    const slot = inst.slotKey === 'none' ? '' : `  [${inst.slotKey}]`;
    const renamed = inst.task.name === task.name ? '' : `  (as "${inst.task.name}")`;
    lines.push(`  ${formatState(inst)}${slot}${count > 0 ? `  💬${count}` : ''}${renamed}`);
  }

  lines.push('', 'Body:');
  const bodyLines = body.replace(/^\n+/, '').split('\n').slice(0, -1);
  if (bodyLines.length === 0) lines.push('  (empty)');
  lines.push(...bodyLines.slice(0, BODY_PREVIEW_LINES).map(line => `  ${line}`));
  if (bodyLines.length > BODY_PREVIEW_LINES) lines.push(`  … (+${bodyLines.length - BODY_PREVIEW_LINES} lines)`);
  return lines.join('\n');
}
