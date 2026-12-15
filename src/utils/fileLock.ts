import { lstat, open, unlink } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { dirname } from 'node:path';
import { performance } from 'node:perf_hooks';
import { errorCode, isBusyOnWindows, see, type Seen, type Token } from './lockFileLook.js';

export { ForeignLockError } from './lockFileLook.js';

/**
 * A lock file that one process on this machine holds at a time. The holder writes its token (`<pid> <random>`)
 * into a file it made with an exclusive create. Without `staleMs`, a lock is never taken from a process that runs,
 * however long it holds it, this process included: a waiter removes one only when its holder's pid no longer runs
 * here. Anything at the path that is not a small regular file of one link holding a token is not changed or removed.
 */

/** How long to wait while the lock is held, and how often to look again meanwhile. */
export interface LockTiming {
  readonly waitMs: number;
  readonly pollMs: number;
  /**
   * Also remove a lock this waiter saw unchanged for that long, whatever its token says: one with no whole token, one
   * whose pid runs (it may be another machine's, brought by a sync), one another waiter was killed at removing. Only
   * for an `fn` that stays safe when two run at once, as a holder may just be that slow. Unset: never.
   */
  readonly staleMs?: number;
}

export const DEFAULT_LOCK_TIMING: LockTiming = { waitMs: 30_000, pollMs: 20 };

/**
 * Whether the lock's folder is still the one it was when the lock was asked for (VaultService.withLockIn: the
 * same folder, inside the vault). Asked right before each file the lock makes or removes.
 */
export type SameFolder = () => Promise<boolean>;

/**
 * What held the lock at the last look: a process (`runs` false when its pid is gone but a `breaker` file, of
 * another waiter removing the lock or of one killed while it did, keeps the lock from being removed); a file with
 * no whole token; a file Windows would not let this process open; or nothing that stayed from one look to the next.
 */
export type LockHolder =
  | { readonly kind: 'process'; readonly pid: number; readonly runs: boolean; readonly breaker: string } |
  { readonly kind: 'no-token' } |
  { readonly kind: 'unopenable' } |
  { readonly kind: 'changing' };

/** Thrown after waitMs while the lock is held. */
export class LockBusyError extends Error {
  constructor(readonly lockPath: string, readonly holder: LockHolder, readonly waitedMs: number) {
    super(`${lockPath} is held by another process`);
    this.name = 'LockBusyError';
  }
}

/**
 * Thrown when the lock's folder is no longer the folder it was (moved, removed or replaced by a link): no file was
 * made or removed in it after that. `held`: this run held the lock, so its `fn` had run.
 */
export class FolderChangedError extends Error {
  constructor(readonly folder: string, readonly held: boolean) {
    super(`${folder} is no longer the folder the lock was asked for in`);
    this.name = 'FolderChangedError';
  }
}

/** How many times a file Windows keeps busy is tried again. */
const BUSY_TRIES = 50;

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Whether `pid` names a process on this machine: only "no such process" (ESRCH) says no; EPERM is a process too.
 * This process's own pid runs: a token with it that this run does not hold was left by an earlier process the
 * system gave the same pid, or is another lock of this process, and either way it is not taken.
 */
function runs(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return errorCode(err) !== 'ESRCH';
  }
}

async function ensureSameFolder(sameFolder: SameFolder, path: string, held: boolean): Promise<void> {
  if (!(await sameFolder())) throw new FolderChangedError(dirname(path), held);
}

/**
 * Make `path` with `content` only if nothing is there. False when something is. On Windows a file being deleted
 * refuses to open (EPERM, EACCES, EBUSY) while it is still there: that is taken too, for a moment. With nothing
 * there the refusal is the folder's (no right to write in it): that is thrown, after one more try. When the
 * content cannot be written, the file is removed once the path is seen to still name the file made here; as in
 * `removeMarked`, one that takes its place right then is removed instead.
 */
async function createExclusive(path: string, content: string, again = false): Promise<boolean> {
  let handle;
  try {
    handle = await open(path, 'wx');
  } catch (err) {
    if (errorCode(err) === 'EEXIST') return false;
    if (!isBusyOnWindows(err)) throw err;
    try {
      await lstat(path);
      return false;
    } catch (lookErr) {
      if (errorCode(lookErr) !== 'ENOENT') return false;
    }
    if (again) throw err;
    return createExclusive(path, content, true);
  }
  let made;
  try {
    made = await handle.stat({ bigint: true });
    // Read again before it is removed: under a umask that takes that right away, no tco could remove it. Where the
    // right cannot be had, the file stays behind.
    if ((made.mode & 0o400n) === 0n) await handle.chmod(Number(made.mode & 0o777n) | 0o400).catch(() => undefined);
    await handle.writeFile(content, 'utf-8');
    await handle.close();
    return true;
  } catch (err) {
    await handle.close().catch(() => undefined);
    if (made) {
      const now = await lstat(path, { bigint: true }).catch(() => null);
      if (now && now.dev === made.dev && now.ino === made.ino) await unlink(path).catch(() => undefined);
    }
    throw err;
  }
}

/**
 * Remove the file at `path` only while it is the one with this `mark` (a lock's token is its mark), looked at again
 * right before each try: true once removed, false when it is another by now (or stayed busy on Windows). Something
 * there that tco did not make: ForeignLockError, and it stays. The look and the removal are two steps: where another
 * tco may take the lock of one that runs (`staleMs`), a lock that takes this one's place in between is removed instead.
 */
async function removeMarked(path: string, mark: string, pollMs: number, sameFolder: SameFolder, held: boolean): Promise<boolean> {
  for (let tries = 1; ; tries += 1) {
    await ensureSameFolder(sameFolder, path, held);
    const now = await see(path);
    if (now.kind === 'busy') {
      if (tries >= BUSY_TRIES) return false;
      await sleep(pollMs);
      continue;
    }
    if (now.kind === 'none' || now.mark !== mark) return false;
    try {
      await unlink(path);
      return true;
    } catch (err) {
      if (errorCode(err) === 'ENOENT') return false;
      if (!isBusyOnWindows(err) || tries >= BUSY_TRIES) throw err;
      await sleep(pollMs);
    }
  }
}

/** A lock file a waiter can look at. */
type Left = Extract<Seen, { mark: string }>;

const breakerOf = (path: string, left: Left): string => `${path}.${left.kind === 'token' ? left.random : left.mark}.break`;

function holderOf(path: string, seen: Seen, alive: boolean): LockHolder {
  if (seen.kind === 'token') return { kind: 'process', pid: seen.pid, runs: alive, breaker: breakerOf(path, seen) };
  if (seen.kind === 'no-token') return { kind: 'no-token' };
  return seen.kind === 'busy' ? { kind: 'unopenable' } : { kind: 'changing' };
}

/**
 * Remove the lock `left`, whose pid no longer runs or which is stale. Only the waiter that makes
 * `<path>.<random>.break` removes it, once it sees that the lock is still that one: the random part (the mark of a
 * lock with no token) names that one lock, so other waiters leave it alone while the breaker is there. That does not
 * keep a lock made after it safe: the holder of a stale one may still run and let go, and another tco take the lock,
 * between the look and the removal (`removeMarked`). False when another waiter is at it (its breaker is there); a
 * breaker path holding something tco does not make is a ForeignLockError.
 */
async function removeLeft(path: string, left: Left, token: string, pollMs: number, sameFolder: SameFolder): Promise<boolean> {
  const breaker = breakerOf(path, left);
  await ensureSameFolder(sameFolder, path, false);
  if (!(await createExclusive(breaker, token))) return (await see(breaker)).kind === 'none';
  try {
    await removeMarked(path, left.mark, pollMs, sameFolder, false);
    return true;
  } finally {
    // Gone, replaced or busy: not this run's breaker to remove. A moved folder stops the next try to take the lock.
    await removeMarked(breaker, token, pollMs, sameFolder, false).catch(() => undefined);
  }
}

/** The lock and its breaker as a waiter last saw them, and since when they have been these two. */
interface Watched {
  marks: string;
  since: number;
}

/**
 * Remove a lock that stayed the same for `staleMs` while this waiter looked, with the breaker that stayed beside it
 * if there is one (its maker was killed, or Windows keeps it). False before that, or when another waiter is at it.
 * Only this process's own clock is asked: a file time may be another machine's.
 */
async function removeStale(
  path: string, left: Left, watched: Watched, token: string, timing: LockTiming, sameFolder: SameFolder,
): Promise<boolean> {
  if (timing.staleMs === undefined) return false;
  const breaker = await see(breakerOf(path, left));
  const breakerMark = 'mark' in breaker ? breaker.mark : undefined;
  const marks = `${left.mark} ${breakerMark}`;
  const now = performance.now();
  if (watched.marks !== marks) Object.assign(watched, { marks, since: now });
  if (now - watched.since < timing.staleMs) return false;
  if (breakerMark !== undefined) await removeMarked(breakerOf(path, left), breakerMark, timing.pollMs, sameFolder, false);
  return removeLeft(path, left, token, timing.pollMs, sameFolder);
}

/** Remove the lock file once it is seen to hold this run's token (`removeMarked`); a moved folder is a FolderChangedError. */
async function release(path: string, token: string, pollMs: number, sameFolder: SameFolder): Promise<void> {
  try {
    await removeMarked(path, token, pollMs, sameFolder, true);
  } catch (err) {
    if (err instanceof FolderChangedError) throw err;
    // Replaced or busy: not this run's lock to remove. One left with this pid is removed once this process exits.
  }
}

const SAME_FOLDER: SameFolder = async () => true;

/**
 * Run `fn` while holding the lock file at `path` (an absolute path in a folder that exists). While another process
 * holds it, look again every pollMs; after waitMs, LockBusyError. A lock whose holder no longer runs on this
 * machine is removed and taken, and so is a stale one when `timing` has a `staleMs`. Anything at the path that tco
 * does not make there: ForeignLockError at once. Before each try to make or remove a file, `sameFolder` is asked;
 * when the folder changed, FolderChangedError. Not asked again within a try: the one more open on Windows after a
 * busy refusal with nothing there, and the removal of a lock just made that could not be written (once the path is
 * seen to still be the file made, by dev and ino).
 * The lock file is removed when `fn` settles, whether it returns or throws.
 */
export async function withFileLock<T>(
  path: string,
  fn: () => Promise<T>,
  timing: LockTiming = DEFAULT_LOCK_TIMING,
  sameFolder: SameFolder = SAME_FOLDER,
): Promise<T> {
  const token = `${process.pid} ${randomBytes(12).toString('hex')}`;
  await take(path, token, timing, sameFolder);
  let result: T;
  try {
    result = await fn();
  } catch (err) {
    await release(path, token, timing.pollMs, sameFolder).catch(() => undefined);
    throw err;
  }
  await release(path, token, timing.pollMs, sameFolder);
  return result;
}

async function take(path: string, token: string, timing: LockTiming, sameFolder: SameFolder): Promise<void> {
  const started = performance.now();
  let holder: LockHolder = { kind: 'changing' };
  const watched: Watched = { marks: '', since: started };
  // Past waitMs, one more try when the lock was just released or removed: the path is free, take it.
  for (let lastTry = false; ;) {
    await ensureSameFolder(sameFolder, path, false);
    if (await createExclusive(path, token)) return;
    const waitedMs = performance.now() - started;
    if (lastTry) throw new LockBusyError(path, holder, waitedMs);
    const seen = await see(path);
    const alive = seen.kind !== 'token' || runs(seen.pid);
    const lookAgainNow = seen.kind === 'none' ||
      (!alive && await removeLeft(path, seen as Token, token, timing.pollMs, sameFolder)) ||
      ('mark' in seen && await removeStale(path, seen, watched, token, timing, sameFolder));
    // The path was free, or this waiter removed the dead or stale lock: if the next try fails, another took it meanwhile.
    holder = lookAgainNow ? { kind: 'changing' } : holderOf(path, seen, alive);
    if (waitedMs >= timing.waitMs) {
      if (!lookAgainNow) throw new LockBusyError(path, holder, waitedMs);
      lastTry = true;
    }
    if (!lookAgainNow) await sleep(timing.pollMs);
  }
}
