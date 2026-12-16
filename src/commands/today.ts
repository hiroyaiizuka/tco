import type { ServiceContainer } from '../cli.js';
import type { TaskInstance } from '../types/index.js';
import type { TodayOverview, TodayTaskRow } from '../services/TodayService.js';
import { formatLocalDateTime } from '../utils/date.js';
import { formatOutput, formatState } from '../utils/output.js';
import { plural } from '../utils/table.js';
import { failCommand } from '../utils/tcoError.js';
import { formatProjectWarnings } from './projectList.js';
import { reportedLines } from './show.js';

/**
 * Today's overview: tasks grouped by effective goal and project, running timers,
 * today's scheduled AI tasks with their latest run, and yesterday's unfinished
 * one-off tasks. Reads only; writes nothing to the vault or ~/.tcorc.
 */
export async function todayCommand(
  services: ServiceContainer,
  options: { json: boolean } = { json: false },
  now: Date = new Date(),
): Promise<void> {
  try {
    const overview = await services.todayService.getToday(now, {
      onAiRunWarning: message => console.error(message),
    });
    if (options.json) {
      console.log(formatOutput({ success: true, ...overview }, true));
    } else {
      console.log(formatToday(overview));
    }
  } catch (err) {
    failCommand(err, { json: options.json });
  }
}

function singleLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function formatRowState(row: TodayTaskRow): string {
  return formatState({
    state: row.state,
    startTime: row.startTime ?? undefined,
    stopTime: row.stopTime ?? undefined,
    durationSec: row.durationSec ?? undefined,
  } as TaskInstance);
}

function formatTaskLine(row: TodayTaskRow): string {
  const time = row.scheduledTime || '--:--';
  const name = `${row.isAiTask ? '🤖' : ''}${row.title}`;
  const state = formatRowState(row);
  const taskId = row.taskId ?? '-';
  const comments = row.comments.length > 0 ? `  💬${row.comments.length}` : '';
  return `${time}  ${name}  [${state}]  ${taskId}${comments}`;
}

function formatToday(overview: TodayOverview): string {
  const lines: string[] = [`Today: ${overview.date} (${plural(overview.taskCount, 'task')})`];

  if (overview.runningTasks.length > 0) {
    lines.push('', `Running (${overview.runningTasks.length}):`);
    for (const running of overview.runningTasks) {
      const fromOtherDay = running.date !== overview.date ? `  [from ${running.date}]` : '';
      lines.push(`  ${formatLocalDateTime(running.startTime)}  ${running.isAiTask ? '🤖' : ''}${running.title}  (${running.taskId ?? '-'})${fromOtherDay}`);
    }
  }

  if (overview.dayComments.length > 0) {
    lines.push(`Comments for the day: ${overview.dayComments.length}`);
  }

  if (overview.taskCount === 0) {
    lines.push('', `No tasks for ${overview.date}.`);
  } else if (overview.goalFeature === 'on') {
    for (const group of overview.groups) {
      lines.push('');
      if (group.goal) {
        const due = group.goal.due ? ` [due ${group.goal.due}]` : '';
        lines.push(`Goal: ${group.goal.name}${due} (${group.goal.status})`);
        if (group.goal.successLine) {
          lines.push(`  Success line: ${singleLine(group.goal.successLine)}`);
        }
      } else {
        lines.push('Goal: (no goal)');
      }
      for (const projGroup of group.projects) {
        const label = projGroup.project ? `${projGroup.project.name} (${projGroup.project.status})` : '(no project)';
        lines.push(`  Project: ${label}`);
        for (const row of projGroup.tasks) {
          lines.push(`    ${formatTaskLine(row)}`);
        }
      }
    }
  } else {
    for (const group of overview.groups) {
      for (const projGroup of group.projects) {
        lines.push('');
        const label = projGroup.project ? `${projGroup.project.name} (${projGroup.project.status})` : '(no project)';
        lines.push(`Project: ${label}`);
        for (const row of projGroup.tasks) {
          lines.push(`  ${formatTaskLine(row)}`);
        }
      }
    }
  }

  lines.push('');
  if (overview.scheduledAiTasks.length === 0) {
    lines.push('Scheduled AI tasks (0): none');
  } else {
    lines.push(`Scheduled AI tasks (${overview.scheduledAiTasks.length}):`);
    for (const ai of overview.scheduledAiTasks) {
      const last = ai.lastRun
        ? `${ai.lastRun.status ?? '(no status)'} at ${formatLocalDateTime(ai.lastRun.startedAt)}`
        : 'no runs yet';
      lines.push(`  ${ai.scheduledTime}  🤖${ai.title}  [${ai.aiHost}]  ${ai.state}  last: ${last}`, ...reportedLines(ai.lastRun, ' '.repeat(9)));
    }
  }

  lines.push('');
  if (overview.yesterdayUnfinished.length === 0) {
    lines.push(`Yesterday unfinished (0, ${overview.yesterdayDate}): none`);
  } else {
    lines.push(`Yesterday unfinished (${overview.yesterdayUnfinished.length}, ${overview.yesterdayDate}):`);
    for (const task of overview.yesterdayUnfinished) {
      lines.push(`  ${task.scheduledTime ?? '--:--'}  ${task.isAiTask ? '🤖' : ''}${task.title}  (${task.taskId ?? '-'})`);
    }
  }

  return lines.join('\n') + formatProjectWarnings(overview.warnings);
}
