import type { DayComment, TaskInstance } from '../types/index.js';
import { commentView, dayComments, instanceComments } from './dayComments.js';
import { displayTitle } from './taskTitle.js';
import { isAiTask } from './aiTask.js';
import { aiTaskHost } from './aiTaskRead.js';

/** One row of `tco list --json`; `tco show --json` lists its instances in the same shape. */
export function taskRow(i: TaskInstance, comments: DayComment[]) {
  const ai = isAiTask(i.task.frontmatter);
  return {
    taskId: i.task.taskId,
    name: i.task.name,
    title: displayTitle(i.task),
    scheduledTime: i.task.scheduledTime,
    slotKey: i.slotKey,
    instanceId: i.instanceId,
    isRoutine: i.task.isRoutine,
    routineType: i.task.routineType,
    estimatedMinutes: i.task.estimatedMinutes,
    project: i.task.project,
    reminderTime: i.task.reminderTime,
    filePath: i.task.filePath,
    date: i.date,
    state: i.state,
    startTime: i.startTime ?? null,
    stopTime: i.stopTime ?? null,
    actualMinutes: i.durationSec === undefined ? null : Math.floor(i.durationSec / 60),
    durationSec: i.durationSec ?? null,
    comments: instanceComments(comments, i.instanceId).map(commentView),
    executionComment: i.executionComment ?? null,
    focusLevel: i.focusLevel ?? null,
    energyLevel: i.energyLevel ?? null,
    isDuplicate: i.isDuplicate === true,
    isAiTask: ai,
    ...(ai ? { aiHost: aiTaskHost(i.task.frontmatter) } : {}),
    externalSource: i.task.externalMarker?.source ?? null,
    externalId: i.task.externalMarker?.id ?? null,
  };
}

/**
 * Format task instances as a human-readable table. Comments show as counts
 * only (`💬2` on a task's row, and a line for the day's); `--json` has the text.
 */
export function formatTaskTable(instances: TaskInstance[], dateKey: string, comments: DayComment[] = []): string {
  const dayCount = dayComments(comments).length;
  const dayLine = dayCount > 0 ? `\nComments for the day: ${dayCount}` : '';
  if (instances.length === 0) {
    return `No tasks for ${dateKey}.${dayLine}`;
  }

  const lines: string[] = [];
  lines.push(`Tasks for ${dateKey} (${instances.length} tasks):`);
  lines.push('');

  // Header
  const header = padRow(['#', 'Time', 'Name', 'Slot', 'State', 'TaskId']);
  lines.push(header);
  lines.push('-'.repeat(header.length));

  instances.forEach((inst, i) => {
    const count = instanceComments(comments, inst.instanceId).length;
    const time = inst.task.scheduledTime || '--:--';
    const name = `${isAiTask(inst.task.frontmatter) ? '🤖' : ''}${displayTitle(inst.task)}`;
    const slot = inst.slotKey === 'none' ? '-' : inst.slotKey;
    const taskId = inst.task.taskId || '-';
    lines.push(padRow([
      String(i + 1),
      time,
      name.length > 30 ? name.slice(0, 27) + '...' : name,
      slot,
      formatState(inst),
      taskId.length > 20 ? taskId.slice(0, 17) + '...' : taskId,
    ]) + (count > 0 ? `💬${count}` : ''));
  });

  return lines.join('\n') + dayLine;
}

/** "idle", "running 09:05", or "done 09:05-09:35 (30m)". */
export function formatState(inst: TaskInstance): string {
  const hhmm = (time?: string): string => time?.slice(0, 5) ?? '--:--';
  if (inst.state === 'running') return `running ${hhmm(inst.startTime)}`;
  if (inst.state === 'done') {
    const minutes = inst.durationSec === undefined ? '' : ` (${Math.floor(inst.durationSec / 60)}m)`;
    return `done ${hhmm(inst.startTime)}-${hhmm(inst.stopTime)}${minutes}`;
  }
  return inst.state;
}

function padRow(cols: string[]): string {
  const widths = [4, 6, 32, 16, 24, 22];
  return cols.map((col, i) => col.padEnd(widths[i] || 10)).join('  ');
}

/**
 * Format output as JSON or human-readable.
 */
export function formatOutput(data: unknown, json: boolean): string {
  if (json) {
    return JSON.stringify(data, null, 2);
  }
  if (typeof data === 'string') return data;
  return JSON.stringify(data, null, 2);
}
