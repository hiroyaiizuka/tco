import { constants } from 'node:fs';
import { lstat, open, unlink } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';

/**
 * A lock file that one process on this machine holds at a time. The holder writes its token (`<pid> <random>`)
 * into a file it made with an exclusive create. A lock is never taken from a process that runs, however long it
 * holds it: a waiter removes one only when its holder's pid no longer runs here. Anything at the path that is not
 * a small regular file holding a token is not read, changed or removed.
 */

/** How long to wait while the lock is held, and how often to look again meanwhile. */
export interface LockTiming {
  readonly waitMs: number;
  readonly pollMs: number;
}

export const DEFAULT_LOCK_TIMING: LockTiming = { waitMs: 30_000, pollMs: 20 };

/**
 * What held the lock at the last look: a process (`runs` false when its pid is gone but a `breaker` file, of
 * another waiter removing the lock or of one killed while it did, keeps the lock from being removed); a file with
 * no whole token yet (made a moment ago and being written, or left by a process killed right after making it); a
 * file Windows would not let this process open (another program has it open, or a process is removing it); or
 * nothing that stayed (another process took or released it as this one looked).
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

/** Thrown at once when the lock path holds something tco does not make there; it was left as it is. */
export class ForeignLockError extends Error {
  constructor(readonly path: string, readonly what: string) {
    super(`${path} is ${what}`);
    this.name = 'ForeignLockError';
  }
}

/** A token is at most this long: a pid of up to 10 digits, a space and 24 hex digits. */
const MAX_TOKEN_BYTES = 35;
const TOKEN_RE = /^([1-9][0-9]{0,9}) ([0-9a-f]{24})$/u;
/** The start of a token, as a reader may catch one its holder is still writing. */
const TOKEN_START_RE = /^(?:[1-9][0-9]{0,9}(?: [0-9a-f]{0,23})?)?$/u;
const MAX_PID = 2 ** 31 - 1;

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const errorCode = (err: unknown): string | undefined => (err as NodeJS.ErrnoException).code;

/** On Windows, a file another process is deleting, or has open, refuses to be opened, removed or replaced for a moment. */
export function isBusyOnWindows(err: unknown): boolean {
  const code = errorCode(err);
  return process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY');
}

/** What is at the lock path. */
type Seen =
  | { readonly kind: 'none' } |
  { readonly kind: 'busy' } |
  { readonly kind: 'no-token' } |
  { readonly kind: 'token'; readonly token: string; readonly pid: number; readonly random: string };

type Token = Extract<Seen, { kind: 'token' }>;

function foreignKind(info: { isSymbolicLink(): boolean; isDirectory(): boolean; isFile(): boolean }): string | null {
  if (info.isSymbolicLink()) return 'a symbolic link';
  if (info.isDirectory()) return 'a folder';
  if (!info.isFile()) return 'a special file (a FIFO, socket or device)';
  return null;
}

/**
 * Look at the lock path without following a link or stopping on a FIFO: a regular file of at most a token's size
 * is read; anything else, or a file whose content is not a token, is a ForeignLockError.
 */
async function see(path: string): Promise<Seen> {
  let info;
  try {
    info = await lstat(path);
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return { kind: 'none' };
    if (isBusyOnWindows(err)) return { kind: 'busy' };
    throw err;
  }
  const what = foreignKind(info);
  if (what !== null) throw new ForeignLockError(path, what);
  if (info.size > MAX_TOKEN_BYTES) throw new ForeignLockError(path, 'a file tco did not make');

  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return { kind: 'none' };
    if (errorCode(err) === 'ELOOP') throw new ForeignLockError(path, 'a symbolic link');
    if (isBusyOnWindows(err)) return { kind: 'busy' };
    throw err;
  }
  let content: string;
  try {
    // Replaced since the lstat: judge what is open now.
    const opened = foreignKind(await handle.stat());
    if (opened !== null) throw new ForeignLockError(path, opened);
    const buffer = Buffer.alloc(MAX_TOKEN_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > MAX_TOKEN_BYTES) throw new ForeignLockError(path, 'a file tco did not make');
    content = buffer.toString('utf8', 0, bytesRead);
  } finally {
    await handle.close().catch(() => undefined);
  }
  if (TOKEN_START_RE.test(content)) return { kind: 'no-token' };
  const match = content.match(TOKEN_RE);
  const pid = Number(match?.[1]);
  if (!match || pid > MAX_PID) throw new ForeignLockError(path, 'a file tco did not make');
  return { kind: 'token', token: content, pid, random: match[2] };
}

/** The tokens of the locks this process holds now. */
const heldHere = new Set<string>();

/**
 * Whether the holder of `seen` runs. Another pid: whether it names a process on this machine (only "no such
 * process", ESRCH, says no; EPERM is a process too). This process's own pid: only while it holds that very token,
 * since a token it does not hold was left by an earlier process the system gave the same pid.
 */
function holderRuns(seen: Token): boolean {
  return seen.pid === process.pid ? heldHere.has(seen.token) : runs(seen.pid);
}

function runs(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return errorCode(err) !== 'ESRCH';
  }
}

/**
 * Make `path` with `content` only if nothing is there. False when something is. On Windows a file being deleted
 * refuses to open (EPERM, EACCES, EBUSY) while it is still there: that is taken too, for a moment. With nothing
 * there the refusal is the folder's (no right to write in it): that is thrown, after one more try.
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
  try {
    await handle.writeFile(content, 'utf-8');
    await handle.close();
    return true;
  } catch (err) {
    await handle.close().catch(() => undefined);
    await unlink(path).catch(() => undefined);
    throw err;
  }
}

/** Remove a file this run may remove; on Windows one busy for a moment is tried again a few times. */
async function remove(path: string, pollMs: number): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await unlink(path);
      return;
    } catch (err) {
      if (errorCode(err) === 'ENOENT') return;
      if (!isBusyOnWindows(err) || attempt >= 50) throw err;
      await sleep(pollMs);
    }
  }
}

const breakerOf = (path: string, dead: Token): string => `${path}.${dead.random}.break`;

function holderOf(path: string, seen: Seen, alive: boolean): LockHolder {
  if (seen.kind === 'token') return { kind: 'process', pid: seen.pid, runs: alive, breaker: breakerOf(path, seen) };
  if (seen.kind === 'no-token') return { kind: 'no-token' };
  return seen.kind === 'busy' ? { kind: 'unopenable' } : { kind: 'changing' };
}

/**
 * Remove the lock `dead`, whose pid no longer runs. Only the waiter that makes `<path>.<random>.break` removes
 * it, and only while the lock still holds that token: the random part names that one lock, so no waiter removes
 * a lock made after it, and no other waiter removes it meanwhile. False when another waiter is at it.
 */
async function removeDead(path: string, dead: Token, token: string, pollMs: number): Promise<boolean> {
  const breaker = breakerOf(path, dead);
  if (!(await createExclusive(breaker, token))) return false;
  try {
    const now = await see(path);
    if (now.kind === 'token' && now.token === dead.token) await remove(path, pollMs);
    return true;
  } finally {
    await remove(breaker, pollMs);
  }
}

/** Remove the lock file only while it holds this run's token. */
async function release(path: string, token: string, pollMs: number): Promise<void> {
  try {
    const now = await see(path);
    if (now.kind === 'token' && now.token === token) await remove(path, pollMs);
  } catch {
    // Gone, replaced or busy: not this run's lock to remove. One left with this pid goes once this process exits.
  }
}

/**
 * Run `fn` while holding the lock file at `path` (an absolute path in a folder that exists). While another process
 * holds it, look again every pollMs; after waitMs, LockBusyError. A lock whose holder no longer runs on this
 * machine is removed and taken. Anything at the path that is not a lock tco made: ForeignLockError at once.
 * The lock file is removed when `fn` settles, whether it returns or throws.
 */
export async function withFileLock<T>(path: string, fn: () => Promise<T>, timing: LockTiming = DEFAULT_LOCK_TIMING): Promise<T> {
  const token = `${process.pid} ${randomBytes(12).toString('hex')}`;
  // Counted as held from before the file is made, so no other lock of this process takes it for a dead one.
  heldHere.add(token);
  try {
    await take(path, token, timing);
    try {
      return await fn();
    } finally {
      await release(path, token, timing.pollMs);
    }
  } finally {
    heldHere.delete(token);
  }
}

async function take(path: string, token: string, timing: LockTiming): Promise<void> {
  const started = performance.now();
  let holder: LockHolder = { kind: 'changing' };
  // Past waitMs, one more try when the lock was just released or removed: the path is free, take it.
  for (let lastTry = false; !(await createExclusive(path, token));) {
    const waitedMs = performance.now() - started;
    if (lastTry) throw new LockBusyError(path, holder, waitedMs);
    const seen = await see(path);
    const alive = seen.kind !== 'token' || holderRuns(seen);
    const lookAgainNow = seen.kind === 'none' || (!alive && await removeDead(path, seen as Token, token, timing.pollMs));
    // The path was free, or this waiter removed the dead lock: if the next try fails, another took it meanwhile.
    holder = lookAgainNow ? { kind: 'changing' } : holderOf(path, seen, alive);
    if (waitedMs >= timing.waitMs) {
      if (!lookAgainNow) throw new LockBusyError(path, holder, waitedMs);
      lastTry = true;
    }
    if (!lookAgainNow) await sleep(timing.pollMs);
  }
}
