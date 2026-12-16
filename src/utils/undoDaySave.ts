import { isDeepStrictEqual } from 'node:util';
import type { DayState } from '../types/index.js';

/** One save of a day's state: the day as it was found, and as the save left it. */
export interface DaySave {
  dateKey: string;
  before: DayState;
  after: DayState;
}

/**
 * The day as it is `now`, without that save: the entries it added, took off or changed in the day's lists and maps are
 * as before again, and what others saved since stays. Throws when others changed an entry it added to a list (the plugin
 * does, to a note's new name): it cannot be told from theirs.
 */
export function undoDaySave(now: DayState, { before, after }: DaySave): DayState {
  if (isDeepStrictEqual(now, after)) return before;
  const next: DayState = { ...now };
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (isDeepStrictEqual(before[key], after[key])) continue;
    next[key] = Array.isArray(before[key])
      ? undoInList(now[key] as unknown[], before[key] as unknown[], after[key] as unknown[])
      : undoInMap({ ...now[key] as Entries }, (before[key] ?? {}) as Entries, (after[key] ?? {}) as Entries);
  }
  return next;
}

type Entries = Record<string, unknown>;

function undoInList(now: unknown[], before: unknown[], after: unknown[]): unknown[] {
  const isIn = (list: unknown[], entry: unknown): boolean => list.some(other => isDeepStrictEqual(other, entry));
  if (after.some(entry => !isIn(before, entry) && !isIn(now, entry))) throw new Error('another writer changed what tco saved there');
  const tookOff = before.filter(entry => !isIn(after, entry) && !isIn(now, entry));
  return [...now.filter(entry => isIn(before, entry) || !isIn(after, entry)), ...tookOff];
}

function undoInMap(now: Entries, before: Entries, after: Entries): Entries {
  for (const key of Object.keys({ ...before, ...after })) {
    if (isDeepStrictEqual(before[key], after[key]) || !isDeepStrictEqual(now[key], after[key])) continue;
    if (key in before) now[key] = before[key];
    else delete now[key];
  }
  return now;
}
