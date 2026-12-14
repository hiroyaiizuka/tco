import { link, open, readFile, stat, unlink, utimes } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';

/** How long to wait for a lock another process holds, and when a lock file counts as left behind. */
export interface LockTiming {
  /** Give up after waiting this long for the holder. Longer than staleMs, so a lock left behind never stops a waiter. */
  readonly waitMs: number;
  /** A lock file older than this, whose holder is not running, was left by a process that stopped; it is removed. A holder refreshes it every staleMs / 3. */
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

/** How old the file is by its mtime, or null when it is gone. */
async function ageOf(path: string): Promise<number | null> {
  try {
    return Date.now() - (await stat(path)).mtimeMs;
  } catch {
    return null;
  }
}

async function unlinkIfPresent(path: string): Promise<void> {
  await unlink(path).catch(() => undefined);
}

/**
 * Whether the process whose token (`<pid> <random>`) is in the file still runs on this machine. Its lock is then
 * not stale however old the mtime looks: the wall clock jumps forward when the machine wakes from sleep, before the
 * holder's next refresh. A pid reused by another process keeps a lock that was left behind until the wait runs
 * out (conflict, nothing written); a file without a token, or with a pid of another machine's, is judged by age.
 */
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

/** A lock file (or `.break`) left by a process that stopped: older than staleMs, and its holder is not running. */
async function leftBehind(path: string, age: number | null, staleMs: number): Promise<boolean> {
  return age !== null && age > staleMs && !(await holderRuns(path));
}

/** Whether `path` is still the file `seen` described (the same inode, not written since). */
async function isSameFile(path: string, seen: { ino: number; mtimeMs: number }): Promise<boolean> {
  try {
    const now = await stat(path);
    return now.ino === seen.ino && now.mtimeMs === seen.mtimeMs;
  } catch {
    return false;
  }
}

/**
 * Remove a `.break` left by a waiter that stopped while removing a stale lock. The path is never left empty for a
 * moment: a second name (a hard link) shows which file is there now, and only the same stale file is removed, so a
 * breaker another waiter has made since it was seen stays.
 */
async function removeStaleBreaker(breaker: string, staleMs: number): Promise<void> {
  let seen;
  try {
    seen = await stat(breaker);
  } catch {
    return;
  }
  if (!(await leftBehind(breaker, Date.now() - seen.mtimeMs, staleMs))) return;
  const aside = `${breaker}.${randomBytes(8).toString('hex')}`;
  try {
    await link(breaker, aside);
  } catch (err) {
    // A disk without hard links: look again right before removing, the most this disk allows.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT' && await isSameFile(breaker, seen)) await unlinkIfPresent(breaker);
    return;
  }
  try {
    if (await isSameFile(aside, seen)) await unlinkIfPresent(breaker);
  } finally {
    await unlinkIfPresent(aside);
  }
}

/**
 * Remove the lock file when it is older than staleMs. Only a waiter holding the second lock (`<path>.break`) removes
 * one, and it looks at the age again inside: a lock file is never replaced while it is there (a new one is made only
 * where none is), and no other waiter removes it meanwhile, so the file looked at is the file removed.
 * True when the lock is gone (removed here, or released meanwhile).
 */
async function removeIfStale(path: string, token: string, timing: LockTiming): Promise<boolean> {
  const age = await ageOf(path);
  if (age === null) return true;
  if (!(await leftBehind(path, age, timing.staleMs))) return false;
  const breaker = `${path}.break`;
  if (!(await createExclusive(breaker, token))) {
    // Another waiter is removing it; a breaker as old as a stale lock was left by one that stopped mid-way.
    await removeStaleBreaker(breaker, timing.staleMs);
    return false;
  }
  try {
    const again = await ageOf(path);
    if (again === null) return true;
    if (!(await leftBehind(path, again, timing.staleMs))) return false;
    await unlinkIfPresent(path);
    return true;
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
 * Keep a held lock younger than staleMs for as long as the holder runs, so a slow holder (a large vault, a slow
 * disk) is not taken for one that stopped. Only a process that stopped, or froze, lets its lock grow stale.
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
  while (!(await createExclusive(path, token))) {
    const gone = await removeIfStale(path, token, timing);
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
