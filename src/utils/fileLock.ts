import { lstat, open, readFile, stat, unlink, utimes } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';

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

/** Whether nothing is at `path`: no file, not even one being deleted (on Windows that refuses to be looked at). */
async function isAbsent(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

/**
 * Create `path` only if nothing is there, holding `token`. False when it is taken. On Windows a lock file
 * another process is deleting at this moment refuses to open (EPERM/EACCES/EBUSY) and is still there: that is
 * taken too, for a moment. With nothing there, the refusal is the folder's (no right to write in it): that is
 * thrown, after one more try in case the file being deleted went in between.
 */
async function createExclusive(path: string, token: string, again = false): Promise<boolean> {
  let handle;
  try {
    handle = await open(path, 'wx');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') return false;
    if (isBusyOnWindows(err)) {
      if (!(await isAbsent(path))) return false;
      if (!again) return createExclusive(path, token, true);
    }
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

/** On Windows, a file another process has open or is deleting refuses for a moment. */
function isBusyOnWindows(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException).code;
  return process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY');
}

/** The most one step between two looks counts (less when staleMs / 3 is less): longer than a slow disk takes for a look. */
const MAX_STEP_MS = 5_000;

/**
 * The time a waiter spends awake, step by step between its looks on the monotonic clock, each step counted up to
 * `maxStepMs`. Neither the wait nor how long a file stayed the same counts a sleep of the machine: the wall clock
 * jumps forward on waking (as the monotonic clock does on some systems), before the holder, asleep too, refreshes.
 * With `maxStepMs` at most staleMs / 3, a waiter that woke with the holder counts less than staleMs before the
 * holder's next refresh (every staleMs / 3).
 */
class AwakeClock {
  private last = performance.now();

  constructor(private readonly maxStepMs: number) {}

  /** The time since the last step, counted up to maxStepMs. */
  step(): number {
    const at = performance.now();
    const stepMs = Math.min(at - this.last, this.maxStepMs);
    this.last = at;
    return stepMs;
  }
}

/**
 * How long this waiter has seen a file stay the same. A holder that runs refreshes its file every staleMs / 3, so
 * one unchanged for staleMs has no holder that runs (it stopped or froze), whatever its token's pid names now: the
 * pid may be reused by another process.
 */
class Stillness {
  private last: Look | null = null;
  private stillMs = 0;

  /** Note what the file looks like now, `stepMs` after the last look; how long it has stayed so (0 when new, changed or gone). */
  see(look: Look | null, stepMs: number): number {
    this.stillMs = look !== null && this.last !== null && sameLook(look, this.last) ? this.stillMs + stepMs : 0;
    this.last = look;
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

/**
 * Remove the file at `path` only while it is still the one `look` described. True when nothing is there after;
 * false while it is there (another file, or busy on Windows for a moment). A refusal to remove it (no right to
 * write in the folder) is thrown, not waited out as a lock another tco holds.
 */
async function removeIfSame(path: string, look: Look): Promise<boolean> {
  const now = await lookAt(path);
  if (now === null) return true;
  if (!sameLook(now, look)) return false;
  try {
    await unlink(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return true;
    if (isBusyOnWindows(err)) return false;
    throw err;
  }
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
 * new one is made only where none is), and no other waiter removes it meanwhile. Only a holder paused past staleMs
 * that wakes between that look and the removal, and releases, lets a new lock be made there and removed (a holder
 * that wakes to find its lock taken writes nothing: HeldLock). A `.break` left by a waiter that
 * stopped mid-way is judged the same way and removed while it is the same file; it is watched from the first look
 * together with the lock, so a lock and a breaker both left behind clear within one wait.
 * True when the lock is gone (removed here, or released meanwhile).
 */
async function removeIfStale(path: string, token: string, timing: LockTiming, watch: Watch, stepMs: number): Promise<boolean> {
  const breaker = `${path}.break`;
  const look = await lookAt(path);
  const stillMs = watch.lock.see(look, stepMs);
  const breakerLook = await lookAt(breaker);
  const breakerStillMs = watch.breaker.see(breakerLook, stepMs);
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
 * per path on this machine. Waits for a holder, removes a stale lock, throws LockBusyError after waitMs awake.
 * The lock file is removed when `fn` settles, whether it returns or throws.
 */
export async function withFileLock<T>(path: string, fn: (lock: HeldLock) => Promise<T>, timing: LockTiming = DEFAULT_LOCK_TIMING): Promise<T> {
  const token = `${process.pid} ${randomBytes(12).toString('hex')}`;
  const clock = new AwakeClock(Math.min(MAX_STEP_MS, timing.staleMs / 3));
  const watch: Watch = { lock: new Stillness(), breaker: new Stillness() };
  let waitedMs = 0;
  while (!(await createExclusive(path, token))) {
    const stepMs = clock.step();
    waitedMs += stepMs;
    const gone = await removeIfStale(path, token, timing, watch, stepMs);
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
