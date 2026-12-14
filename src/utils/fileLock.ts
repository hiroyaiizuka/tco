import { link, open, readFile, rename, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';

/** How long to wait for a lock another process holds, and when a lock file counts as left behind. */
export interface LockTiming {
  /** Give up after waiting this long for the holder. Longer than staleMs, so a lock left behind never stops a waiter. */
  readonly waitMs: number;
  /** A lock file older than this was left by a process that stopped; it is removed. A holder refreshes it every staleMs / 3. */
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
 * Remove the file at `path` when it is older than staleMs, judging the very file removed: it is first renamed to a
 * name of this run's own (only one process can take a given file), then looked at. A fresh one, made by another
 * process after this run looked, is put back where its holder expects it. True when a stale file was removed or
 * nothing was there.
 */
async function removeWhenStale(path: string, staleMs: number): Promise<boolean> {
  const taken = `${path}.${randomBytes(8).toString('hex')}.stale`;
  try {
    await rename(path, taken);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT';
  }
  const age = await ageOf(taken);
  if (age !== null && age <= staleMs) {
    await putBack(taken, path);
    return false;
  }
  await unlinkIfPresent(taken);
  return true;
}

/** Move `taken` back to `path`, never over a file made there meanwhile. */
async function putBack(taken: string, path: string): Promise<void> {
  try {
    await link(taken, path);
  } catch (err) {
    // A disk without hard links: write the same bytes there instead, still only if nothing is there.
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
      await writeFile(path, await readFile(taken), { flag: 'wx' }).catch(() => undefined);
    }
  }
  await unlinkIfPresent(taken);
}

/**
 * Remove the lock file when it is older than staleMs. Removing goes through a second lock (`<path>.break`), so
 * waiters that found the same old file remove it one at a time; each removal judges the file it took, so none
 * removes the new holder's lock. True when the lock is gone (removed here, or released meanwhile).
 */
async function removeIfStale(path: string, token: string, timing: LockTiming): Promise<boolean> {
  const age = await ageOf(path);
  if (age === null) return true;
  if (age <= timing.staleMs) return false;
  const breaker = `${path}.break`;
  if (!(await createExclusive(breaker, token))) {
    // Another waiter is removing it; a breaker as old as a stale lock was left by one that stopped mid-way.
    const breakerAge = await ageOf(breaker);
    if (breakerAge !== null && breakerAge > timing.staleMs) await removeWhenStale(breaker, timing.staleMs);
    return false;
  }
  try {
    return await removeWhenStale(path, timing.staleMs);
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
