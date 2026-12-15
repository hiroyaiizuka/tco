import { realpathSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { isAbsolute, relative, sep } from 'node:path';
import type { SameFolder } from './fileLock.js';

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

/** The folder at `absDir` as the disk has it, or null when it is not a folder inside `vaultPath` or cannot be looked at. */
async function folderIdentity(vaultPath: string, absDir: string): Promise<FolderIdentity | null> {
  try {
    const real = realpathSync(absDir);
    if (outside(realpathSync(vaultPath), real)) return null;
    const info = await stat(absDir, { bigint: true });
    return info.isDirectory() ? { real, dev: info.dev, ino: info.ino } : null;
  } catch {
    return null;
  }
}

/**
 * Pin the folder at `absDir` as it is now, and give the check that it is still that folder inside the vault (its
 * real path, and its device and inode where the OS gives them), for a lock in it (utils/fileLock.ts). Null when it
 * is not a folder inside the vault now.
 */
export async function pinFolder(vaultPath: string, absDir: string): Promise<SameFolder | null> {
  const pinned = await folderIdentity(vaultPath, absDir);
  if (pinned === null) return null;
  return async () => sameIdentity(pinned, await folderIdentity(vaultPath, absDir));
}
