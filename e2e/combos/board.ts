import { pluginBoard } from '../../tests/integration/plugin-board';
import { LOG, type Box, type Json } from './box';
import type { Run } from './facts';

/** How pluginBoard names a row of `tco list`. It has a running row as the row to do it was. */
export const onBoard = ({ taskId, state, isDuplicate }: Json): string =>
  `${state === 'done' ? 'done' : isDuplicate === true ? 'copy' : 'idle'} ${String(taskId)}`;

/**
 * The rows of a day's board in Obsidian, by the same copy of the plugin's rules the integration tests use. It reads the
 * month's snapshot and quoted values alone, so it gets the runs already folded and only the notes due that day.
 */
export function boardOf(box: Box, day: string, runs: Run[], timers: Json[]): Promise<string[]> {
  const month = box.json<{ days: Record<string, { duplicatedInstances?: Json[] }> }>(`${LOG}/${day.slice(0, 7)}-state.json`, { days: {} });
  const copies = new Set(month.days[day]?.duplicatedInstances?.map(copy => copy.instanceId));
  const running = new Set(timers.filter(timer => !copies.has(timer.instanceId)).map(timer => timer.taskPath));
  const vault = {
    path: (path: string) => box.path(path),
    exists: () => true,
    readText: (path: string) => {
      const text = box.read(path);
      const target = /^target_date: ['"]?([\d-]+)/mu.exec(text)?.[1];
      const start = /^routine_start: ['"]?([\d-]+)/mu.exec(text)?.[1];
      // RoutineService.isDue: a move postpones a daily routine until its target date.
      const daily = /^routine_type: ['"]?daily['"]?$/mu.test(text) && (!start || start <= day) && (!target || target <= day);
      const due = running.has(path) || daily || target === day;
      return Promise.resolve(text.replace(/^(?:routine_type|target_date): .*$/gmu, '') + (due ? `\ntarget_date: "${day}"` : ''));
    },
    readJson: (path: string) => Promise.resolve(path.endsWith('-tasks.json') ? { taskExecutions: { [day]: runs } } : month),
  };
  return pluginBoard(vault as unknown as Parameters<typeof pluginBoard>[0], day);
}
