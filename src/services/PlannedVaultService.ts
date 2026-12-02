import { VaultService } from './VaultService.js';
import type { WritePlan } from './WritePlan.js';

function fsError(code: 'ENOENT' | 'EACCES', message: string, absPath: string): NodeJS.ErrnoException {
  const err: NodeJS.ErrnoException = new Error(`${code}: ${message}, '${absPath}'`);
  err.code = code;
  return err;
}

function notFound(absPath: string): NodeJS.ErrnoException {
  return fsError('ENOENT', 'no such file or directory', absPath);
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
    const listed = (await super.listMarkdownFiles(vaultRelativeDir)).filter(path => this.fileExists(path));
    const prefix = `${vaultRelativeDir.replace(/\\/g, '/').replace(/\/+$/, '')}/`;
    for (const [absPath, content] of this.overlay) {
      const path = this.toVaultRelative(absPath);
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

  /** Fail as the real write would on a file or folder tco may not write to. */
  private async assertWritable(vaultRelativePath: string): Promise<void> {
    if (!(await this.canWrite(vaultRelativePath))) throw fsError('EACCES', 'permission denied', this.resolve(vaultRelativePath));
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
    await this.assertWritable(vaultRelativePath);
    const existing = this.fileExists(vaultRelativePath) ? await this.readFile(vaultRelativePath) : '';
    this.plan.record('append', this.resolve(vaultRelativePath), content);
    this.overlay.set(this.resolve(vaultRelativePath), existing + content);
  }

  override async ensureDir(_absoluteOrRelativePath: string): Promise<void> {}

  override async ensureVaultDir(_vaultRelativeDir: string): Promise<void> {}

  override async moveToTrash(vaultRelativePath: string): Promise<string> {
    const content = await this.readFile(vaultRelativePath);
    const trashPath = this.getAvailableTrashPath(vaultRelativePath.split('/').pop()!);
    this.plan.record('trash', this.resolve(vaultRelativePath));
    this.overlay.set(this.resolve(vaultRelativePath), null);
    this.overlay.set(this.resolve(trashPath), content);
    return trashPath;
  }

  override async restoreFromTrash(trashRelativePath: string, vaultRelativePath: string): Promise<void> {
    const content = await this.readFile(trashRelativePath);
    this.plan.record('rename', this.resolve(trashRelativePath));
    this.overlay.set(this.resolve(trashRelativePath), null);
    this.overlay.set(this.resolve(vaultRelativePath), content);
  }
}
