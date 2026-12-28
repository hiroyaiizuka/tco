import { execFileSync } from 'node:child_process';
import { copyFileSync, renameSync, statSync, utimesSync } from 'node:fs';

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

/** Linux makes a file on an earlier day only by the machine's clock: CI's keep-day job asks for that, on a machine it throws away. */
const asksForClock = process.env.TCO_E2E_SET_CLOCK === '1';

/** `describe` for files makeOlder makes. Skipped on Linux unless the clock is asked for; makeOlder then fails where it may not be set. */
export const describeWithOlderFiles: jest.Describe = process.platform === 'linux' && !asksForClock ? describe.skip : describe;

/** Windows sets a birth time as it is. The paths go by the environment, never into the command. */
function setCreationTimes(paths: string[], millis: number): void {
  const script = 'foreach ($path in ($env:PATHS | ConvertFrom-Json)) { ' +
    '[IO.File]::SetCreationTimeUtc($path, [DateTimeOffset]::FromUnixTimeMilliseconds([long]$env:MILLIS).UtcDateTime) }';
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, PATHS: JSON.stringify(paths), MILLIS: String(millis) },
  });
}

/** Make the files again while the machine's clock is set back, then put the clock right. */
function copyInThePast(paths: string[], millis: number): void {
  if (!asksForClock || process.env.RUNNER_ENVIRONMENT !== 'github-hosted') throw new Error('Only a throwaway machine may have its clock set.');
  const setClock = (to: number): unknown => execFileSync('sudo', ['-n', 'date', '-s', `@${(to / 1000).toFixed(3)}`]);
  const from = Date.now();
  const steady = process.hrtime.bigint();
  setClock(millis);
  try {
    for (const path of paths) {
      copyFileSync(path, `${path}.older`);
      renameSync(`${path}.older`, path);
    }
  } finally {
    setClock(from + Number(process.hrtime.bigint() - steady) / 1e6);
  }
}

/**
 * Give files a birth time of an earlier day (to the minute) that is the disk's own, so nothing tco reads is stubbed.
 * One call for all of a test file's notes: on Linux each call sets the machine's clock. Throws where it did not work.
 */
export function makeOlder(paths: string[], millis: number): void {
  if (process.platform === 'win32') setCreationTimes(paths, millis);
  else if (process.platform === 'linux') copyInThePast(paths, millis);
  else for (const path of paths) setBirthTime(path, millis);
  for (const path of paths) {
    if (Math.abs(birthMs(path) - millis) > 60_000) throw new Error(`${path} was made at ${birthMs(path)}, not about ${millis}`);
  }
}

/** The file itself, to the nanosecond: the same while nothing wrote, replaced or touched it. */
export function fileTimes(path: string): Record<'ino' | 'birthtimeNs' | 'mtimeNs', string> {
  const { ino, birthtimeNs, mtimeNs } = statSync(path, { bigint: true });
  return { ino: String(ino), birthtimeNs: String(birthtimeNs), mtimeNs: String(mtimeNs) };
}
