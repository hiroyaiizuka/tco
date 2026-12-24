import { LOG, type Box, type Json } from './box';
import { ownRow } from './obsidian';
import type { Row } from './world';

/**
 * Whether the day's state keeps a row of `tco list` off the board in Obsidian: DayStateStoreService.isDeleted and
 * TaskLoaderService.isVisibleInstance of the plugin (3.1.3). The board finds the row to do by the note's place, not by
 * tco's `<taskId>::<date>`, so a mark tco alone understands leaves the row there.
 */
export function boardOf(box: Box, day: string): (row: Row) => boolean {
  const state = stateOf(box, day);
  const deleted = listOf(state, 'deletedInstances').filter(entry => isOn(entry, entry.deletedAt ?? entry.timestamp));
  const hidden = listOf(state, 'hiddenRoutines').filter(entry => isOn(entry, entry.hiddenAt));
  return ({ instanceId, taskId, filePath, state: status, isDuplicate }) => {
    const id = status === 'idle' && isDuplicate !== true ? ownRow(String(filePath), day) : instanceId;
    return deleted.some(entry => entry.instanceId === id || (entry.deletionType === 'permanent' && (entry.taskId === taskId || entry.path === filePath))) ||
      hidden.some(entry => entry.instanceId === id || (entry.instanceId === null && entry.path === filePath));
  };
}

const isOn = (entry: Json, at: unknown): boolean => Number(at ?? 0) >= Number(entry.restoredAt ?? 0);
const listOf = (state: Json, key: string): Json[] => state[key] as Json[] | undefined ?? [];

/** The day's state; none while its month's file is broken. */
function stateOf(box: Box, day: string): Json {
  try {
    return box.json<{ days?: Record<string, Json> }>(`${LOG}/${day.slice(0, 7)}-state.json`, {}).days?.[day] ?? {};
  } catch {
    return {};
  }
}
