import { open, readFile, stat, unlink, utimes } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';

/** How long to wait for a lock another process holds, and when a lock file counts as left behind. */
export interface LockTiming {
  /** Give up after waiting this long for the holder. Longer than staleMs, so a lock left behind never stops a waiter. */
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

/** Thrown when another process holds the lock past `waitMs`. */
export class LockBusyError extends Error {
  constructor(readonly lockPath: string, readonly timing: LockTiming) {
    super(`${lockPath} is held by another process`);
    this.name = 'LockBusyError';
  }
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Create `path` only if nothing is there, holding `token`. False when it is taken. On Windows a lock file
 * another process is deleting at this moment refuses to open (EPERM/EACCES): that is taken too, for a moment.
 */
async function createExclusive(path: string, token: string): Promise<boolean> {
  let handle;
  try {
    handle = await open(path, 'wx');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') return false;
    if (process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY')) return false;
    throw err;
  }
  try {
    await handle.writeFile(token, 'utf-8');
    await handle.close();
    return true;
  } catch (err) {
    await handle.close().catch(() => undefined);
    await unlink(path).catch(() => undefined);
    throw err;
  }
}

/** What a file looked like: another file in its place, or the same file written or refreshed since, looks different. */
interface Look {
  readonly ino: number;
  readonly size: number;
  readonly mtimeMs: number;
}

/** The file at `path` now, or null when nothing is there. */
async function lookAt(path: string): Promise<Look | null> {
  try {
    const { ino, size, mtimeMs } = await stat(path);
    return { ino, size, mtimeMs };
  } catch {
    return null;
  }
}

const sameLook = (a: Look, b: Look): boolean => a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;

async function unlinkIfPresent(path: string): Promise<void> {
  await unlink(path).catch(() => undefined);
}

/** The most one step between two looks adds to how long a file stayed the same: a waiter that slept adds no more. */
const MAX_STEP_MS = 1_000;

/**
 * How long this waiter has seen a file stay the same, timed between its own looks on the monotonic clock. A holder
 * that runs refreshes its file every staleMs / 3, so one unchanged for staleMs has no holder that runs (it stopped
 * or froze), whatever its token's pid names now: the pid may be reused by another process. The wall clock is not
 * used here: it jumps forward when the machine wakes from sleep, before the holder's next refresh.
 */
class Stillness {
  private last: { look: Look; at: number } | null = null;
  private stillMs = 0;

  /** Note what the file looks like now; how long it has stayed so (0 when it is new, changed or gone). */
  see(look: Look | null): number {
    const at = performance.now();
    const last = this.last;
    this.stillMs = look !== null && last !== null && sameLook(look, last.look) ? this.stillMs + Math.min(at - last.at, MAX_STEP_MS) : 0;
    this.last = look === null ? null : { look, at };
    return this.stillMs;
  }
}

/** Whether the process whose token (`<pid> <random>`) is in the file runs on this machine. False without a token. */
async function holderRuns(path: string): Promise<boolean> {
  let content;
  try {
    content = await readFile(path, 'utf-8');
  } catch {
    return false;
  }
  const pid = content.match(/^(\d+) [0-9a-f]+$/u)?.[1];
  if (pid === undefined) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Whether a lock file (or `.break`) that looks like `look` was left by a process that stopped: this waiter has seen
 * it unchanged for staleMs, or it is older than staleMs and its holder does not run (a lock left an hour ago goes at
 * once, without the wait).
 */
async function leftBehind(path: string, look: Look, stillMs: number, staleMs: number): Promise<boolean> {
  if (stillMs >= staleMs) return true;
  return Date.now() - look.mtimeMs > staleMs && !(await holderRuns(path));
}

/** Remove the file at `path` only while it is still the one `look` described. True when nothing is there after. */
async function removeIfSame(path: string, look: Look): Promise<boolean> {
  const now = await lookAt(path);
  if (now === null) return true;
  if (!sameLook(now, look)) return false;
  await unlinkIfPresent(path);
  return true;
}

/** How long this waiter has seen the lock file and its `.break` stay the same, both from its first look. */
interface Watch {
  readonly lock: Stillness;
  readonly breaker: Stillness;
}

/**
 * Remove the lock file when it was left behind. Only a waiter holding the second lock (`<path>.break`) removes one,
 * and only the very file it judged (still the same look inside): a lock file is never replaced while it is there (a
 * new one is made only where none is), and no other waiter removes it meanwhile. A `.break` left by a waiter that
 * stopped mid-way is judged the same way and removed while it is the same file; it is watched from the first look
 * together with the lock, so a lock and a breaker both left behind clear within one wait.
 * True when the lock is gone (removed here, or released meanwhile).
 */
async function removeIfStale(path: string, token: string, timing: LockTiming, watch: Watch): Promise<boolean> {
  const breaker = `${path}.break`;
  const look = await lookAt(path);
  const stillMs = watch.lock.see(look);
  const breakerLook = await lookAt(breaker);
  const breakerStillMs = watch.breaker.see(breakerLook);
  if (look === null) return true;
  if (!(await leftBehind(path, look, stillMs, timing.staleMs))) return false;
  if (!(await createExclusive(breaker, token))) {
    if (breakerLook !== null && await leftBehind(breaker, breakerLook, breakerStillMs, timing.staleMs)) {
      await removeIfSame(breaker, breakerLook);
    }
    return false;
  }
  try {
    return await removeIfSame(path, look);
  } finally {
    await release(breaker, token);
  }
}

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

/** Remove the lock file only while it still holds this run's token (another run may have taken it over as stale). */
async function release(path: string, token: string): Promise<void> {
  try {
    if (await readFile(path, 'utf-8') === token) await unlink(path);
  } catch {
    // Gone already, or unreadable: a file left behind is removed as stale later.
  }
}

/**
 * Run `fn` while holding the lock file at `path` (an absolute path whose folder exists): one process at a time
 * per path on this machine. Waits for a holder, removes a stale lock, throws LockBusyError after waitMs.
 * The lock file is removed when `fn` settles, whether it returns or throws.
 */
export async function withFileLock<T>(path: string, fn: () => Promise<T>, timing: LockTiming = DEFAULT_LOCK_TIMING): Promise<T> {
  const token = `${process.pid} ${randomBytes(12).toString('hex')}`;
  const deadline = Date.now() + timing.waitMs;
  const watch: Watch = { lock: new Stillness(), breaker: new Stillness() };
  while (!(await createExclusive(path, token))) {
    const gone = await removeIfStale(path, token, timing, watch);
    if (Date.now() >= deadline) {
      // A stale lock removed just as the wait ran out leaves the path free: take it rather than give up.
      if (gone && await createExclusive(path, token)) break;
      throw new LockBusyError(path, timing);
    }
    await sleep(timing.pollMs);
  }
  const stopKeepingFresh = keepFresh(path, token, timing);
  try {
    return await fn();
  } finally {
    stopKeepingFresh();
    await release(path, token);
  }
}
