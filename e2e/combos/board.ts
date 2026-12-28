import { pluginBoard } from '../../tests/integration/plugin-board';
import { LOG, type Box, type Json } from './box';
import type { Run } from './facts';

/** How pluginBoard names a row of `tco list`. It has a running row as the row to do it was. */
export const onBoard = ({ taskId, state, isDuplicate }: Json): string =>
  `${state === 'done' ? 'done' : isDuplicate === true ? 'copy' : 'idle'} ${String(taskId)}`;

/**
 * The rows of a day's board in Obsidian, by the same copy of the plugin's rules the integration tests use. It reads the
 * month's snapshot and quoted values alone, so it gets the runs already folded, and the notes with quotes. A task with a timer
 * of the day is on its board whatever its note says (RunningTasksService.restoreForDate), so it gets that one as due.
 */
export function boardOf(box: Box, day: string, runs: Run[], timers: Json[]): Promise<string[]> {
  const vault = {
    path: (path: string) => box.path(path),
    exists: () => true,
    readText: (path: string) => Promise.resolve(box.read(path).replace(/^routine_type: (\w+)$/mu, 'routine_type: "$1"')
      .replace(/^target_date: ['"]?([\d-]+)['"]?$/mu, (_, due: string) => `target_date: "${timers.some(({ taskPath }) => taskPath === path) ? day : due}"`)),
    readJson: (path: string) => Promise.resolve(path.endsWith('-tasks.json') ? { taskExecutions: { [day]: runs } } : box.json(`${LOG}/${day.slice(0, 7)}-state.json`, { days: {} })),
  };
  return pluginBoard(vault as unknown as Parameters<typeof pluginBoard>[0], day);
}
