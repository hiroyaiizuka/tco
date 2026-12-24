import { access, appendFile, readFile, writeFile, readdir, stat, mkdir, rename, rmdir, chmod, unlink, link, lstat, open, utimes } from 'node:fs/promises';
import { constants, existsSync, readdirSync, realpathSync, statSync, type BigIntStats, type Stats } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { basename, dirname, isAbsolute, join, relative, resolve as pathResolve, sep } from 'node:path';
import { canWriteFile, canWriteInPlace, nearestExistingAncestor, permissionDenied } from '../utils/writable.js';
import { FolderChangedError, withFileLock, type LockTiming } from '../utils/fileLock.js';
import { pinFolder } from '../utils/folderIdentity.js';
import type { FolderState } from './folderNames.js';
import { TcoError } from '../utils/tcoError.js';
import { isMissing, UnreadableError } from '../utils/unreadable.js';

/** Snapshot of a file read from the vault, used for CAS optimistic-lock writes. */
export interface VaultFileSnapshot {
  content: string;
  mtimeMs: number;
  sha256: string;
}

/** How much of a note readFrontmatterText reads first: more than the frontmatter of a run log holds. */
const FRONTMATTER_READ_BYTES = 16 * 1024;
const FRONTMATTER_END = '\n---';
const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

/** A note, and the version of it a command read. */
export interface NoteRead {
  filePath: string;
  read: VaultFileSnapshot;
}

/** SHA-256 hex digest of UTF-8 text. */
export function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf-8').digest('hex');
}

/** What `--json` adds to the failure of a command whose note another writer changed meanwhile. */
export const NOTE_CHANGED = { reason: 'note_changed' };

/** The note is not the version tco read any more, or not there, so tco did not write it. Says nothing of what else a command wrote. */
export function noteChanged(vaultRelativePath: string): TcoError {
  return new TcoError('conflict', `${vaultRelativePath} was changed, moved or removed while tco was updating it, so tco did not write it. ` +
    'Look at the note as it is now before you run the command again.', { details: NOTE_CHANGED });
}

export function isNoteChanged(err: unknown): boolean {
  return err instanceof TcoError && err.details === NOTE_CHANGED;
}

/** The file is not as `expected` any more: another version, or one where none (`null`) was. */
export function changedOnDisk(vaultRelativePath: string, expected: VaultFileSnapshot | null): TcoError {
  if (expected !== null) return noteChanged(vaultRelativePath);
  return new TcoError('conflict', `${vaultRelativePath} changed on disk while tco was updating it; retry the command.`);
}

/** A hidden sibling of `absPath` for writing it whole before it takes the target's place. */
export function tempPathFor(absPath: string): string {
  return join(dirname(absPath), `.${basename(absPath)}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`);
}

/**
 * Give the temp file the birth time of the note it will replace. APFS and HFS+ move a file's birth time back with an
 * mtime set before it; Node has no way to do this on Linux or Windows. A disk that refuses it still gets the write.
 */
async function carryBirthTime(tmpPath: string, { birthtimeMs }: Stats): Promise<void> {
  if (process.platform !== 'darwin') return;
  const written = await stat(tmpPath).catch(() => undefined);
  if (!written || birthtimeMs <= 0 || birthtimeMs > written.mtimeMs) return;
  // Node 18 and 22 drop what is below a microsecond, and a whole one can fall just short of itself: pass its middle.
  const setMtime = (millis: number): Promise<void> =>
    utimes(tmpPath, written.atimeMs / 1000, (Math.floor(millis * 1000) + 0.5) / 1e6);
  try {
    await setMtime(birthtimeMs);
  } catch {
    if ((await stat(tmpPath)).mtimeMs >= written.mtimeMs) return;
  }
  // A failure here fails the write: with the old mtime, Obsidian and writeFileIfUnchanged could miss the change.
  await setMtime(written.mtimeMs);
}

/**
 * The path the disk keeps for `absPath` (native realpath: symlinks followed, the stored letter case on a
 * case-insensitive disk), or null when nothing is there.
 */
function realPathOrNull(absPath: string): string | null {
  try {
    return realpathSync.native(absPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw err;
  }
}

/**
 * `folder` (a vault path) is there, or may be, but tco could not look at or list it (permissions, I/O: anything
 * but "not there"), so a lookup that must see every note cannot take it for an empty or a missing folder.
 */
const unlistable = (folder: string, reason: unknown): UnreadableError =>
  new UnreadableError(`tco could not list ${folder} (${(reason as Error).message})`, 'Make the folder readable and run the command again.');

/**
 * Whether a link may stand for files a listing keeps: one to a folder, or to a file whose link name it keeps (a
 * note). One to nothing, or to another file (an image), does not; one whose target tco cannot stat may. Only the
 * target's kind is looked at (stat), wherever it is: its content is never read or written.
 */
async function mayLeadToKept(absPath: string, keptName: boolean): Promise<boolean> {
  try {
    const target = await stat(absPath);
    return target.isDirectory() || (target.isFile() && keptName);
  } catch (err) {
    return !isMissing(err);
  }
}

/** How to list a folder: also its sub folders (the default), and whether what a listing passes over throws. */
export interface ListOptions {
  recursive?: boolean;
  /**
   * Every note must be seen (tco add's lookup): an UnreadableError for a folder that is there but cannot be looked
   * at, resolved or listed, and for a link to a folder or a kept file, which tco does not list through (Obsidian
   * may), instead of passing over them.
   */
  strict?: boolean;
}

/** The device and inode of a file, which tell it from any other that is at its path later. */
type FileIdentity = Pick<BigIntStats, 'dev' | 'ino'>;

/** The temp file keeps its identity and mtime when renamed over the note. */
async function replacementId(path: string): Promise<string | null> {
  const { dev, ino, mtimeNs } = await stat(path, { bigint: true });
  return ino ? sha256Hex(`${dev}:${ino}:${mtimeNs}`) : null;
}

/**
 * Write `absPath` only if it does not exist; a write that fails partway leaves no file behind. Returns which file it
 * wrote, as its open handle has it (not its path, where another may be by now); undefined where there is none to be had.
 */
async function writeExclusive(absPath: string, content: string): Promise<FileIdentity | undefined> {
  const handle = await open(absPath, 'wx');
  try {
    await handle.writeFile(content, 'utf-8');
    const made = await handle.stat({ bigint: true }).catch(() => undefined);
    await handle.close();
    return made;
  } catch (err) {
    await handle.close().catch(() => undefined);
    await unlink(absPath).catch(() => undefined);
    throw err;
  }
}

/**
 * VaultService - File system abstraction for Obsidian Vault access.
 * All paths are vault-relative (forward-slash separated).
 */
export class VaultService {
  /** Whether writes are only planned (PlannedVaultService), so that none replaces anything. */
  readonly planned: boolean = false;
  /** The files createFile made, by absolute path, for removeMadeFile. */
  private readonly made = new Map<string, FileIdentity>();
  private readonly vaultPath: string;
  private readonly vaultRealPath: string;
  private readonly enforceRealpathBoundary: boolean;

  constructor(vaultPath: string) {
    // Always absolutize to avoid comparison mismatch with path.resolve() output
    this.vaultPath = pathResolve(vaultPath);
    this.enforceRealpathBoundary = existsSync(this.vaultPath);
    this.vaultRealPath = this.enforceRealpathBoundary
      ? realpathSync(this.vaultPath)
      : this.vaultPath;
  }

  /** Resolve a vault-relative path to absolute path */
  resolve(vaultRelativePath: string): string {
    // Normalize to OS path
    const normalized = vaultRelativePath.replace(/\//g, sep);
    const resolved = pathResolve(this.vaultPath, normalized);
    // Check directory boundary via path.relative to avoid prefix-based false positives.
    const rel = relative(this.vaultPath, resolved);
    const isOutside = rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel);
    if (isOutside) {
      throw new TcoError('invalid_argument', `Path traversal detected: "${vaultRelativePath}" resolves outside vault`);
    }
    if (this.enforceRealpathBoundary) {
      const nearestExisting = nearestExistingAncestor(resolved);
      const nearestRealPath = realpathSync(nearestExisting);
      const realRel = relative(this.vaultRealPath, nearestRealPath);
      const realOutside = realRel === '..' || realRel.startsWith(`..${sep}`) || isAbsolute(realRel);
      if (realOutside) {
        throw new TcoError('invalid_argument', `Path traversal detected: "${vaultRelativePath}" resolves outside vault`);
      }
    }
    return resolved;
  }

  /**
   * resolve, for a folder a lookup that must see every note looks at (`strict`): a path tco cannot resolve (an I/O
   * error from realpath) is a folder it could not look at, named by its vault path.
   */
  protected resolveFolder(vaultRelativeDir: string, strict: boolean): string {
    try {
      return this.resolve(vaultRelativeDir);
    } catch (err) {
      if (!strict || err instanceof TcoError) throw err;
      throw unlistable(vaultRelativeDir, err);
    }
  }

  /** Vault folder name (matches Obsidian's window.app.vault.getName()). */
  getVaultName(): string {
    return basename(this.vaultPath);
  }

  /** Convert absolute path to vault-relative path (forward slash) */
  toVaultRelative(absolutePath: string): string {
    return relative(this.vaultPath, absolutePath).replace(/\\/g, '/');
  }

  /** Read file content as string */
  async readFile(vaultRelativePath: string): Promise<string> {
    return readFile(this.resolve(vaultRelativePath), 'utf-8');
  }

  /** A private retry file must never direct a write to a linked note. */
  async readRetryFile(path: string): Promise<VaultFileSnapshot | null> {
    const info = await lstat(this.resolve(path)).catch((err: unknown) => {
      if (isMissing(err)) return null;
      throw err;
    });
    if (!info) return null;
    if (!info.isFile() || info.nlink !== 1) throw new TcoError('conflict', `Expected a regular file at ${path}.`);
    return this.readFileWithSnapshot(path);
  }

  async isReplacement(path: string, id: string): Promise<boolean> {
    return await replacementId(this.resolve(path)) === id;
  }

  /**
   * Read a regular file as text, or null when what is there is of another kind (a folder, a FIFO, a socket): its kind
   * is looked at before it is opened, and again on the handle, opened without waiting on a FIFO. Where it leads is
   * checked once, by resolve, as for readFile.
   */
  async readRegularFile(vaultRelativePath: string): Promise<string | null> {
    const absPath = this.resolve(vaultRelativePath);
    if (!(await stat(absPath)).isFile()) return null;
    const handle = await open(absPath, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    try {
      return (await handle.stat()).isFile() ? await handle.readFile('utf-8') : null;
    } finally {
      await handle.close();
    }
  }

  /**
   * The start of a note, with its whole frontmatter: FrontmatterService reads the same from it as from the note, which
   * a run log's transcript can make half a megabyte. The frontmatter ends (grayMatter.ts) at the first line but the
   * first that begins with `---`; a note without one among its first bytes is read whole, unless it does not open
   * with `---` (after a BOM): then it has no frontmatter for gray-matter nor readFrontMatter, and this gives ''.
   */
  async readFrontmatterText(vaultRelativePath: string): Promise<string> {
    const file = await open(this.resolve(vaultRelativePath), 'r');
    try {
      const head = Buffer.alloc(FRONTMATTER_READ_BYTES);
      const { bytesRead } = await file.read(head, 0, head.length, 0);
      const start = head.subarray(0, 3).equals(UTF8_BOM) ? UTF8_BOM.length : 0;
      if (bytesRead < start + 3 || head.toString('latin1', start, start + 3) !== '---') return '';
      const end = head.subarray(0, bytesRead).indexOf(FRONTMATTER_END);
      if (end !== -1) return head.toString('utf-8', 0, end + FRONTMATTER_END.length);
    } finally {
      await file.close();
    }
    return this.readFile(vaultRelativePath);
  }

  /** Read a file's bytes, which readFile gives as text with U+FFFD for any that are not UTF-8. */
  async readFileBytes(vaultRelativePath: string): Promise<Buffer> {
    return readFile(this.resolve(vaultRelativePath));
  }

  /**
   * Read file content together with its mtimeMs and SHA-256 hash so a later
   * writeFileIfUnchanged can detect concurrent edits or deletions.
   */
  async readFileWithSnapshot(vaultRelativePath: string): Promise<VaultFileSnapshot> {
    const absPath = this.resolve(vaultRelativePath);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const before = await stat(absPath);
      const content = await readFile(absPath, 'utf-8');
      const after = await stat(absPath);
      if (before.mtimeMs === after.mtimeMs && before.size === after.size) {
        return { content, mtimeMs: after.mtimeMs, sha256: sha256Hex(content) };
      }
    }
    const content = await readFile(absPath, 'utf-8');
    const after = await stat(absPath);
    return { content, mtimeMs: after.mtimeMs, sha256: sha256Hex(content) };
  }

  /** The note's text, read once, as of the modification time it had before: what is written meanwhile is another version. */
  async readNote(vaultRelativePath: string): Promise<VaultFileSnapshot> {
    const absPath = this.resolve(vaultRelativePath);
    // NaN where there is none to be had: it equals no time, itself included, so the check before a write refuses the note.
    const mtimeMs = await stat(absPath).then(info => info.mtimeMs, () => NaN);
    const content = await readFile(absPath, 'utf-8');
    return { content, mtimeMs, sha256: sha256Hex(content) };
  }

  /**
   * Create a file that is not there yet, whole or not at all: the content goes
   * to a temp file that is then hard-linked to the target, which fails if
   * anything already sits there. Where link() fails otherwise (exFAT, network
   * and synced folders have no hard links) it falls back to an exclusive write
   * of the target, still never replacing a file, and removes what it wrote if
   * that write fails partway. Returns false, touching nothing, when another
   * writer created the file first.
   */
  async createFile(vaultRelativePath: string, content: string): Promise<boolean> {
    const absPath = this.resolve(vaultRelativePath);
    await this.ensureDir(absPath);
    const tmpPath = tempPathFor(absPath);
    try {
      let made = await writeExclusive(tmpPath, content);
      try {
        await link(tmpPath, absPath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw err;
        made = await writeExclusive(absPath, content);
      }
      if (made) this.made.set(absPath, made);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw err;
    } finally {
      await unlink(tmpPath).catch(() => undefined);
    }
  }

  /**
   * Run `fn` holding the lock file `lockName` in the folder `vaultRelativeDir` (utils/fileLock.ts), one tco at a
   * time on this machine; the folder is made first, as createFile makes it. Only the folder goes through the
   * boundary check: the lock file comes and goes while others wait, and is never followed when it is a link.
   * Right before each file the lock makes or removes, the folder must still be the one it was here (its real path,
   * and its device and inode where the OS gives them) and inside the vault: a folder moved, removed or replaced by a
   * link while this tco waited is a FolderChangedError, with nothing made or removed in its place.
   */
  async withLockIn<T>(vaultRelativeDir: string, lockName: string, fn: () => Promise<T>, timing?: LockTiming): Promise<T> {
    const absDir = this.resolve(vaultRelativeDir);
    await mkdir(absDir, { recursive: true });
    const lockPath = join(absDir, lockName);
    const sameFolder = await pinFolder(this.vaultPath, absDir);
    if (sameFolder === null) throw new FolderChangedError(absDir, false);
    return withFileLock(lockPath, fn, timing, sameFolder);
  }

  /**
   * Write file content atomically: write a sibling temp file, then rename it
   * over the target, so a concurrent reader (Obsidian) never sees half a file.
   */
  async writeFile(vaultRelativePath: string, content: string): Promise<void> {
    const absPath = this.resolve(vaultRelativePath);
    await this.ensureDir(absPath);
    // Behave as the in-place write did: write through a symlink, keep the file's mode,
    // and fail on a read-only file (EACCES; EPERM on Windows) where rename alone would replace it.
    const targetPath = existsSync(absPath) ? realpathSync(absPath) : absPath;
    let existing: Stats | undefined;
    if (existsSync(targetPath)) {
      await access(targetPath, constants.W_OK);
      existing = await stat(targetPath);
    }
    const tmpPath = tempPathFor(targetPath);
    try {
      await writeFile(tmpPath, content, { encoding: 'utf-8', flag: 'wx' });
      if (existing) {
        await chmod(tmpPath, existing.mode & 0o7777);
        await carryBirthTime(tmpPath, existing);
      }
      await rename(tmpPath, targetPath);
    } catch (err) {
      await unlink(tmpPath).catch(() => undefined);
      throw err;
    }
  }

  /**
   * Atomically overwrite an existing file only if both its mtimeMs and SHA-256
   * still match `expected`. Throws `TcoError('conflict', ...)` if the file was
   * modified or deleted since the snapshot was taken. `null` expects no file (a
   * link to nothing is none, as in writeFile): one there by now is the same conflict.
   * The same text as read is checked too, but not written: the file keeps its modification time.
   * Returns the version that is there then, to write over or take back later.
   */
  async writeFileIfUnchanged(
    vaultRelativePath: string,
    content: string,
    expected: (VaultFileSnapshot & { beforeReplace?: (id: string | null) => Promise<void> }) | null,
  ): Promise<VaultFileSnapshot> {
    if (content === expected?.content) {
      await this.assertUnchanged(vaultRelativePath, expected);
      return expected;
    }
    const absPath = this.resolve(vaultRelativePath);
    let targetPath = absPath;
    let existing: Stats | undefined;
    try {
      if (expected === null) await this.ensureDir(absPath);
      else targetPath = realpathSync(absPath);
      existing = await this.statAsExpected(vaultRelativePath, targetPath, expected);
      if (existing) await access(targetPath, constants.W_OK);
    } catch (err) {
      if (expected !== null && isMissing(err)) throw noteChanged(vaultRelativePath);
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw changedOnDisk(vaultRelativePath, expected);
      throw err;
    }

    const tmpPath = tempPathFor(targetPath);
    try {
      await writeFile(tmpPath, content, { encoding: 'utf-8', flag: 'wx' });
      if (existing) {
        await chmod(tmpPath, existing.mode & 0o7777);
        await carryBirthTime(tmpPath, existing);
      }
      // The rename keeps the time; NaN, as in readNote, where there is none to be had.
      const mtimeMs = await stat(tmpPath).then(info => info.mtimeMs, () => NaN);
      // Persist the identity before the last comparison, never between that comparison and rename.
      if (expected?.beforeReplace) await expected.beforeReplace(await replacementId(tmpPath));
      await this.statAsExpected(vaultRelativePath, targetPath, expected);
      // The folder or the note may be a link, which can lead elsewhere by now.
      if (expected !== null && realpathSync(absPath) !== targetPath) throw noteChanged(vaultRelativePath);
      await rename(tmpPath, targetPath);
      return { content, mtimeMs, sha256: sha256Hex(content) };
    } catch (err) {
      await unlink(tmpPath).catch(() => undefined);
      if (expected !== null && isMissing(err) && !(existsSync(absPath) && existsSync(targetPath))) throw noteChanged(vaultRelativePath);
      throw err;
    }
  }

  /** Fail, as writeFileIfUnchanged would, on a file that is not the version `expected` any more. Writes nothing. */
  async assertUnchanged(vaultRelativePath: string, expected: VaultFileSnapshot | null): Promise<void> {
    await this.statAsExpected(vaultRelativePath, this.resolve(vaultRelativePath), expected);
  }

  /** The stat of the file that is there, as expected; undefined when none is, as expected. */
  private async statAsExpected(vaultRelativePath: string, targetPath: string, expected: VaultFileSnapshot | null): Promise<Stats | undefined> {
    if (expected === null) {
      if (existsSync(targetPath)) throw changedOnDisk(vaultRelativePath, expected);
      return undefined;
    }
    let currentStat;
    let currentContent: string;
    try {
      currentStat = await stat(targetPath);
      currentContent = await readFile(targetPath, 'utf-8');
    } catch (err) {
      if (isMissing(err)) throw noteChanged(vaultRelativePath);
      throw err;
    }
    if (currentStat.mtimeMs !== expected.mtimeMs || sha256Hex(currentContent) !== expected.sha256) {
      throw changedOnDisk(vaultRelativePath, expected);
    }
    return currentStat;
  }

  /** Notify the board on an existing month only. Never replace the plugin's concurrent save. */
  async appendMonthNotification(vaultRelativePath: string, valid: () => Promise<boolean>): Promise<boolean> {
    const resolve = (): string => this.resolve(vaultRelativePath);
    try {
      const target = realpathSync(resolve());
      const flags = constants.O_RDWR | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
      const handle = await open(target, flags);
      try {
        const opened = await handle.stat({ bigint: true });
        // An in-place append would also change a backup hard-linked to this month.
        if (!opened.isFile() || !opened.ino || opened.nlink !== 1n) return false;
        const stillHere = async (): Promise<boolean> => {
          const current = await stat(resolve(), { bigint: true });
          return current.dev === opened.dev && current.ino === opened.ino && current.nlink === 1n;
        };
        // The path may have changed since the first read, or point elsewhere by the time we append.
        if (!await valid() || !await stillHere()) return false;
        await handle.appendFile('\n');
        return await stillHere();
      } finally {
        await handle.close();
      }
    } catch (err) {
      if (isMissing(err)) return false;
      throw err;
    }
  }

  /**
   * Append to a file, creating it and its folder when missing. Only ever adds
   * bytes at the end, so lines another writer already put there stay as they are.
   */
  async appendFile(vaultRelativePath: string, content: string): Promise<void> {
    const absPath = this.resolve(vaultRelativePath);
    await mkdir(dirname(absPath), { recursive: true });
    await appendFile(absPath, content, 'utf-8');
  }

  /** Check if file exists */
  fileExists(vaultRelativePath: string): boolean {
    return existsSync(this.resolve(vaultRelativePath));
  }

  /**
   * Whether two vault paths name one file on disk, read only, after resolve's vault boundary check: the same path, or
   * two spellings of an existing file that reach the same real path (a symlinked folder; another letter case on a
   * case-insensitive disk).
   */
  isSameFile(a: string, b: string): boolean {
    if (this.resolve(a) === this.resolve(b)) return true;
    const realA = this.realPath(a);
    return realA !== null && realA === this.realPath(b);
  }

  /** The absolute path of the file a vault path reaches now, however the path is spelled; null when nothing is there. */
  realPath(vaultRelativePath: string): string | null {
    return realPathOrNull(this.resolve(vaultRelativePath));
  }

  /**
   * Whether a folder exists inside the vault and holds at least one non-hidden
   * entry (matching Obsidian's TFolder.children, which skips dotfiles like .DS_Store).
   * A folder tco cannot look at is missing, and one it cannot list is empty, unless `strict`: then either is an
   * UnreadableError, and only "not there" (ENOENT, ENOTDIR) is a missing folder.
   */
  getFolderState(vaultRelativeDir: string, { strict = false }: { strict?: boolean } = {}): FolderState {
    const absDir = this.resolveFolder(vaultRelativeDir, strict);
    let info;
    try {
      info = statSync(absDir);
    } catch (err) {
      if (strict && !isMissing(err)) throw unlistable(vaultRelativeDir, err);
      return { exists: false, filled: false };
    }
    if (!info.isDirectory()) return { exists: false, filled: false };
    try {
      const entries = readdirSync(absDir);
      return { exists: true, filled: entries.some(name => !name.startsWith('.')) };
    } catch (err) {
      if (!strict) return { exists: true, filled: false };
      if (isMissing(err)) return { exists: false, filled: false };
      throw unlistable(vaultRelativeDir, err);
    }
  }

  /** Whether writeFile could write this file, at the target of a symlink as writeFile does (utils/writable.ts). Writes nothing. */
  async canWrite(vaultRelativePath: string): Promise<boolean> {
    const absPath = this.resolve(vaultRelativePath);
    return canWriteFile(existsSync(absPath) ? realpathSync(absPath) : absPath);
  }

  /** Fail, as writeFile would, on a file it could not write. Writes nothing. */
  async assertWritable(vaultRelativePath: string): Promise<void> {
    if (!(await this.canWrite(vaultRelativePath))) throw permissionDenied(this.resolve(vaultRelativePath));
  }

  /** Whether appendFile could add to this file, which it does in place. Writes nothing. */
  async canAppend(vaultRelativePath: string): Promise<boolean> {
    return canWriteInPlace(this.resolve(vaultRelativePath));
  }

  /**
   * List all .md files in a directory (recursive, unless `recursive: false`: only those right in it). A folder
   * that is not there has none; one that cannot be looked at has none too, and links are passed over, unless `strict`.
   */
  async listMarkdownFiles(vaultRelativeDir: string, { recursive = true, strict = false }: ListOptions = {}): Promise<string[]> {
    return this.walkFiles(vaultRelativeDir, recursive, name => name.endsWith('.md'), strict);
  }

  /**
   * List every file in a directory and its sub folders (only the directory's own with `recursive: false`), of any kind
   * (a link can point at a PDF or an image), skipping dot entries as listMarkdownFiles does.
   */
  async listFiles(vaultRelativeDir: string, { recursive = true }: Pick<ListOptions, 'recursive'> = {}): Promise<string[]> {
    return this.walkFiles(vaultRelativeDir, recursive, () => true);
  }

  private async walkFiles(vaultRelativeDir: string, recursive: boolean, keep: (name: string) => boolean, strict = false): Promise<string[]> {
    const absDir = this.resolveFolder(vaultRelativeDir, strict);
    let info;
    try {
      info = statSync(absDir);
    } catch (err) {
      if (strict && !isMissing(err)) throw unlistable(vaultRelativeDir, err);
      return [];
    }
    if (!info.isDirectory()) return [];
    const baseRelativeDir = vaultRelativeDir.replace(/\\/g, '/').replace(/\/+$/, '');
    const result: string[] = [];

    const walk = async (currentAbsDir: string, currentRelativeDir: string): Promise<void> => {
      let entries;
      try {
        entries = await readdir(currentAbsDir, { withFileTypes: true });
      } catch (err) {
        if (!strict) throw err;
        // Removed since it was seen: no notes in it.
        if (isMissing(err)) return;
        throw unlistable(currentRelativeDir, err);
      }

      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const childAbsPath = join(currentAbsDir, entry.name);
        const childRelativePath = currentRelativeDir ? `${currentRelativeDir}/${entry.name}` : entry.name;
        if (strict && entry.isSymbolicLink()) {
          if (!(await mayLeadToKept(childAbsPath, keep(entry.name)))) continue;
          throw new UnreadableError(`${childRelativePath} is a link, which tco does not follow and Obsidian may`,
            `Put the note or folder itself there, or move the link out of ${baseRelativeDir}, and run the command again.`);
        }

        if (entry.isDirectory()) {
          if (recursive) await walk(childAbsPath, childRelativePath);
          continue;
        }

        if (entry.isFile() && keep(entry.name)) {
          result.push(childRelativePath);
        }
      }
    };

    await walk(absDir, baseRelativeDir);
    return result;
  }

  /**
   * List all readable .md files under a directory without failing the whole walk on
   * unreadable subdirectories; returns both found files and skipped unreadable folders.
   */
  async listMarkdownFilesPartial(
    vaultRelativeDir: string,
  ): Promise<{ files: string[]; unreadableDirs: string[] }> {
    const absDir = this.resolve(vaultRelativeDir);
    const baseRelativeDir = vaultRelativeDir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    let info;
    try {
      info = await stat(absDir);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return { files: [], unreadableDirs: [] };
      return { files: [], unreadableDirs: [baseRelativeDir] };
    }
    if (!info.isDirectory()) return { files: [], unreadableDirs: [] };
    const files: string[] = [];
    const unreadableDirs: string[] = [];

    const walk = async (currentAbsDir: string, currentRelativeDir: string): Promise<void> => {
      let entries;
      try {
        entries = await readdir(currentAbsDir, { withFileTypes: true });
      } catch {
        unreadableDirs.push(currentRelativeDir);
        return;
      }

      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const childAbsPath = join(currentAbsDir, entry.name);
        const childRelativePath = currentRelativeDir ? `${currentRelativeDir}/${entry.name}` : entry.name;

        if (entry.isDirectory()) {
          await walk(childAbsPath, childRelativePath);
          continue;
        }

        if (entry.isFile() && entry.name.endsWith('.md')) {
          files.push(childRelativePath);
        }
      }
    };

    await walk(absDir, baseRelativeDir);
    return { files, unreadableDirs };
  }

  /**
   * The file's `birthtimeMs` (0 where the file system keeps none), which Obsidian's adapter.stat rounds and reports as
   * `ctime`: the time the plugin takes a task's day from when it has no target_date. Throws when tco cannot stat the file.
   */
  async birthtimeMs(vaultRelativePath: string): Promise<number> {
    return (await stat(this.resolve(vaultRelativePath))).birthtimeMs;
  }

  /** The names of the folders directly inside a directory; none when it does not exist. */
  async listFolders(vaultRelativeDir: string): Promise<string[]> {
    const absDir = this.resolve(vaultRelativeDir);
    if (!existsSync(absDir)) return [];
    return (await readdir(absDir, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name);
  }

  /**
   * What is right inside a folder, dot entries too, each by its name as the disk spells it and whether it is a folder
   * (a link counts as what it leads to, as Obsidian's adapter.list sees it); null when nothing is there or it is no folder.
   */
  async listEntries(vaultRelativeDir: string): Promise<Array<{ name: string; folder: boolean }> | null> {
    const absDir = this.resolve(vaultRelativeDir);
    let entries;
    try {
      entries = await readdir(absDir, { withFileTypes: true });
    } catch (err) {
      if (isMissing(err)) return null;
      throw err;
    }
    return Promise.all(entries.map(async entry => ({
      name: entry.name,
      folder: entry.isDirectory() ||
        (entry.isSymbolicLink() && await stat(join(absDir, entry.name)).then(info => info.isDirectory(), () => false)),
    })));
  }

  /** Ensure parent directory exists */
  async ensureDir(absoluteOrRelativePath: string): Promise<void> {
    const absPath = absoluteOrRelativePath.startsWith('/')
      ? absoluteOrRelativePath
      : this.resolve(absoluteOrRelativePath);
    const dir = absPath.includes('.') && !absPath.endsWith('/')
      ? join(absPath, '..')
      : absPath;
    await mkdir(dir, { recursive: true });
  }

  /**
   * The folders on the way to `vaultRelativeDir` that are not there yet, top
   * first. A file in the way is an error, as in the plugin's ensureFolder.
   */
  protected missingFolders(vaultRelativeDir: string): string[] {
    const parts = this.toVaultRelative(this.resolve(vaultRelativeDir)).split('/').filter(Boolean);
    const missing: string[] = [];
    for (let depth = 1; depth <= parts.length; depth += 1) {
      const folder = parts.slice(0, depth).join('/');
      if (this.getFolderState(folder).exists) continue;
      if (this.fileExists(folder)) {
        const err: NodeJS.ErrnoException = new Error(`ENOTDIR: not a directory, mkdir '${this.resolve(folder)}'`);
        err.code = 'ENOTDIR';
        throw err;
      }
      missing.push(folder);
    }
    return missing;
  }

  /**
   * Ensure a vault-relative directory exists, making one folder at a time.
   * Each folder this call makes is added to `made` (top first) as soon as it
   * is made, so a caller undoing a failed command has them even when a deeper
   * one fails; one another writer made meanwhile is not. Returns `made`.
   */
  async ensureVaultDir(vaultRelativeDir: string, made: string[] = []): Promise<string[]> {
    for (const folder of this.missingFolders(vaultRelativeDir)) {
      try {
        await mkdir(this.resolve(folder));
        made.push(folder);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST' || !this.getFolderState(folder).exists) throw err;
      }
    }
    return made;
  }

  /** Permanently delete a file inside the vault (idempotent: ignores ENOENT). */
  async deleteFile(vaultRelativePath: string): Promise<void> {
    const absPath = this.resolve(vaultRelativePath);
    try {
      await unlink(absPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw err;
    }
  }

  /**
   * Removes a file this run made (to undo a command that failed partway), only while it is as made: that file, not a
   * link to one, with `content`. Another at its path, or one that cannot be told (an inode of 0), stays and throws.
   */
  async removeMadeFile(vaultRelativePath: string, content: string): Promise<void> {
    const absPath = this.resolve(vaultRelativePath);
    const made = this.made.get(absPath);
    const isAsWritten = (await readFile(absPath)).equals(Buffer.from(content, 'utf-8'));
    const now = await lstat(absPath, { bigint: true });
    if (!isAsWritten || !made?.ino || now.ino !== made.ino || now.dev !== made.dev) throw noteChanged(vaultRelativePath);
    await unlink(absPath);
  }

  /** Removes a folder this run made, only while it is empty. */
  async removeMadeFolder(vaultRelativeDir: string): Promise<void> {
    await rmdir(this.resolve(vaultRelativeDir));
  }

  /** Move file to .trash/ directory; with `expected`, only while it is that version (assertUnchanged). */
  async moveToTrash(vaultRelativePath: string, expected?: VaultFileSnapshot): Promise<string> {
    const fileName = vaultRelativePath.split('/').pop()!;
    const trashDir = this.resolve('.trash');
    await mkdir(trashDir, { recursive: true });
    const trashPath = this.getAvailableTrashPath(fileName);
    if (expected) await this.assertUnchanged(vaultRelativePath, expected);
    try {
      await this.moveFile(vaultRelativePath, trashPath);
    } catch (err) {
      if (expected && isMissing(err) && !this.fileExists(vaultRelativePath)) throw noteChanged(vaultRelativePath);
      throw err;
    }
    return trashPath;
  }

  /** Restore a trashed file back to its vault-relative path */
  async restoreFromTrash(trashRelativePath: string, vaultRelativePath: string): Promise<void> {
    await this.moveFile(trashRelativePath, vaultRelativePath);
  }

  /** Get file stats */
  async stat(vaultRelativePath: string): Promise<{ ctime: number; mtime: number; size: number }> {
    const s = await stat(this.resolve(vaultRelativePath));
    return { ctime: s.ctimeMs, mtime: s.mtimeMs, size: s.size };
  }

  private async moveFile(fromVaultRelativePath: string, toVaultRelativePath: string): Promise<void> {
    const absSource = this.resolve(fromVaultRelativePath);
    const absDest = this.resolve(toVaultRelativePath);
    await mkdir(dirname(absDest), { recursive: true });
    await rename(absSource, absDest);
  }

  /** Whether `.trash/<name>` is taken. A plain existsSync: an entry that links out of the vault is taken, not an error. */
  protected isTrashNameTaken(name: string): boolean {
    return existsSync(join(this.resolve('.trash'), name));
  }

  /** `.trash/<name>`, or `<name>-1`, `-2`... when taken. */
  protected getAvailableTrashPath(fileName: string): string {
    const extIndex = fileName.lastIndexOf('.');
    const hasExtension = extIndex > 0;
    const baseName = hasExtension ? fileName.slice(0, extIndex) : fileName;
    const extension = hasExtension ? fileName.slice(extIndex) : '';

    let candidate = fileName;
    let suffix = 1;
    while (this.isTrashNameTaken(candidate)) {
      candidate = `${baseName}-${suffix}${extension}`;
      suffix += 1;
    }
    return `.trash/${candidate}`;
  }
}
