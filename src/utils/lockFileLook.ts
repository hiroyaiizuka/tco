import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';

/**
 * What is at a lock path (utils/fileLock.ts), looked at without following a link or stopping on a FIFO: nothing,
 * a token or the start of one, or something tco does not make there (a ForeignLockError).
 */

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

/** A token is at most this long: a pid of up to 10 digits, a space and 24 hex digits. */
const MAX_TOKEN_BYTES = 35;
const TOKEN_RE = /^([1-9][0-9]{0,9}) ([0-9a-f]{24})$/u;
/** The start of a token, as a reader may catch one its holder is still writing. */
const TOKEN_START_RE = /^(?:[1-9][0-9]{0,9}(?: [0-9a-f]{0,23})?)?$/u;
const MAX_PID = 2 ** 31 - 1;

export const errorCode = (err: unknown): string | undefined => (err as NodeJS.ErrnoException).code;

/** On Windows, a file another process is deleting, or has open, refuses to be opened, removed or replaced for a moment. */
export function isBusyOnWindows(err: unknown): boolean {
  const code = errorCode(err);
  return process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY');
}

/** What is at the lock path. `mark` tells a lock from any other that was, or comes to be, at the same path. */
export type Seen =
  | { readonly kind: 'none' } |
  { readonly kind: 'busy' } |
  { readonly kind: 'no-token'; readonly mark: string } |
  { readonly kind: 'token'; readonly mark: string; readonly pid: number; readonly random: string };

export type Token = Extract<Seen, { kind: 'token' }>;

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
export async function see(path: string): Promise<Seen> {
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
  let file: string;
  try {
    // Replaced since the lstat: judge what is open now.
    const now = await handle.stat({ bigint: true });
    file = `${now.ino}-${now.mtimeNs}`;
    const opened = foreignKind(now);
    if (opened !== null) throw new ForeignLockError(path, opened, true);
    const buffer = Buffer.alloc(MAX_TOKEN_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > MAX_TOKEN_BYTES) throw new ForeignLockError(path, 'a file larger than a tco lock', true);
    content = buffer.toString('utf8', 0, bytesRead);
  } finally {
    await handle.close().catch(() => undefined);
  }
  if (TOKEN_START_RE.test(content)) return { kind: 'no-token', mark: file };
  const match = content.match(TOKEN_RE);
  const pid = Number(match?.[1]);
  if (!match || pid > MAX_PID) throw new ForeignLockError(path, 'a file whose content is not a tco token', true);
  return { kind: 'token', mark: content, pid, random: match[2] };
}
