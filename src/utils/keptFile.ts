import { link, lstat, rename, unlink } from 'node:fs/promises';
import { basename } from 'node:path';
import { isMissing } from './unreadable.js';

/** A file tco keeps under a second name while it rewrites the file (VaultService.keepFile). */
export interface KeptFile {
  /** The second name, beside the file. */
  readonly name: string;
  /** Whether the path still names the kept file, and not one another writer put there. */
  isAtPath(): Promise<boolean>;
  /** Whether the second name still names the kept file; true too when tco cannot look, as it may be the last of it. */
  isKept(): Promise<boolean>;
  /**
   * Put the kept file back at its path, in place of what is there now; the second name goes with it. Throws, moving
   * nothing, when the second name is gone or names another file.
   */
  putBack(): Promise<void>;
  /** Drop the second name, leaving what is at the path as it is. Another file under that name stays. */
  release(): Promise<void>;
}

/** The file system would not give a file a second name (no hard links there); nothing was made. */
export class FileNotKeptError extends Error {
  constructor(err: unknown) {
    super(err instanceof Error ? err.message : String(err));
  }
}

/**
 * Give the file at `targetPath` the second name `keptPath`, a hard link in the same folder. Throws FileNotKeptError
 * where the file system does not, and the file's own error when it is gone; neither leaves anything behind.
 */
export async function keepFileAs(targetPath: string, keptPath: string): Promise<KeptFile> {
  try {
    await link(targetPath, keptPath);
  } catch (err) {
    throw isMissing(err) ? err : new FileNotKeptError(err);
  }
  const own = await lstat(keptPath, { bigint: true }).catch(async (err: unknown) => {
    await unlink(keptPath).catch(() => undefined);
    throw new FileNotKeptError(err);
  });
  // The birth time too: a file made after another was removed can get its inode number (ext4). Where there is none to
  // read, Node gives the change time for it, which the rename over the file's other name moves.
  const hasBirthTime = own.birthtimeNs !== own.ctimeNs;
  const names = async (path: string): Promise<boolean> => {
    try {
      const info = await lstat(path, { bigint: true });
      return info.dev === own.dev && info.ino === own.ino && (!hasBirthTime || info.birthtimeNs === own.birthtimeNs);
    } catch (err) {
      if (isMissing(err)) return false;
      throw err;
    }
  };
  const name = basename(keptPath);
  return {
    name,
    isAtPath: () => names(targetPath),
    isKept: () => names(keptPath).catch(() => true),
    putBack: async () => {
      if (!(await names(keptPath))) throw new Error(`the note as it was before is not in ${name} any more, where tco had kept it`);
      await rename(keptPath, targetPath);
    },
    release: async () => {
      if (await names(keptPath).catch(() => false)) await unlink(keptPath).catch(() => undefined);
    },
  };
}
