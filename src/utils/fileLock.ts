import { constants } from 'node:fs';
import { lstat, open, unlink } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { dirname } from 'node:path';
import { performance } from 'node:perf_hooks';

/**
 * A lock file that one process on this machine holds at a time. The holder writes its token (`<pid> <random>`)
 * into a file it made with an exclusive create. A lock is never taken from a process that runs, however long it
 * holds it, this process included: a waiter removes one only when its holder's pid no longer runs here. Anything
 * at the path that is not a small regular file of one link holding a token is not changed or removed.
 */

/** How long to wait while the lock is held, and how often to look again meanwhile. */
export interface LockTiming {
  readonly waitMs: number;
  readonly pollMs: number;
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
 * Thrown at once when the lock path, or the breaker path of a dead lock, holds something tco does not make there.
 * It was not changed or removed; `opened` says whether it was opened to tell (a link, a folder or a FIFO seen as
 * such is not).
 */
export class ForeignLockError extends Error {
  constructor(readonly path: string, readonly what: string, readonly opened: boolean) {
    super(`${path} is ${what}`);
    this.name = 'ForeignLockError';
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

/** A token is at most this long: a pid of up to 10 digits, a space and 24 hex digits. */
const MAX_TOKEN_BYTES = 35;
const TOKEN_RE = /^([1-9][0-9]{0,9}) ([0-9a-f]{24})$/u;
/** The start of a token, as a reader may catch one its holder is still writing. */
const TOKEN_START_RE = /^(?:[1-9][0-9]{0,9}(?: [0-9a-f]{0,23})?)?$/u;
const MAX_PID = 2 ** 31 - 1;
/** How many times a file Windows keeps busy is tried again. */
const BUSY_TRIES = 50;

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

interface FileInfo {
  isSymbolicLink(): boolean;
  isDirectory(): boolean;
  isFile(): boolean;
  readonly nlink: number | bigint;
}

/** What makes `info` something tco does not make at a lock path, or null for a regular file of one link. */
function foreignKind(info: FileInfo): string | null {
  if (info.isSymbolicLink()) return 'a symbolic link';
  if (info.isDirectory()) return 'a folder';
  if (!info.isFile()) return 'a special file (a FIFO, socket or device)';
  // tco makes a lock with one exclusive create, so it has one name; another means another program linked it there.
  if (Number(info.nlink) > 1) return 'a file with more than one hard link';
  return null;
}

/**
 * Look at `path` without following a link or stopping on a FIFO: a regular file of one link and at most a token's
 * size is read; anything else, or a file whose content is not a token, is a ForeignLockError.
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
  if (what !== null) throw new ForeignLockError(path, what, false);
  if (info.size > MAX_TOKEN_BYTES) throw new ForeignLockError(path, 'a file larger than a tco lock', false);

  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return { kind: 'none' };
    if (errorCode(err) === 'ELOOP') throw new ForeignLockError(path, 'a symbolic link', false);
    if (isBusyOnWindows(err)) return { kind: 'busy' };
    throw err;
  }
  let content: string;
  try {
    // Replaced since the lstat: judge what is open now.
    const opened = foreignKind(await handle.stat());
    if (opened !== null) throw new ForeignLockError(path, opened, true);
    const buffer = Buffer.alloc(MAX_TOKEN_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > MAX_TOKEN_BYTES) throw new ForeignLockError(path, 'a file larger than a tco lock', true);
    content = buffer.toString('utf8', 0, bytesRead);
  } finally {
    await handle.close().catch(() => undefined);
  }
  if (TOKEN_START_RE.test(content)) return { kind: 'no-token' };
  const match = content.match(TOKEN_RE);
  const pid = Number(match?.[1]);
  if (!match || pid > MAX_PID) throw new ForeignLockError(path, 'a file whose content is not a tco token', true);
  return { kind: 'token', token: content, pid, random: match[2] };
}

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
 * content cannot be written, the file is removed only while the path still names the file made here.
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
 * Remove the file at `path` only while it holds `token`, read again right before each try: true once removed,
 * false when it no longer holds the token (or stayed busy on Windows). Something there that tco did not make:
 * ForeignLockError, and it stays.
 */
async function removeHolding(path: string, token: string, pollMs: number, sameFolder: SameFolder, held: boolean): Promise<boolean> {
  for (let tries = 1; ; tries += 1) {
    await ensureSameFolder(sameFolder, path, held);
    const now = await see(path);
    if (now.kind === 'busy') {
      if (tries >= BUSY_TRIES) return false;
      await sleep(pollMs);
      continue;
    }
    if (now.kind !== 'token' || now.token !== token) return false;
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

const breakerOf = (path: string, dead: Token): string => `${path}.${dead.random}.break`;

function holderOf(path: string, seen: Seen, alive: boolean): LockHolder {
  if (seen.kind === 'token') return { kind: 'process', pid: seen.pid, runs: alive, breaker: breakerOf(path, seen) };
  if (seen.kind === 'no-token') return { kind: 'no-token' };
  return seen.kind === 'busy' ? { kind: 'unopenable' } : { kind: 'changing' };
}

/**
 * Remove the lock `dead`, whose pid no longer runs. Only the waiter that makes `<path>.<random>.break` removes
 * it, and only while the lock still holds that token: the random part names that one lock, so no waiter removes
 * a lock made after it, and no other waiter removes it meanwhile. False when another waiter is at it (its breaker
 * is there); a breaker path holding something tco does not make is a ForeignLockError.
 */
async function removeDead(path: string, dead: Token, token: string, pollMs: number, sameFolder: SameFolder): Promise<boolean> {
  const breaker = breakerOf(path, dead);
  await ensureSameFolder(sameFolder, path, false);
  if (!(await createExclusive(breaker, token))) return (await see(breaker)).kind === 'none';
  try {
    await removeHolding(path, dead.token, pollMs, sameFolder, false);
    return true;
  } finally {
    // Gone, replaced or busy: not this run's breaker to remove. A moved folder stops the next try to take the lock.
    await removeHolding(breaker, token, pollMs, sameFolder, false).catch(() => undefined);
  }
}

/** Remove the lock file only while it holds this run's token; a moved folder is a FolderChangedError. */
async function release(path: string, token: string, pollMs: number, sameFolder: SameFolder): Promise<void> {
  try {
    await removeHolding(path, token, pollMs, sameFolder, true);
  } catch (err) {
    if (err instanceof FolderChangedError) throw err;
    // Replaced or busy: not this run's lock to remove. One left with this pid is removed once this process exits.
  }
}

const SAME_FOLDER: SameFolder = async () => true;

/**
 * Run `fn` while holding the lock file at `path` (an absolute path in a folder that exists). While another process
 * holds it, look again every pollMs; after waitMs, LockBusyError. A lock whose holder no longer runs on this
 * machine is removed and taken. Anything at the path that tco does not make there: ForeignLockError at once. Right
 * before each file it makes or removes, `sameFolder` is asked; when the folder changed, FolderChangedError.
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
  // Past waitMs, one more try when the lock was just released or removed: the path is free, take it.
  for (let lastTry = false; ;) {
    await ensureSameFolder(sameFolder, path, false);
    if (await createExclusive(path, token)) return;
    const waitedMs = performance.now() - started;
    if (lastTry) throw new LockBusyError(path, holder, waitedMs);
    const seen = await see(path);
    const alive = seen.kind !== 'token' || runs(seen.pid);
    const lookAgainNow = seen.kind === 'none' || (!alive && await removeDead(path, seen as Token, token, timing.pollMs, sameFolder));
    // The path was free, or this waiter removed the dead lock: if the next try fails, another took it meanwhile.
    holder = lookAgainNow ? { kind: 'changing' } : holderOf(path, seen, alive);
    if (waitedMs >= timing.waitMs) {
      if (!lookAgainNow) throw new LockBusyError(path, holder, waitedMs);
      lastTry = true;
    }
    if (!lookAgainNow) await sleep(timing.pollMs);
  }
}
