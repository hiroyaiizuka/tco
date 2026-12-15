import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LockBusyError, withFileLock, type LockTiming } from '../../src/utils/fileLock';

const RANDOM = 'ab'.repeat(12);
/** Longer than any test runs but for the stale lock, which is taken after 100 ms. */
const STALE: LockTiming = { waitMs: 600_000, pollMs: 5, staleMs: 100 };

describe('withFileLock with a staleMs', () => {
  let dir: string;
  let lock: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'tco-lock-'));
    lock = join(dir, '.tco-timers.lock');
  });
  afterEach(() => {
    jest.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it('never takes a lock that another process holds at each look, however long it waits', async () => {
    let looks = 0;
    let removals = 0;
    const open = fsp.open;
    jest.spyOn(fsp, 'open').mockImplementation(async (path, flags, mode) => {
      if (path === lock && flags === 'wx') writeFileSync(lock, `${process.pid} ${String(looks += 1).padStart(24, '0')}`);
      if (String(path).endsWith('.break')) removals += 1;
      return open(path, flags, mode);
    });

    const err = await withFileLock(lock, async () => 'ran', { waitMs: 500, pollMs: 5, staleMs: 100 }).catch((caught: unknown) => caught);

    expect(err).toBeInstanceOf(LockBusyError);
    expect(looks).toBeGreaterThan(2);
    expect(removals).toBe(0);
    expect(readdirSync(dir)).toEqual(['.tco-timers.lock']);
  });

  it.each([['with no token', ''], ['whose pid runs', `${process.pid} ${RANDOM}`]])('lets many that wait for one left %s in one at a time', async (_left, content) => {
    writeFileSync(lock, content);
    let inside = 0;
    let most = 0;

    await Promise.all(Array.from({ length: 8 }, () => withFileLock(lock, async () => {
      inside += 1;
      most = Math.max(most, inside);
      await new Promise(resolve => setImmediate(resolve));
      inside -= 1;
    }, STALE)));

    expect(most).toBe(1);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('takes it from a holder that is slower than that, which then leaves the lock of the next one alone', async () => {
    const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
    let slowEnded = (): void => undefined;
    const slow = withFileLock(lock, () => new Promise<string>(resolve => {
      slowEnded = () => resolve('slow');
    }), STALE);
    await wait(20);

    const next = await withFileLock(lock, async () => {
      slowEnded();
      expect(await slow).toBe('slow');
      return readFileSync(lock, 'utf8');
    }, STALE);

    expect(next).toMatch(new RegExp(`^${process.pid} [0-9a-f]{24}$`));
    expect(readdirSync(dir)).toEqual([]);
  });
});
