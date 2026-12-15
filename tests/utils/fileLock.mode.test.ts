import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withFileLock, type LockTiming } from '../../src/utils/fileLock';
import { itWithPosixPermissions } from '../permissions';
import { exitedPid } from '../processes';

const QUICK: LockTiming = { waitMs: 150, pollMs: 5 };

/** A umask decides the mode of the files a process makes, so it may take from tco the right to read its own lock. */
describe('withFileLock under a umask', () => {
  let dir: string;
  let lock: string;
  let usual: number;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'tco-lock-'));
    lock = join(dir, '.tco-timers.lock');
    usual = process.umask();
  });
  afterEach(() => {
    process.umask(usual);
    rmSync(dir, { recursive: true, force: true });
  });

  itWithPosixPermissions.each([['0444', 0o444], ['0777', 0o777]])('%s leaves no lock behind, nor the file it removes the lock of a killed tco with', async (_name, umask) => {
    writeFileSync(lock, `${exitedPid()} ${'ab'.repeat(12)}`);
    process.umask(umask);

    expect(await withFileLock(lock, async () => readdirSync(dir), QUICK)).toEqual(['.tco-timers.lock']);

    expect(readdirSync(dir)).toEqual([]);
  });

  itWithPosixPermissions.each([['0022', 0o022, 0o644], ['0077', 0o077, 0o600]])('%s, which lets tco read it, decides the mode of the lock alone', async (_name, umask, mode) => {
    process.umask(umask);

    expect(await withFileLock(lock, async () => statSync(lock).mode & 0o777, QUICK)).toBe(mode);
  });
});
