import { join } from 'node:path';
import { VaultService } from './VaultService.js';
import type { WritePlan } from './WritePlan.js';
import { canWriteIn, canWriteInPlace, permissionDenied } from '../utils/writable.js';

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

  constructor(vaultPath: string, private readonly plan: WritePlan) {
    super(vaultPath);
  }

  override async readFile(vaultRelativePath: string): Promise<string> {
    const absPath = this.resolve(vaultRelativePath);
    if (!this.overlay.has(absPath)) return super.readFile(vaultRelativePath);
    const content = this.overlay.get(absPath);
    if (content === null || content === undefined) throw notFound(absPath);
    return content;
  }

  override fileExists(vaultRelativePath: string): boolean {
    const absPath = this.resolve(vaultRelativePath);
    if (this.overlay.has(absPath)) return this.overlay.get(absPath) !== null;
    return super.fileExists(vaultRelativePath);
  }

  override async listMarkdownFiles(vaultRelativeDir: string): Promise<string[]> {
    const planned = [...this.overlay].map(([absPath, content]) => ({ path: this.toVaultRelative(absPath), content }));
    const gone = new Set(planned.filter(p => p.content === null).map(p => p.path));
    const listed = (await super.listMarkdownFiles(vaultRelativeDir)).filter(path => !gone.has(path));
    const prefix = `${vaultRelativeDir.replace(/\\/g, '/').replace(/\/+$/, '')}/`;
    for (const { path, content } of planned) {
      if (content !== null && path.startsWith(prefix) && path.endsWith('.md') && !listed.includes(path)) listed.push(path);
    }
    return listed;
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
    const ok = inPlace ? await canWriteInPlace(this.resolve(vaultRelativePath)) : await this.canWrite(vaultRelativePath);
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

  override async appendFile(vaultRelativePath: string, content: string): Promise<void> {
    await this.assertWritable(vaultRelativePath, true);
    const existing = this.fileExists(vaultRelativePath) ? await this.readFile(vaultRelativePath) : '';
    this.plan.record('append', this.resolve(vaultRelativePath), content);
    this.overlay.set(this.resolve(vaultRelativePath), existing + content);
  }

  override async ensureDir(_absoluteOrRelativePath: string): Promise<void> {}

  override async ensureVaultDir(_vaultRelativeDir: string): Promise<void> {}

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
