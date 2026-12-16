import type { VaultFileSnapshot, VaultService } from './VaultService.js';
import { classifyError, TcoError } from '../utils/tcoError.js';

/** A note as a command read it, and what it makes of it: `next` is the text read when there is nothing to write. */
export interface NoteEdit {
  path: string;
  read: VaultFileSnapshot;
  next: string;
}

/**
 * The notes a command reads before it writes, each read once however often, and under whatever path, it is asked for:
 * the version the command chose by is the one it edits and the only one it writes over.
 */
export class NoteReads {
  /** By the path asked for, which may be a link that leads elsewhere later, and by the real path it led to then. */
  private readonly reads = new Map<string, Promise<VaultFileSnapshot>>();

  constructor(private readonly vault: VaultService) {}

  /** The version read first; the failure of that read, every time, when there is none. */
  read(path: string): Promise<VaultFileSnapshot> {
    let read = this.reads.get(path);
    if (!read) {
      const real = this.vault.realPath(path) ?? path;
      read = this.reads.get(real) ?? this.vault.readNote(path);
      this.reads.set(path, read).set(real, read);
    }
    return read;
  }

  readonly readText = async (path: string): Promise<string> => (await this.read(path)).content;
}

/** The notes a command writes, each only over the version it read, and puts back when a later step fails. */
export class NoteWrites {
  private readonly written: Array<{ path: string; before: string; after: VaultFileSnapshot }> = [];

  constructor(private readonly vault: VaultService) {}

  async write({ path, read, next }: NoteEdit): Promise<void> {
    const after = await this.vault.writeFileIfUnchanged(path, next, read);
    if (next !== read.content) this.written.push({ path, before: read.content, after });
  }

  /** Put the notes back, last first, each only while it is as this command wrote it. Returns the ones it did not. */
  async takeBack(): Promise<string[]> {
    const left: string[] = [];
    for (const { path, before, after } of this.written.reverse()) {
      await this.vault.writeFileIfUnchanged(path, before, after).catch(() => left.push(path));
    }
    return left;
  }
}

/** The failure of a command that undid what it wrote: the conflict it was when nothing is left, else an io_error. */
export function afterUndo(err: unknown, nothingLeft: boolean, outcome: string): TcoError {
  const { message, code, details } = classifyError(err);
  const said = `${message} ${outcome}`;
  return nothingLeft && code === 'conflict' ? new TcoError('conflict', said, { details }) : new TcoError('io_error', said);
}
