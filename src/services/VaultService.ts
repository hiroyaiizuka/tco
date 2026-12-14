import { access, appendFile, readFile, writeFile, readdir, stat, mkdir, rename, rmdir, chmod, unlink, link, open } from 'node:fs/promises';
import { constants, existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { basename, dirname, isAbsolute, join, relative, resolve as pathResolve, sep } from 'node:path';
import { canWriteFile, canWriteInPlace, nearestExistingAncestor } from '../utils/writable.js';
import { FolderChangedError, withFileLock, type LockTiming } from '../utils/fileLock.js';
import type { FolderState } from './folderNames.js';
import { TcoError } from '../utils/tcoError.js';

/** Snapshot of a file read from the vault, used for CAS optimistic-lock writes. */
export interface VaultFileSnapshot {
  content: string;
  mtimeMs: number;
  sha256: string;
}

/** SHA-256 hex digest of UTF-8 text. */
export function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf-8').digest('hex');
}

function casConflict(vaultRelativePath: string): TcoError {
  return new TcoError('conflict', `${vaultRelativePath} changed on disk while tco was updating it; retry the command.`);
}

/** A hidden sibling of `absPath` for writing it whole before it takes the target's place. */
function tempPathFor(absPath: string): string {
  return join(dirname(absPath), `.${basename(absPath)}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`);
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

/** A missing folder (or a file in the way of one): what a listing takes for no notes. */
const isMissing = (err: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '');

/**
 * A listing that must see every note (tco add's lookup) could not look at or list `folder` (a vault path), which is
 * there: permissions or I/O, anything but "not there".
 */
export class UnlistableFolderError extends Error {
  constructor(readonly folder: string, readonly reason: unknown) {
    super(`${folder} could not be listed: ${(reason as Error).message}`);
    this.name = 'UnlistableFolderError';
  }
}

/** How to list a folder: also its sub folders (the default), and whether a folder that cannot be listed throws. */
export interface ListOptions {
  recursive?: boolean;
  /** UnlistableFolderError for a folder that is there but cannot be looked at or listed, instead of no files. */
  strict?: boolean;
}

/** A folder as the disk has it: the real path, and the device and inode (0 where the file system gives none). */
interface FolderIdentity {
  real: string;
  dev: bigint;
  ino: bigint;
}

const sameIdentity = (a: FolderIdentity, b: FolderIdentity | null): boolean =>
  b !== null && a.real === b.real && a.dev === b.dev && a.ino === b.ino;

/** Whether `path` is outside the folder `root` (both absolute). */
function outside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

/** Write `absPath` only if it does not exist; a write that fails partway leaves no file behind. */
async function writeExclusive(absPath: string, content: string): Promise<void> {
  const handle = await open(absPath, 'wx');
  try {
    await handle.writeFile(content, 'utf-8');
    await handle.close();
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
      await writeFile(tmpPath, content, { encoding: 'utf-8', flag: 'wx' });
      try {
        await link(tmpPath, absPath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw err;
        await writeExclusive(absPath, content);
      }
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
    const pinned = await this.folderIdentity(absDir);
    if (pinned === null) throw new FolderChangedError(absDir, false);
    const sameFolder = async (): Promise<boolean> => sameIdentity(pinned, await this.folderIdentity(absDir));
    return withFileLock(lockPath, fn, timing, sameFolder);
  }

  /** The folder at `absDir` as the disk has it, or null when it is not a folder inside the vault or cannot be looked at. */
  private async folderIdentity(absDir: string): Promise<FolderIdentity | null> {
    try {
      const real = realpathSync(absDir);
      if (outside(realpathSync(this.vaultPath), real)) return null;
      const info = await stat(absDir, { bigint: true });
      return info.isDirectory() ? { real, dev: info.dev, ino: info.ino } : null;
    } catch {
      return null;
    }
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
    let existingMode: number | undefined;
    if (existsSync(targetPath)) {
      await access(targetPath, constants.W_OK);
      existingMode = (await stat(targetPath)).mode & 0o7777;
    }
    const tmpPath = tempPathFor(targetPath);
    try {
      await writeFile(tmpPath, content, { encoding: 'utf-8', flag: 'wx' });
      if (existingMode !== undefined) await chmod(tmpPath, existingMode);
      await rename(tmpPath, targetPath);
    } catch (err) {
      await unlink(tmpPath).catch(() => undefined);
      throw err;
    }
  }

  /**
   * Atomically overwrite an existing file only if both its mtimeMs and SHA-256
   * still match `expected`. Throws `TcoError('conflict', ...)` if the file was
   * modified or deleted since the snapshot was taken.
   */
  async writeFileIfUnchanged(
    vaultRelativePath: string,
    content: string,
    expected: VaultFileSnapshot,
  ): Promise<void> {
    const absPath = this.resolve(vaultRelativePath);
    let targetPath: string;
    try {
      targetPath = realpathSync(absPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw casConflict(vaultRelativePath);
      throw err;
    }

    const assertMatches = async (): Promise<number> => {
      let currentStat;
      let currentContent: string;
      try {
        currentStat = await stat(targetPath);
        currentContent = await readFile(targetPath, 'utf-8');
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw casConflict(vaultRelativePath);
        throw err;
      }
      if (currentStat.mtimeMs !== expected.mtimeMs || sha256Hex(currentContent) !== expected.sha256) {
        throw casConflict(vaultRelativePath);
      }
      return currentStat.mode & 0o7777;
    };

    const existingMode = await assertMatches();
    await access(targetPath, constants.W_OK);

    const tmpPath = tempPathFor(targetPath);
    try {
      await writeFile(tmpPath, content, { encoding: 'utf-8', flag: 'wx' });
      await chmod(tmpPath, existingMode);
      await assertMatches();
      await rename(tmpPath, targetPath);
    } catch (err) {
      await unlink(tmpPath).catch(() => undefined);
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
    const absA = this.resolve(a);
    const absB = this.resolve(b);
    if (absA === absB) return true;
    const realA = realPathOrNull(absA);
    return realA !== null && realA === realPathOrNull(absB);
  }

  /**
   * Whether a folder exists inside the vault and holds at least one non-hidden
   * entry (matching Obsidian's TFolder.children, which skips dotfiles like .DS_Store).
   */
  getFolderState(vaultRelativeDir: string): FolderState {
    const absDir = this.resolve(vaultRelativeDir);
    let info;
    try {
      info = statSync(absDir);
    } catch {
      return { exists: false, filled: false };
    }
    if (!info.isDirectory()) return { exists: false, filled: false };
    try {
      const entries = readdirSync(absDir);
      return { exists: true, filled: entries.some(name => !name.startsWith('.')) };
    } catch {
      return { exists: true, filled: false };
    }
  }

  /** Whether writeFile could write this file, at the target of a symlink as writeFile does (utils/writable.ts). Writes nothing. */
  async canWrite(vaultRelativePath: string): Promise<boolean> {
    const absPath = this.resolve(vaultRelativePath);
    return canWriteFile(existsSync(absPath) ? realpathSync(absPath) : absPath);
  }

  /** Whether appendFile could add to this file, which it does in place. Writes nothing. */
  async canAppend(vaultRelativePath: string): Promise<boolean> {
    return canWriteInPlace(this.resolve(vaultRelativePath));
  }

  /**
   * List all .md files in a directory (recursive, unless `recursive: false`: only those right in it). A folder
   * that is not there has none; one that cannot be looked at has none too, unless `strict`.
   */
  async listMarkdownFiles(vaultRelativeDir: string, { recursive = true, strict = false }: ListOptions = {}): Promise<string[]> {
    return this.walkFiles(vaultRelativeDir, recursive, name => name.endsWith('.md'), strict);
  }

  /**
   * For a lookup that must see every note: UnlistableFolderError when the folder is there but cannot be looked at
   * or listed, which getFolderState takes for a missing or an empty folder. Reads only.
   */
  assertFolderListable(vaultRelativeDir: string): void {
    const absDir = this.resolve(vaultRelativeDir);
    try {
      if (statSync(absDir).isDirectory()) readdirSync(absDir);
    } catch (err) {
      if (!isMissing(err)) throw new UnlistableFolderError(vaultRelativeDir, err);
    }
  }

  /**
   * List every file in a directory and its sub folders, of any kind (a link
   * can point at a PDF or an image), skipping dot entries as listMarkdownFiles does.
   */
  async listFiles(vaultRelativeDir: string): Promise<string[]> {
    return this.walkFiles(vaultRelativeDir, true, () => true);
  }

  private async walkFiles(vaultRelativeDir: string, recursive: boolean, keep: (name: string) => boolean, strict = false): Promise<string[]> {
    const absDir = this.resolve(vaultRelativeDir);
    let info;
    try {
      info = statSync(absDir);
    } catch (err) {
      if (strict && !isMissing(err)) throw new UnlistableFolderError(vaultRelativeDir, err);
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
        throw new UnlistableFolderError(currentRelativeDir, err);
      }

      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const childAbsPath = join(currentAbsDir, entry.name);
        const childRelativePath = currentRelativeDir ? `${currentRelativeDir}/${entry.name}` : entry.name;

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

  /** File creation timestamp (`birthtimeMs`, falling back to `mtimeMs`) matching Obsidian's `file.stat.ctime ?? mtime`. */
  async getFileCreatedMillis(vaultRelativePath: string): Promise<number | undefined> {
    try {
      const info = await stat(this.resolve(vaultRelativePath));
      if (Number.isFinite(info.birthtimeMs) && info.birthtimeMs > 0) return info.birthtimeMs;
      if (Number.isFinite(info.mtimeMs) && info.mtimeMs > 0) return info.mtimeMs;
      return undefined;
    } catch {
      return undefined;
    }
  }

  /** The names of the folders directly inside a directory; none when it does not exist. */
  async listFolders(vaultRelativeDir: string): Promise<string[]> {
    const absDir = this.resolve(vaultRelativeDir);
    if (!existsSync(absDir)) return [];
    return (await readdir(absDir, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name);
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

  /** Removes a file this run made (to undo a command that failed partway); never anything else. */
  async removeMadeFile(vaultRelativePath: string): Promise<void> {
    await unlink(this.resolve(vaultRelativePath));
  }

  /** Removes a folder this run made, only while it is empty. */
  async removeMadeFolder(vaultRelativeDir: string): Promise<void> {
    await rmdir(this.resolve(vaultRelativeDir));
  }

  /** Move file to .trash/ directory */
  async moveToTrash(vaultRelativePath: string): Promise<string> {
    const fileName = vaultRelativePath.split('/').pop()!;
    const trashDir = this.resolve('.trash');
    await mkdir(trashDir, { recursive: true });
    const trashPath = this.getAvailableTrashPath(fileName);
    await this.moveFile(vaultRelativePath, trashPath);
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
