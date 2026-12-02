import { access } from 'node:fs/promises';
import { constants, existsSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/** `absPath` itself, or the closest folder above it that exists. */
export function nearestExistingAncestor(absPath: string): string {
  let current = absPath;
  while (!existsSync(current)) {
    const parent = resolve(current, '..');
    if (parent === current) return current;
    current = parent;
  }
  return current;
}

async function writable(absPath: string, mode: number = constants.W_OK): Promise<boolean> {
  try {
    await access(absPath, mode);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether files can be made in or moved out of `absPath`'s folder: the folder,
 * or the nearest one above it that exists (where the folder would be made), is
 * writable. Checks only; writes nothing.
 */
export async function canWriteIn(absPath: string): Promise<boolean> {
  const folder = nearestExistingAncestor(dirname(absPath));
  return statSync(folder).isDirectory() && writable(folder, constants.W_OK | constants.X_OK);
}

/**
 * Whether a file at `absPath` can be written: its folder can take the temp file
 * the atomic write renames into place, and an existing file is writable.
 */
export async function canWriteFile(absPath: string): Promise<boolean> {
  return await canWriteIn(absPath) && (!existsSync(absPath) || await writable(absPath));
}

/**
 * Whether a file at `absPath` can be written in place (appended to, or
 * written without a temp file): the file itself when it exists, else its folder.
 */
export async function canWriteInPlace(absPath: string): Promise<boolean> {
  return existsSync(absPath) ? writable(absPath) : canWriteIn(absPath);
}

/** The error a write gets where it may not write, as node:fs words it. */
export function permissionDenied(absPath: string): NodeJS.ErrnoException {
  const err: NodeJS.ErrnoException = new Error(`EACCES: permission denied, '${absPath}'`);
  err.code = 'EACCES';
  return err;
}
