import { statSync, utimesSync } from 'node:fs';

export const DAY_MS = 24 * 60 * 60 * 1000;

/** `it` for what tco does on macOS only: carry a note's birth time (VaultService). Always runs there, skipped elsewhere. */
export const itOnMac: jest.It = process.platform === 'darwin' ? it : it.skip;

/** `it` for a disk that finds a file under another letter case of its name, as those of macOS and Windows do. Skipped on Linux. */
export const itWhereCaseIsIgnored: jest.It = process.platform === 'linux' ? it.skip : it;

/** The birth time as Obsidian's adapter.stat reports it to the plugin (`ctime`). */
export const birthMs = (path: string): number => Math.round(statSync(path).birthtimeMs);

/**
 * Give a file an earlier birth time and the mtime it had again: macOS moves the birth time back with an mtime set
 * before it. Throws where the disk did not, so no test passes on a file that was made today.
 */
export function setBirthTime(path: string, millis: number): void {
  const { atimeMs, mtimeMs } = statSync(path);
  utimesSync(path, atimeMs / 1000, millis / 1000);
  utimesSync(path, atimeMs / 1000, mtimeMs / 1000);
  if (birthMs(path) !== millis) throw new Error(`${path} was made at ${birthMs(path)}, not ${millis}`);
}

/**
 * Set the mtime to exactly `millis`, and with it a later birth time. No one number of seconds does it on every Node:
 * 18 and 22 drop what is below a microsecond, later ones keep it. Tries from above, as a birth time only goes back.
 */
export function setExactMtime(path: string, millis: number): void {
  for (const seconds of [(millis + 0.0004) / 1000, millis / 1000]) {
    utimesSync(path, seconds, seconds);
    if (statSync(path).mtimeMs === millis) return;
  }
  throw new Error(`${path} was written at ${statSync(path).mtimeMs}, not ${millis}`);
}

/** The file itself, to the nanosecond: the same while nothing wrote, replaced or touched it. */
export function fileTimes(path: string): Record<'ino' | 'birthtimeNs' | 'mtimeNs', string> {
  const { ino, birthtimeNs, mtimeNs } = statSync(path, { bigint: true });
  return { ino: String(ino), birthtimeNs: String(birthtimeNs), mtimeNs: String(mtimeNs) };
}
