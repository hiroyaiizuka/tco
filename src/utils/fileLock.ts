import { readdir, readFile, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import {
  AwakeClock, BREAKER_SUFFIX, createExclusive, MAX_STEP_MS, newToken, release, removeIfLeftBehind, removeIfStale, Stillness, type Watch,
} from './lockFiles.js';

/** How long to wait for a lock another process holds, and when a lock file counts as left behind. */
export interface LockTiming {
  /**
   * Give up after waiting this long for the holder, counted while awake (a sleep of the machine counts five seconds, or staleMs / 3, at
   * most). Longer than staleMs, so a lock left behind never stops a waiter.
   */
  readonly waitMs: number;
  /**
   * A lock file nobody has refreshed for this long (a waiter saw it unchanged; or it is older and its holder does
   * not run) was left by a process that stopped or froze; it is removed. A holder refreshes it every staleMs / 3.
   */
  readonly staleMs: number;
  /** How often to look again while waiting. */
  readonly pollMs: number;
}

export const DEFAULT_LOCK_TIMING: LockTiming = { waitMs: 40_000, staleMs: 30_000, pollMs: 20 };

/**
 * The lock `fn` holds. A run paused past staleMs (Ctrl-Z, a frozen machine) can have it taken over as left behind:
 * look right before writing.
 */
export interface HeldLock {
  /** Whether the lock file still holds this run's token. */
  stillHeld(): Promise<boolean>;
}

/** Thrown when another process holds the lock past `waitMs`. */
export class LockBusyError extends Error {
  constructor(readonly lockPath: string, readonly timing: LockTiming) {
    super(`${lockPath} is held by another process`);
    this.name = 'LockBusyError';
  }
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/** Bring the lock file's mtime to now while it still holds this run's token. */
async function touchIfOwn(path: string, token: string): Promise<void> {
  try {
    if (await readFile(path, 'utf-8') !== token) return;
    const now = new Date();
    await utimes(path, now, now);
  } catch {
    // Gone or unreadable: nothing to keep fresh.
  }
}

/**
 * Refresh a held lock every staleMs / 3 for as long as the holder runs, so a slow holder (a large vault, a slow disk)
 * is not taken for one that stopped. Only a process that stopped, or froze, leaves its lock unchanged.
 */
function keepFresh(path: string, token: string, timing: LockTiming): () => void {
  const beat = setInterval(() => void touchIfOwn(path, token), Math.max(1, Math.floor(timing.staleMs / 3)));
  beat.unref();
  return () => clearInterval(beat);
}

/**
 * Run `fn` while holding the lock file at `path` (an absolute path whose folder exists): one process at a time
 * per path on this machine. Waits for a holder, removes a stale lock, throws LockBusyError after waitMs awake.
 * The lock file is removed when `fn` settles, whether it returns or throws.
 */
export async function withFileLock<T>(path: string, fn: (lock: HeldLock) => Promise<T>, timing: LockTiming = DEFAULT_LOCK_TIMING): Promise<T> {
  const token = newToken();
  const clock = new AwakeClock(Math.min(MAX_STEP_MS, timing.staleMs / 3));
  const watch: Watch = { lock: new Stillness(), breaker: new Stillness() };
  let waitedMs = 0;
  while (!(await createExclusive(path, token))) {
    const stepMs = clock.step();
    waitedMs += stepMs;
    const gone = await removeIfStale(path, token, timing.staleMs, watch, stepMs);
    if (waitedMs >= timing.waitMs) {
      // A stale lock removed just as the wait ran out leaves the path free: take it rather than give up.
      if (gone && await createExclusive(path, token)) break;
      throw new LockBusyError(path, timing);
    }
    await sleep(timing.pollMs);
  }
  const stopKeepingFresh = keepFresh(path, token, timing);
  const held: HeldLock = { stillHeld: async () => await readFile(path, 'utf-8').catch(() => null) === token };
  try {
    return await fn(held);
  } finally {
    stopKeepingFresh();
    await release(path, token);
  }
}

/**
 * Remove the lock files in `folder` (those `isLockName` names, and their `.break`) that processes which stopped
 * left behind: older than staleMs, their holder not running here. A lock of an item never locked again (a tco
 * killed while it held it) is otherwise never looked at. Each goes the way a waiter removes one (under its
 * `.break`, only the very file judged), so one another run holds, or took meanwhile, stays. Best effort: a file
 * it cannot judge or remove is left for the next sweep.
 */
export async function sweepLeftLocks(folder: string, isLockName: (name: string) => boolean, timing: LockTiming = DEFAULT_LOCK_TIMING): Promise<void> {
  let names: string[];
  try {
    names = await readdir(folder);
  } catch {
    return;
  }
  const token = newToken();
  for (const name of names) {
    const lockName = name.endsWith(BREAKER_SUFFIX) ? name.slice(0, -BREAKER_SUFFIX.length) : name;
    if (!isLockName(lockName)) continue;
    try {
      if (name === lockName) {
        await removeIfStale(join(folder, name), token, timing.staleMs, { lock: new Stillness(), breaker: new Stillness() }, 0);
      } else if (!names.includes(lockName)) {
        // A `.break` whose lock is gone: left by a waiter that stopped right after removing a lock left behind.
        await removeIfLeftBehind(join(folder, name), timing.staleMs);
      }
    } catch {
      // Left for the next sweep.
    }
  }
}
