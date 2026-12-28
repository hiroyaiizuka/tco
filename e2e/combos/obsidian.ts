import { LOG, TASKS, type Box, type Json } from './box';

/**
 * What Obsidian leaves in the vault, written by hand. The shapes come from the plugin's code (taskchute-for-obsidian
 * 3.1.3); each function names the place it was read from.
 */

/** The plugin's own device, as DeviceIdentityService.issueNewId names one. */
const DEVICE = 'tc-dev-6f1f3a52-6c5f-4d0e-9a54-0d3a5f2a7c11';

/** A note as a user writes it, with the frontmatter the plugin needs to list it. */
export function note(taskId: string, day: string | null, ...frontmatter: string[]): string {
  const target = day === null ? [] : [`target_date: '${day}'`];
  return ['---', `taskId: ${taskId}`, 'tags:', '  - task', ...target, ...frontmatter, '---', '', `${taskId} の本文`, ''].join('\n');
}

export const pathOf = (name: string): string => `${TASKS}/${name}.md`;
const nameOf = (path: string): string => path.split('/').at(-1)!.replace(/\.md$/u, '');

/** TaskLoaderService.baseInstanceId: the ID of the task's own row on a day it has not run yet. */
export const ownRow = (path: string, day: string): string => `${path}_${day}_base`;

/** SectionConfigService.getCurrentTimeSlot, of the plugin's default slots: where a row is once it starts. */
export function slotAt(ms: number): string {
  const hour = new Date(ms + 9 * 3_600_000).getUTCHours();
  return hour < 8 ? '0:00-8:00' : hour < 12 ? '8:00-12:00' : hour < 16 ? '12:00-16:00' : '16:00-0:00';
}

const stateFile = (day: string): string => `${LOG}/${day.slice(0, 7)}-state.json`;

type Lists = 'hiddenRoutines' | 'deletedInstances' | 'duplicatedInstances' | 'comments';

/** DayStatePersistenceService's month file, with one more entry in a list of the day. */
export function addToDay(box: Box, day: string, list: Lists, entry: Json): void {
  const file = box.json<{ days: Record<string, Json>; metadata: Json }>(stateFile(day), { days: {}, metadata: { version: '1.0' } });
  const state = file.days[day] ?? { hiddenRoutines: [], deletedInstances: [], duplicatedInstances: [], slotOverrides: {}, orders: {} };
  state[list] = [...(state[list] as Json[] | undefined ?? []), entry];
  file.days[day] = state;
  file.metadata.lastUpdated = new Date(box.now).toISOString();
  box.write(stateFile(day), JSON.stringify(file, null, 2));
}

/** A row dragged to a slot and a place of its own (TaskOrderManager.saveTaskOrders, TaskMutationService.moveInstanceToSlotAtPosition). */
export function drag(box: Box, taskId: string, day: string, slotKey: string, order: number): void {
  const file = box.json<{ days: Record<string, Json> }>(stateFile(day), { days: {} });
  const updatedAt = box.now;
  Object.assign(file.days[day], {
    slotOverrides: { [taskId]: slotKey }, slotOverridesMeta: { [taskId]: { slotKey, updatedAt } },
    orders: { [`${taskId}::${slotKey}`]: order }, ordersMeta: { [`${taskId}::${slotKey}`]: { order, updatedAt } },
  });
  box.write(stateFile(day), JSON.stringify(file, null, 2));
}

export interface Pressed { taskId: string; path: string; day: string; instanceId: string }

/**
 * ▶ on a row of `day`'s board (RunningTasksService.save; the slot as TaskExecutionService.startInstance moves it): the
 * row keeps its ID. On an earlier day's board the task is moved to today first, and its ID still names that day.
 */
export function pressStart(box: Box, taskId: string, path: string, day: string, instanceId = ownRow(path, day), startedAt = box.now): Pressed {
  const file = `${LOG}/running-task.json`;
  box.write(file, JSON.stringify([...box.json<Json[]>(file, []), {
    date: day,
    taskTitle: nameOf(path),
    taskPath: path,
    startTime: new Date(startedAt).toISOString(),
    slotKey: slotAt(startedAt),
    originalSlotKey: 'none',
    instanceId,
    isRoutine: /^isRoutine: true$/mu.test(box.read(path)),
    taskId,
  }], null, 2));
  return { taskId, path, day, instanceId };
}

/**
 * A run that ended, in the month's snapshot (ExecutionLogService.saveTaskLog's entry, folded in by LogReconciler):
 * from 07:00, for `minutes`. `review` is what the comment modal adds to it.
 */
export function finishedRun(box: Box, { taskId, path, day, instanceId }: Pressed, minutes = 25, review: Json = {}): void {
  const file = `${LOG}/${day.slice(0, 7)}-tasks.json`;
  const month = box.json<{ taskExecutions: Record<string, Json[]>; dailySummary: Json; meta: { revision: number; processedCursor: Json } }>(
    file, { taskExecutions: {}, dailySummary: {}, meta: { revision: 0, processedCursor: {} } });
  const recordedAt = new Date(Date.parse(`${day}T07:00:00+09:00`) + minutes * 60_000).toISOString();
  const runs = month.taskExecutions[day] ?? [];
  runs.push({
    taskTitle: nameOf(path),
    taskPath: path,
    taskId,
    instanceId,
    slotKey: slotAt(Date.parse(`${day}T07:00:00+09:00`)),
    startTime: '07:00:00',
    stopTime: `07:${String(minutes).padStart(2, '0')}:00`,
    durationSec: minutes * 60,
    deviceId: DEVICE,
    ...review,
    entryId: `${DEVICE}-${runs.length}`,
    recordedAt,
  });
  month.taskExecutions[day] = runs;
  month.meta.revision += 1;
  box.write(file, JSON.stringify(month, null, 2));
}

/** "Duplicate selected task" (TaskMutationService.duplicateInstance, the ID from TaskChuteView.generateInstanceId). */
export function duplicate(box: Box, taskId: string, path: string, day: string): string {
  const instanceId = `${path}_${day}_${box.now}_k3x9q2m1z`;
  addToDay(box, day, 'duplicatedInstances', {
    instanceId, originalPath: path, slotKey: 'none', originalSlotKey: 'none', timestamp: box.now, createdMillis: box.now, originalTaskId: taskId,
  });
  return instanceId;
}

/** A routine taken off one day (TaskMutationService.deleteRoutineTask: hiddenRoutines, then the row's deletion). */
export function hideRoutine(box: Box, taskId: string, path: string, day: string): void {
  addToDay(box, day, 'hiddenRoutines', { path, instanceId: null, hiddenAt: box.now });
  addToDay(box, day, 'deletedInstances', {
    instanceId: ownRow(path, day), path, deletionType: 'temporary', timestamp: box.now, deletedAt: box.now, taskId,
  });
}

/** A duplicate of a routine deleted on the board (TaskMutationService.deleteRoutineTask, then deleteInstance): its marks name it, and it is no duplicate of the day any more. */
export function deleteDuplicate(box: Box, taskId: string, path: string, day: string, instanceId: string): void {
  addToDay(box, day, 'hiddenRoutines', { path, instanceId, hiddenAt: box.now });
  addToDay(box, day, 'deletedInstances', { instanceId, path, deletionType: 'temporary', timestamp: box.now, deletedAt: box.now, taskId });
  const file = box.json<{ days: Record<string, { duplicatedInstances: Json[] }> }>(stateFile(day), { days: {} });
  file.days[day].duplicatedInstances = file.days[day].duplicatedInstances.filter(entry => entry.instanceId !== instanceId);
  box.write(stateFile(day), JSON.stringify(file, null, 2));
}

/** An AI run's log (AiTaskLogWriter.composeFrontmatter). */
export function aiRunLog(box: Box, taskId: string, path: string, day: string): void {
  const name = nameOf(path);
  box.write(`TaskChute/AI/Logs/${day.slice(0, 7)}/${day.replaceAll('-', '')}-070000-${name}.md`, ['---', `task_path: "${path}"`,
    `task_name: "${name}"`, `task_id: "${taskId}"`, `run_id: "ai-run-${Date.parse(`${day}T07:00:00+09:00`)}-1"`, 'host: claude',
    'status: succeeded', 'mode: terminal', `started_at: "${new Date(Date.parse(`${day}T07:00:00+09:00`)).toISOString()}"`, 'exit_code: 0',
    '---', '', '## Transcript', ''].join('\n'));
}
