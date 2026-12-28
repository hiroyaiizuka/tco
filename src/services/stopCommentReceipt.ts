import { isNoteChanged, sha256Hex, type VaultFileSnapshot, type VaultService } from './VaultService.js';
import { classifyError, TcoError } from '../utils/tcoError.js';

export interface StoppedTimer {
  logFolder: string;
  taskId: string;
  instanceId: string;
  startTime: string;
}

/** The receipt does not tell whether the comment is in the note: the same stop again would not find out either. */
export class StopReceiptConflict extends TcoError {
  constructor(message: string) {
    super('conflict', message);
  }
}

/**
 * One hidden file per timer. Each line after the owner is a completed copy's digest.
 * Only the last line can be pending, with the note's before and after digests and the staged file's identity.
 */
export class StopCommentReceipt {
  private readonly path: string;
  private readonly owner: string;

  constructor(private readonly vault: VaultService, timer: StoppedTimer) {
    const key = sha256Hex(JSON.stringify([timer.taskId, timer.instanceId, timer.startTime]));
    this.path = `${timer.logFolder}/.tco-stop-${key}`;
    this.owner = `tco-stop-v1 ${key}`;
  }

  /** A record that is no regular file, or has another name too, cannot be gone by either. */
  private async look(): Promise<VaultFileSnapshot | null> {
    return this.vault.readRetryFile(this.path).catch((err: unknown) => {
      const { code, message } = classifyError(err);
      throw code === 'conflict' ? new StopReceiptConflict(message) : err;
    });
  }

  private async read() {
    const snapshot = await this.look();
    if (!snapshot) return { snapshot, copies: [] as string[] };
    const [owner, ...copies] = snapshot.content.split('\n');
    const pending = copies.at(-1)?.includes(' ') ? copies.pop() : undefined;
    if (owner !== this.owner || copies.some(line => !/^[a-f0-9]{64}$/u.test(line)) ||
      (pending !== undefined && !/^(?:[a-f0-9]{64} ){3}(?:[a-f0-9]{64}|unknown)$/u.test(pending)) ||
      (!pending && !copies.length)) {
      throw new StopReceiptConflict(`Unrecognized stop record at ${this.path}. Check the project note.`);
    }
    return { snapshot, copies, pending };
  }

  /** A receipt conflict must never reach stop as a project-note conflict, which would remove the timer. */
  private async save(content: string, previous: VaultFileSnapshot | null): Promise<VaultFileSnapshot> {
    try {
      if (previous) return await this.vault.writeFileIfUnchanged(this.path, content, previous);
      if (await this.vault.createFile(this.path, content)) {
        // Not look(): with this create undone, the same stop can end the run.
        const made = await this.vault.readRetryFile(this.path).catch(async (err: unknown) => {
          // No replacement yet. Only undo this create, even if another writer took the path.
          await this.vault.removeMadeFile(this.path, content);
          throw err;
        });
        if (made?.content === content) return made;
      }
    } catch (err) {
      if (!isNoteChanged(err)) throw err;
    }
    throw new StopReceiptConflict(`The stop record at ${this.path} changed. Check the project note.`);
  }

  async copy(path: string, text: string, read: VaultFileSnapshot, next: string): Promise<boolean> {
    const key = sha256Hex(JSON.stringify([path, text]));
    const { snapshot, copies, pending } = await this.read();
    if (pending) {
      const [copy, before, after, replacement] = pending.split(' ');
      const written = read.sha256 === after && await this.vault.isReplacement(path, replacement);
      if (key !== copy || (read.sha256 !== before && !written)) {
        throw new StopReceiptConflict(`Cannot tell whether the previous stop copied the comment. Check ${path} and ${this.path}.`);
      }
      if (written) {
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
    let prepared: VaultFileSnapshot | undefined;
    try {
      await this.vault.writeFileIfUnchanged(path, next, {
        ...read,
        beforeReplace: async replacement => {
          prepared = await this.save(`${base}\n${key} ${read.sha256} ${sha256Hex(next)} ${replacement ?? 'unknown'}`, snapshot);
        },
      });
    } catch (err) {
      if (!prepared) throw err;
      if (copies.length) await this.save(base, prepared);
      else await this.remove(prepared);
      throw err;
    }
    if (!prepared) throw new StopReceiptConflict(`Could not track the copy to ${path}. Check the note.`);
    await this.save(`${base}\n${key}`, prepared);
    return true;
  }

  private async remove(expected: VaultFileSnapshot): Promise<void> {
    const current = await this.look();
    if (!current) return;
    if (current.content !== expected.content || current.mtimeMs !== expected.mtimeMs) {
      throw new StopReceiptConflict(`The stop record at ${this.path} changed. It was kept.`);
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
