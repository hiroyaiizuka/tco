import type { ServiceContainer } from '../cli.js';
import type { DayComment, RoutineRule, RunningTaskRecord, TaskData, TaskInstance } from '../types/index.js';
import { RoutineService } from '../services/RoutineService.js';
import { taskWithRows } from '../services/TaskLoaderService.js';
import { isTimedNote } from '../services/runningNote.js';
import { readTaskRelations } from '../services/taskHierarchy.js';
import type { TaskRef } from '../services/taskParent.js';
import { resolveTaskSelector } from '../services/taskSelector.js';
import { formatDate, formatLocalDateTime, resolveDate } from '../utils/date.js';
import { instanceComments, normalizeDayComments } from '../utils/dayComments.js';
import { formatOutput, formatState, taskRow } from '../utils/output.js';
import { displayTitle } from '../utils/taskTitle.js';
import { isAiTask } from '../utils/aiTask.js';
import { printable } from '../utils/table.js';
import { readAiTaskView, type AiTaskView } from '../utils/aiTaskRead.js';
import type { LastAiRun } from '../services/LastAiRunService.js';
import { formatTaskActionsSummary, readObsidianTaskActions, type TaskAction } from '../utils/taskActions.js';
import { failCommand, TcoError } from '../utils/tcoError.js';

const BODY_PREVIEW_LINES = 20;
const PROMPT_PREVIEW_LINES = 5;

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
    const requestedDate = options.date ? resolveDate(options.date) : formatDate(now);
    const { taskId: resolvedTaskId, runningDate, timers } = await resolveTaskSelector(services, taskId, {
      dateKey: requestedDate,
      explicitDate: options.date !== undefined,
      scope: 'task',
      now,
    });
    // `running`: the day asked for when a timer is dated that day, else the date of the timer found above.
    // This reads the timers again, of any task: one started in between counts too, and keeps the day asked for.
    const runsThatDay = runningDate === undefined || (await services.runningTaskService.listForDate(requestedDate)).length > 0;
    const dateKey = runsThatDay ? requestedDate : runningDate;
    const day = await services.taskLoaderService.loadDay(dateKey, now, { strictLog: true });
    const found = taskWithRows(day, resolvedTaskId);
    if (!found) throw new TcoError('not_found', `Task not found: ${resolvedTaskId}`);
    const { task, rows: instances } = found;
    warnOfUnlisted(services.vault, task, day.tasks, timers?.filter(({ date }) => date === dateKey) ?? [], instances);
    const raw = await services.vault.readFile(task.filePath);
    const note = services.frontmatterService.noteFromText(raw);
    const ai = readAiTaskView(note.frontmatter, raw);
    const { actions } = readObsidianTaskActions(raw);
    const { parent, subtasks } = await readTaskRelations({
      vault: services.vault,
      pathService: services.pathService,
      goalService: services.goalService,
      targetFilePath: task.filePath,
      dateKey,
    });
    const lastAiRun = ai ? await lastRunOrWarn(services, task) : null;
    const comments = normalizeDayComments((await services.dayStateService.loadDay(dateKey)).comments);
    const routine = RoutineService.parseFrontmatter(task.frontmatter);

    if (options.json) {
      console.log(formatOutput({
        success: true,
        taskId: resolvedTaskId,
        name: task.name,
        title: displayTitle(task),
        filePath: task.filePath,
        frontmatter: note.frontmatter,
        body: note.body,
        scheduledTime: task.scheduledTime ?? null,
        estimatedMinutes: task.estimatedMinutes ?? null,
        project: task.project ?? null,
        projectPath: task.projectPath ?? null,
        reminderTime: task.reminderTime ?? null,
        isRoutine: task.isRoutine === true,
        isAiTask: isAiTask(task.frontmatter),
        routine,
        targetDate: task.targetDate ?? null,
        date: dateKey,
        instances: instances.map(i => taskRow(i, comments)),
        shownOnDate: instances.length > 0,
        ai,
        lastAiRun,
        actions,
        parent,
        subtasks,
        externalSource: task.externalMarker?.source ?? null,
        externalId: task.externalMarker?.id ?? null,
      }, true));
    } else {
      console.log(formatDetail({
        taskId: resolvedTaskId, task, body: note.body, routine, dateKey, instances, comments, ai, lastAiRun, actions, parent, subtasks,
      }));
    }
  } catch (err) {
    failCommand(err, { json: options.json });
  }
}

/** One warning on stderr when a timer `running` named has no row among those of `task` shown. A row with the timer's ID is not its row while another of the `notes` with the taskId is the timed one. */
function warnOfUnlisted(vault: ServiceContainer['vault'], task: TaskData, notes: readonly TaskData[], timers: readonly RunningTaskRecord[], rows: readonly TaskInstance[]): void {
  const isOfOther = (record: RunningTaskRecord): boolean => notes.some(note => note !== task && note.taskId === task.taskId && isTimedNote(vault, record, note.filePath) === true);
  const unlisted = timers.find(record => isOfOther(record) || !rows.some(row => row.timers?.some(({ instanceId, startTime }) => instanceId === record.instanceId && startTime === record.startTime)));
  if (unlisted) console.error(`Warning: The running row of ${task.taskId} on ${unlisted.date}, whose timer points at ${unlisted.taskPath}, is not among the rows shown here.`);
}

/** The note's last AI run; what could not be read is a warning on stderr, not a failed show. */
async function lastRunOrWarn(services: ServiceContainer, task: TaskInstance['task']): Promise<LastAiRun | null> {
  const { runs: [run], warnings } = await services.lastAiRunService.lastRunsOf([task], 'lastAiRun');
  for (const warning of warnings) console.error(warning);
  return run;
}

/** What a run reported, its later lines set under the first; nothing for a run without a report. */
export function reportedLines(run: LastAiRun | null, indent: string): string[] {
  if (!run?.outcome) return [];
  const label = `${indent}${'reported'.padEnd(11)}`;
  return [`${label}${run.outcome}: ${printable(run.summary ?? '').replace(/\n/g, `\n${' '.repeat(label.length)}`)}`];
}

interface Detail {
  taskId: string;
  task: TaskInstance['task'];
  body: string;
  routine: RoutineRule | null;
  dateKey: string;
  instances: TaskInstance[];
  comments: DayComment[];
  ai: AiTaskView | null;
  lastAiRun: LastAiRun | null;
  actions: TaskAction[];
  parent: TaskRef | null;
  subtasks: TaskRef[];
}

function formatTaskRef(ref: TaskRef): string {
  return `${ref.title} (${ref.taskId ?? ref.filePath})`;
}

function formatDetail({ taskId, task, body, routine, dateKey, instances, comments, ai, lastAiRun, actions, parent, subtasks }: Detail): string {
  const field = (label: string, value: string | undefined): string => `  ${label.padEnd(11)}${value || '-'}`;
  const project = task.project && task.projectPath ? `${task.project} (${task.projectPath})` : task.project || task.projectPath;
  const lines = [
    displayTitle(task),
    field('taskId', taskId),
    field('path', task.filePath),
    field('scheduled', task.scheduledTime),
    field('estimate', task.estimatedMinutes === undefined ? undefined : `${task.estimatedMinutes}m`),
    field('project', project),
    ...(parent ? [field('parent', formatTaskRef(parent))] : []),
    ...(subtasks.length > 0 ? [field('subtasks', subtasks.map(formatTaskRef).join(', '))] : []),
    field('reminder', task.reminderTime),
    field('target', task.targetDate),
    field('routine', routine ? describeRoutine(routine) : undefined),
    ...(task.externalMarker ? [field('source', `${task.externalMarker.source} ${task.externalMarker.id}`)] : []),
    ...(actions.length > 0 ? [field('actions', formatTaskActionsSummary(actions))] : []),
    ...(ai ? ['', ...formatAi(ai, lastAiRun, field)] : []),
    '',
    `On ${dateKey}:`,
  ];
  if (instances.length === 0) lines.push('  not on the list');
  for (const inst of instances) {
    const count = instanceComments(comments, inst.instanceId).length;
    const slot = inst.slotKey === 'none' ? '' : `  [${inst.slotKey}]`;
    const shownAs = displayTitle(inst.task);
    const renamed = shownAs === displayTitle(task) ? '' : `  (as "${shownAs}")`;
    lines.push(`  ${formatState(inst)}${slot}${count > 0 ? `  💬${count}` : ''}${renamed}`);
  }

  lines.push('', 'Body:');
  const bodyLines = body.replace(/^\n+/, '').split('\n').slice(0, -1);
  if (bodyLines.length === 0) lines.push('  (empty)');
  lines.push(...bodyLines.slice(0, BODY_PREVIEW_LINES).map(line => `  ${line}`));
  if (bodyLines.length > BODY_PREVIEW_LINES) lines.push(`  … (+${bodyLines.length - BODY_PREVIEW_LINES} lines)`);
  return lines.join('\n');
}

/** An AI task's lines: what the plugin would run, where, what it is linked to, its last run and the prompt's first lines. */
function formatAi(ai: AiTaskView, run: LastAiRun | null, field: (label: string, value: string | undefined) => string): string[] {
  const linked = ai.linked
    ? `"${ai.linked.taskTitle}" (${ai.linked.matchType}${ai.linked.enabled ? '' : ', disabled'})`
    : undefined;
  const lastRun = run
    ? `${run.status ?? '(no status)'}, ${formatLocalDateTime(run.startedAt)}${run.endedAt ? ` - ${formatLocalDateTime(run.endedAt)}` : ''} (${run.logPath})`
    : 'none';
  const lines = [
    'AI task (run by the plugin; tco does not start it):',
    field('host', ai.host),
    field('cwd', ai.cwd ?? undefined),
    field('linked', linked),
    field('last run', lastRun),
    ...reportedLines(run, '  '),
    '  prompt:',
  ];
  const prompt = ai.prompt?.split('\n') ?? [];
  if (prompt.length === 0) lines.push('    (empty)');
  lines.push(...prompt.slice(0, PROMPT_PREVIEW_LINES).map(line => `    ${line}`));
  if (prompt.length > PROMPT_PREVIEW_LINES) lines.push(`    … (+${prompt.length - PROMPT_PREVIEW_LINES} lines)`);
  return lines;
}

// --- The routine rule in words ---
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function ordinal(n: number | 'last'): string {
  if (n === 'last') return 'last';
  const teen = n % 100 >= 11 && n % 100 <= 13;
  const suffix = teen ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th';
  return `${n}${suffix}`;
}

function every(interval: number, unit: string): string {
  return interval > 1 ? `every ${interval} ${unit}s` : `every ${unit}`;
}

function weekdays(days: number[]): string {
  return days.map(day => WEEKDAYS[day]).join('/');
}

/** "every 2 weeks on Mon/Thu", with only the parts the rule has. */
function schedule(rule: RoutineRule): string {
  const interval = RoutineService.effectiveInterval(rule);
  switch (rule.type) {
    case 'daily':
      return every(interval, 'day');
    case 'weekly': {
      const days = weekdays(RoutineService.weeklyWeekdays(rule));
      return `${every(interval, 'week')}${days ? ` on ${days}` : ''}`;
    }
    case 'monthly': {
      const weeks = RoutineService.monthlyWeeks(rule).map(ordinal).join('/');
      const on = [weeks ? `the ${weeks}` : '', weekdays(RoutineService.monthlyWeekdays(rule))].filter(Boolean).join(' ');
      return `${every(interval, 'month')}${on ? ` on ${on}` : ''}`;
    }
    case 'monthly_date': {
      const days = RoutineService.monthDays(rule).map(ordinal).join('/');
      return `${every(interval, 'month')}${days ? ` on the ${days} day` : ''}`;
    }
  }
}

/** A routine rule in words, e.g. "Every 2 weeks on Mon/Thu, from 2026-01-01". */
function describeRoutine(rule: RoutineRule): string {
  let text = schedule(rule);
  if (rule.start) text += `, from ${rule.start}`;
  if (rule.end) text += `, until ${rule.end}`;
  const noDay = RoutineService.matchesNoDay(rule);
  if (noDay) text += ` (matches no day: ${noDay})`;
  if (!rule.enabled) text += ' (disabled)';
  return text.charAt(0).toUpperCase() + text.slice(1);
}
