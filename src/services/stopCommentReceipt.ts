import { isNoteChanged, sha256Hex, type VaultFileSnapshot, type VaultService } from './VaultService.js';
import { classifyError, TcoError } from '../utils/tcoError.js';

export interface StoppedTimer {
  logFolder: string;
  taskId: string;
  instanceId: string;
  startTime: string;
}

/**
 * One hidden file per timer. Each line after the owner is a completed copy's digest.
 * Only the last line can be pending, with the note's before and after digests as well.
 */
export class StopCommentReceipt {
  private readonly path: string;
  private readonly owner: string;

  constructor(private readonly vault: VaultService, timer: StoppedTimer) {
    const key = sha256Hex(JSON.stringify([timer.taskId, timer.instanceId, timer.startTime]));
    this.path = `${timer.logFolder}/.tco-stop-${key}`;
    this.owner = `tco-stop-v1 ${key}`;
  }

  private async read() {
    const snapshot = await this.vault.readRetryFile(this.path);
    if (!snapshot) return { snapshot, copies: [] as string[] };
    const [owner, ...copies] = snapshot.content.split('\n');
    const pending = copies.at(-1)?.includes(' ') ? copies.pop() : undefined;
    if (owner !== this.owner || copies.some(line => !/^[a-f0-9]{64}$/u.test(line)) ||
      (pending !== undefined && !/^[a-f0-9]{64} [a-f0-9]{64} [a-f0-9]{64}$/u.test(pending)) ||
      (!pending && !copies.length)) {
      throw new TcoError('conflict', `Unrecognized stop record at ${this.path}. Check the project note before retrying.`);
    }
    return { snapshot, copies, pending };
  }

  /** A receipt conflict must never reach stop as a project-note conflict, which would remove the timer. */
  private async save(content: string, previous: VaultFileSnapshot | null): Promise<VaultFileSnapshot> {
    if (!previous) {
      if (await this.vault.createFile(this.path, content)) {
        const made = await this.vault.readRetryFile(this.path);
        if (made?.content === content) return made;
      }
    } else {
      try {
        return await this.vault.writeFileIfUnchanged(this.path, content, previous);
      } catch (err) {
        if (!isNoteChanged(err)) throw err;
      }
    }
    throw new TcoError('conflict', `The stop record at ${this.path} changed. Check the project note before retrying.`);
  }

  async copy(path: string, text: string, read: VaultFileSnapshot, next: string): Promise<boolean> {
    const key = sha256Hex(JSON.stringify([path, text]));
    const { snapshot, copies, pending } = await this.read();
    if (pending) {
      const [copy, before, after] = pending.split(' ');
      if (key !== copy || (read.sha256 !== before && read.sha256 !== after)) {
        throw new TcoError('conflict', `Cannot tell whether the previous stop copied the comment. Check ${path} and ${this.path}.`);
      }
      if (read.sha256 === after) {
        if (!this.vault.planned) await this.save([this.owner, ...copies, key].join('\n'), snapshot);
        return false;
      }
    }
    if (copies.includes(key)) return false;
    if (this.vault.planned) {
      await this.vault.writeFile(path, next);
      return true;
    }

    const base = [this.owner, ...copies].join('\n');
    const prepared = await this.save(`${base}\n${key} ${read.sha256} ${sha256Hex(next)}`, snapshot);
    try {
      await this.vault.writeFileIfUnchanged(path, next, read);
    } catch (err) {
      if (copies.length) await this.save(base, prepared);
      else await this.remove(prepared);
      throw err;
    }
    await this.save(`${base}\n${key}`, prepared);
    return true;
  }

  private async remove(expected: VaultFileSnapshot): Promise<void> {
    const current = await this.vault.readRetryFile(this.path);
    if (!current) return;
    if (current.content !== expected.content || current.mtimeMs !== expected.mtimeMs) {
      throw new TcoError('conflict', `The stop record at ${this.path} changed. It was kept.`);
    }
    await this.vault.deleteFile(this.path);
  }

  async clear(): Promise<void> {
    if (this.vault.planned) return;
    try {
      const { snapshot } = await this.read();
      if (snapshot) await this.remove(snapshot);
    } catch (err) {
      const { code, message } = classifyError(err);
      throw new TcoError(code, `The timer is stopped. Do not run stop again. Could not clear ${this.path}. ${message}`);
    }
  }
}
