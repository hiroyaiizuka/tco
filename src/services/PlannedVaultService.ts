import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { sha256Hex, VaultService, type ListOptions, type VaultFileSnapshot } from './VaultService.js';
import type { FolderState } from './folderNames.js';
import type { KeptFile } from '../utils/keptFile.js';
import type { WritePlan } from '../utils/writePlan.js';
import { canWriteIn, permissionDenied } from '../utils/writable.js';
import { TcoError } from '../utils/tcoError.js';

function notFound(absPath: string): NodeJS.ErrnoException {
  const err: NodeJS.ErrnoException = new Error(`ENOENT: no such file or directory, '${absPath}'`);
  err.code = 'ENOENT';
  return err;
}

/**
 * The vault under --dry-run or TCO_READONLY: every write is recorded in the
 * plan instead of made, and later reads in the same run see what was planned
 * (a file written, appended to, created or trashed), so the command runs on as
 * it would for real. Nothing on disk changes, not even a folder.
 */
export class PlannedVaultService extends VaultService {
  /** Absolute path to the content a planned write left, or null for a file planned away. */
  private readonly overlay = new Map<string, string | null>();
  /** Absolute paths of the folders planned (ensureVaultDir). */
  private readonly plannedFolders = new Set<string>();

  constructor(vaultPath: string, private readonly plan: WritePlan) {
    super(vaultPath);
  }

  /** As on disk, with the folders and notes planned so far: a planned note's folders exist and are filled. */
  override getFolderState(vaultRelativeDir: string, options: { strict?: boolean } = {}): FolderState {
    const onDisk = super.getFolderState(vaultRelativeDir, options);
    if (onDisk.filled) return onDisk;
    const absDir = this.resolveFolder(vaultRelativeDir, options.strict ?? false);
    const planned = [...this.overlay].filter(([, content]) => content !== null).map(([absPath]) => absPath);
    const inside = [...planned, ...this.plannedFolders]
      .map(absPath => relative(absDir, absPath))
      .filter(rel => rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
    return {
      exists: onDisk.exists || inside.length > 0 || this.plannedFolders.has(absDir),
      // As on disk: a child whose name starts with a dot does not fill the folder.
      filled: inside.some(rel => !rel.split(sep)[0].startsWith('.')),
    };
  }

  override async readFile(vaultRelativePath: string): Promise<string> {
    const absPath = this.resolve(vaultRelativePath);
    if (!this.overlay.has(absPath)) return super.readFile(vaultRelativePath);
    const content = this.overlay.get(absPath);
    if (content === null || content === undefined) throw notFound(absPath);
    return content;
  }

  override async readFileBytes(vaultRelativePath: string): Promise<Buffer> {
    const absPath = this.resolve(vaultRelativePath);
    return this.overlay.has(absPath) ? Buffer.from(await this.readFile(vaultRelativePath), 'utf-8') : super.readFileBytes(vaultRelativePath);
  }

  override async readFileWithSnapshot(vaultRelativePath: string): Promise<VaultFileSnapshot> {
    const content = await this.readFile(vaultRelativePath);
    const info = await this.stat(vaultRelativePath);
    return { content, mtimeMs: info.mtime, sha256: sha256Hex(content) };
  }

  override fileExists(vaultRelativePath: string): boolean {
    const absPath = this.resolve(vaultRelativePath);
    if (this.overlay.has(absPath)) return this.overlay.get(absPath) !== null;
    return super.fileExists(vaultRelativePath);
  }

  override async listMarkdownFiles(vaultRelativeDir: string, options: ListOptions = {}): Promise<string[]> {
    const listed = await super.listMarkdownFiles(vaultRelativeDir, options);
    if (this.overlay.size === 0) return listed;
    // Listed paths keep the folder as given ("./Notes/..."); compare by absolute path and list planned notes the same way.
    const absDir = this.resolve(vaultRelativeDir);
    const base = vaultRelativeDir.replace(/\\/g, '/').replace(/\/+$/, '');
    const resolved = listed.map(path => ({ path, absPath: this.resolve(path) })).filter(({ absPath }) => this.overlay.get(absPath) !== null);
    const kept = resolved.map(({ path }) => path);
    const keptAbs = new Set(resolved.map(({ absPath }) => absPath));
    for (const [absPath, content] of this.overlay) {
      const rel = relative(absDir, absPath);
      const hidden = rel.split(sep).some(part => part.startsWith('.'));
      const inside = rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) && !hidden && (options.recursive !== false || !rel.includes(sep));
      if (content !== null && inside && absPath.endsWith('.md') && !keptAbs.has(absPath)) {
        const relPosix = rel.split(sep).join('/');
        kept.push(base ? `${base}/${relPosix}` : relPosix);
      }
    }
    return kept;
  }

  override async stat(vaultRelativePath: string): Promise<{ ctime: number; mtime: number; size: number }> {
    const absPath = this.resolve(vaultRelativePath);
    if (!this.overlay.has(absPath)) return super.stat(vaultRelativePath);
    const content = this.overlay.get(absPath);
    if (content === null || content === undefined) throw notFound(absPath);
    const now = Date.now();
    return { ctime: now, mtime: now, size: Buffer.byteLength(content, 'utf-8') };
  }

  /**
   * Under --dry-run, fail as the real write would on a file or folder tco may
   * not write to: writeFile and createFile go through a temp file in the
   * folder, appendFile writes the file in place.
   */
  private async assertWritable(vaultRelativePath: string, inPlace = false): Promise<void> {
    if (!this.plan.checkAccess) return;
    const ok = inPlace ? await this.canAppend(vaultRelativePath) : await this.canWrite(vaultRelativePath);
    if (!ok) throw permissionDenied(this.resolve(vaultRelativePath));
  }

  /** Under --dry-run, fail as the real rename would where it cannot take the file out or put it in. */
  private async assertMovable(fromVaultRelativePath: string, toVaultRelativePath: string): Promise<void> {
    if (!this.plan.checkAccess) return;
    for (const path of [fromVaultRelativePath, toVaultRelativePath]) {
      if (!(await canWriteIn(this.resolve(path)))) throw permissionDenied(this.resolve(path));
    }
  }

  protected override isTrashNameTaken(name: string): boolean {
    const content = this.overlay.get(join(this.resolve('.trash'), name));
    return content === undefined ? super.isTrashNameTaken(name) : content !== null;
  }

  /** No lock file: a planned run writes nothing, so there is nothing to keep another tco away from. */
  override async withLockIn<T>(_vaultRelativeDir: string, _lockName: string, fn: () => Promise<T>): Promise<T> {
    return fn();
  }

  override async createFile(vaultRelativePath: string, content: string): Promise<boolean> {
    if (this.fileExists(vaultRelativePath)) return false;
    await this.assertWritable(vaultRelativePath);
    this.plan.record('create', this.resolve(vaultRelativePath), content);
    this.overlay.set(this.resolve(vaultRelativePath), content);
    return true;
  }

  override async writeFile(vaultRelativePath: string, content: string): Promise<void> {
    await this.assertWritable(vaultRelativePath);
    this.plan.record('write', this.resolve(vaultRelativePath), content);
    this.overlay.set(this.resolve(vaultRelativePath), content);
  }

  /** No second name on disk: putting back brings back what this run saw at the path before it was kept. */
  override async keepFile(vaultRelativePath: string): Promise<KeptFile> {
    const absPath = this.resolve(vaultRelativePath);
    if (!this.fileExists(vaultRelativePath)) throw notFound(absPath);
    await this.assertWritable(vaultRelativePath);
    const planned = this.overlay.get(absPath);
    return {
      name: basename(absPath),
      isAtPath: async () => true,
      isKept: async () => true,
      putBack: async () => {
        if (planned === undefined) this.overlay.delete(absPath);
        else this.overlay.set(absPath, planned);
      },
      release: async () => {},
    };
  }

  override async writeFileIfUnchanged(
    vaultRelativePath: string,
    content: string,
    expected: VaultFileSnapshot,
  ): Promise<void> {
    const absPath = this.resolve(vaultRelativePath);
    const conflict = (): TcoError =>
      new TcoError('conflict', `${vaultRelativePath} changed on disk while tco was updating it; retry the command.`);
    if (this.overlay.has(absPath)) {
      const current = this.overlay.get(absPath);
      if (current === null || current === undefined || sha256Hex(current) !== expected.sha256) {
        throw conflict();
      }
    } else {
      let currentStat: { ctime: number; mtime: number; size: number };
      let currentContent: string;
      try {
        currentStat = await super.stat(vaultRelativePath);
        currentContent = await super.readFile(vaultRelativePath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw conflict();
        throw err;
      }
      if (currentStat.mtime !== expected.mtimeMs || sha256Hex(currentContent) !== expected.sha256) {
        throw conflict();
      }
    }
    await this.writeFile(vaultRelativePath, content);
  }

  override async appendFile(vaultRelativePath: string, content: string): Promise<void> {
    await this.assertWritable(vaultRelativePath, true);
    const existing = this.fileExists(vaultRelativePath) ? await this.readFile(vaultRelativePath) : '';
    this.plan.record('append', this.resolve(vaultRelativePath), content);
    this.overlay.set(this.resolve(vaultRelativePath), existing + content);
  }

  override async ensureDir(_absoluteOrRelativePath: string): Promise<void> {}

  /** A folder not there yet is planned (`mkdir`), its parents with it, as the real one makes them. */
  override async ensureVaultDir(vaultRelativeDir: string, made: string[] = []): Promise<string[]> {
    const missing = this.missingFolders(vaultRelativeDir);
    if (missing.length === 0) return made;
    const absPath = this.resolve(vaultRelativeDir);
    if (this.plan.checkAccess && !(await canWriteIn(absPath))) throw permissionDenied(absPath);
    this.plan.record('mkdir', absPath);
    this.plannedFolders.add(absPath);
    made.push(...missing);
    return made;
  }

  override async deleteFile(vaultRelativePath: string): Promise<void> {
    if (!this.fileExists(vaultRelativePath)) return;
    const absPath = this.resolve(vaultRelativePath);
    if (this.plan.checkAccess && !(await canWriteIn(absPath))) throw permissionDenied(absPath);
    this.plan.record('delete', absPath);
    this.overlay.set(absPath, null);
  }

  override async removeMadeFile(vaultRelativePath: string): Promise<void> {
    this.overlay.delete(this.resolve(vaultRelativePath));
  }

  override async removeMadeFolder(vaultRelativeDir: string): Promise<void> {
    this.plannedFolders.delete(this.resolve(vaultRelativeDir));
  }

  override async moveToTrash(vaultRelativePath: string): Promise<string> {
    const content = await this.readFile(vaultRelativePath);
    const trashPath = this.getAvailableTrashPath(vaultRelativePath.split('/').pop()!);
    await this.assertMovable(vaultRelativePath, trashPath);
    this.plan.record('trash', this.resolve(vaultRelativePath));
    this.overlay.set(this.resolve(vaultRelativePath), null);
    this.overlay.set(this.resolve(trashPath), content);
    return trashPath;
  }

  override async restoreFromTrash(trashRelativePath: string, vaultRelativePath: string): Promise<void> {
    const content = await this.readFile(trashRelativePath);
    await this.assertMovable(trashRelativePath, vaultRelativePath);
    this.plan.record('rename', this.resolve(trashRelativePath));
    this.overlay.set(this.resolve(trashRelativePath), null);
    this.overlay.set(this.resolve(vaultRelativePath), content);
  }
}
