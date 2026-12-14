import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { performance } from 'node:perf_hooks';
import { join } from 'node:path';
import { DEFAULT_LOCK_TIMING, LockBusyError, withFileLock, type LockTiming } from '../../src/utils/fileLock';

const QUICK: LockTiming = { waitMs: 150, staleMs: 60_000, pollMs: 5 };

describe('withFileLock', () => {
  let dir: string;
  let lock: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'tco-lock-'));
    lock = join(dir, '.x.lock');
  });

  it('holds the lock file while fn runs and removes it after, returning what fn returns', async () => {
    const result = await withFileLock(lock, async () => {
      expect(existsSync(lock)).toBe(true);
      return 42;
    }, QUICK);

    expect(result).toBe(42);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('removes the lock file when fn throws, and passes the error on', async () => {
    await expect(withFileLock(lock, async () => {
      throw new Error('boom');
    }, QUICK)).rejects.toThrow('boom');

    expect(readdirSync(dir)).toEqual([]);
  });

  it('runs one holder at a time: the others wait and then run, in turn', async () => {
    let inside = 0;
    let most = 0;
    const order: number[] = [];
    await Promise.all([0, 1, 2, 3, 4, 5].map(n => withFileLock(lock, async () => {
      inside += 1;
      most = Math.max(most, inside);
      await new Promise(resolve => setTimeout(resolve, 10));
      order.push(n);
      inside -= 1;
    }, { waitMs: 5_000, staleMs: 60_000, pollMs: 2 })));

    expect(most).toBe(1);
    expect(order.sort()).toEqual([0, 1, 2, 3, 4, 5]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('gives up with LockBusyError after waitMs while a fresh lock is held, leaving that lock alone', async () => {
    writeFileSync(lock, 'someone else');
    const fn = jest.fn(async () => undefined);

    await expect(withFileLock(lock, fn, QUICK)).rejects.toBeInstanceOf(LockBusyError);

    expect(fn).not.toHaveBeenCalled();
    expect(readdirSync(dir)).toEqual(['.x.lock']);
  });

  it('removes a lock left older than staleMs and runs', async () => {
    writeFileSync(lock, 'a tco that stopped');
    const old = (Date.now() - 120_000) / 1000;
    utimesSync(lock, old, old);

    await expect(withFileLock(lock, async () => 'ran', QUICK)).resolves.toBe('ran');
    expect(readdirSync(dir)).toEqual([]);
  });

  it('removes a stale breaker left by a waiter that stopped while removing, and then the stale lock', async () => {
    writeFileSync(lock, 'a tco that stopped');
    writeFileSync(`${lock}.break`, 'a waiter that stopped');
    const old = (Date.now() - 120_000) / 1000;
    utimesSync(lock, old, old);
    utimesSync(`${lock}.break`, old, old);

    await expect(withFileLock(lock, async () => 'ran', QUICK)).resolves.toBe('ran');
    expect(readdirSync(dir)).toEqual([]);
  });

  it('does not remove a stale lock while a fresh breaker shows another waiter is removing it', async () => {
    writeFileSync(lock, 'a tco that stopped');
    writeFileSync(`${lock}.break`, 'another waiter, right now');
    const old = (Date.now() - 120_000) / 1000;
    utimesSync(lock, old, old);

    await expect(withFileLock(lock, async () => 'ran', QUICK)).rejects.toBeInstanceOf(LockBusyError);
    expect(readdirSync(dir).sort()).toEqual(['.x.lock', '.x.lock.break']);
  });

  it('keeps the lock fresh while a slow holder runs past staleMs, so a waiter does not take it as stale', async () => {
    const timing: LockTiming = { waitMs: 5_000, staleMs: 300, pollMs: 5 };
    const events: string[] = [];
    const holder = withFileLock(lock, async () => {
      events.push('holder in');
      await new Promise(resolve => setTimeout(resolve, 1_000));
      events.push('holder out');
    }, timing);
    await new Promise(resolve => setTimeout(resolve, 20));

    const waiter = withFileLock(lock, async () => {
      events.push('waiter in');
    }, timing);
    await Promise.all([holder, waiter]);

    expect(events).toEqual(['holder in', 'holder out', 'waiter in']);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('leaves a breaker another waiter made right after this one found the old breaker stale', async () => {
    writeFileSync(lock, 'a tco that stopped');
    writeFileSync(`${lock}.break`, 'a waiter that stopped');
    const old = (Date.now() - 120_000) / 1000;
    utimesSync(lock, old, old);
    utimesSync(`${lock}.break`, old, old);
    const realStat = fsp.stat;
    let replaced = false;
    const spy = jest.spyOn(fsp, 'stat').mockImplementation(async (...args: Parameters<typeof fsp.stat>) => {
      const result = await realStat(...args);
      if (!replaced && args[0] === `${lock}.break`) {
        // Between this look and the removal, another waiter removes the old breaker and makes its own.
        replaced = true;
        writeFileSync(`${lock}.break`, 'another waiter, right now');
      }
      return result;
    });

    try {
      await expect(withFileLock(lock, async () => 'ran', QUICK)).rejects.toBeInstanceOf(LockBusyError);
    } finally {
      spy.mockRestore();
    }
    expect(replaced).toBe(true);
    expect(readdirSync(dir).sort()).toEqual(['.x.lock', '.x.lock.break']);
    expect(readFileSync(`${lock}.break`, 'utf8')).toBe('another waiter, right now');
  });

  it('never takes away the fresh lock a holder made after this waiter found the old one stale', async () => {
    writeFileSync(lock, 'a tco that stopped');
    const old = (Date.now() - 120_000) / 1000;
    utimesSync(lock, old, old);
    const realStat = fsp.stat;
    let replaced = false;
    const spy = jest.spyOn(fsp, 'stat').mockImplementation(async (...args: Parameters<typeof fsp.stat>) => {
      const result = await realStat(...args);
      if (!replaced && args[0] === lock) {
        // Right after this look, another waiter removes the stale lock and takes a fresh one.
        replaced = true;
        writeFileSync(lock, 'fresh holder');
      }
      return result;
    });

    try {
      await expect(withFileLock(lock, async () => 'ran', QUICK)).rejects.toBeInstanceOf(LockBusyError);
    } finally {
      spy.mockRestore();
    }
    expect(replaced).toBe(true);
    expect(readFileSync(lock, 'utf8')).toBe('fresh holder');
    expect(readdirSync(dir)).toEqual(['.x.lock']);
  });

  it('keeps an old-looking lock while its holder still runs on this machine (the clock jumps on waking from sleep)', async () => {
    writeFileSync(lock, `${process.pid} ${'a'.repeat(24)}`);
    const old = (Date.now() - 120_000) / 1000;
    utimesSync(lock, old, old);

    await expect(withFileLock(lock, async () => 'ran', QUICK)).rejects.toBeInstanceOf(LockBusyError);
    expect(readFileSync(lock, 'utf8')).toBe(`${process.pid} ${'a'.repeat(24)}`);
  });

  it('removes an old lock whose holder has exited', async () => {
    const { pid } = spawnSync(process.execPath, ['-e', '']);
    writeFileSync(lock, `${pid} ${'b'.repeat(24)}`);
    const old = (Date.now() - 120_000) / 1000;
    utimesSync(lock, old, old);

    await expect(withFileLock(lock, async () => 'ran', QUICK)).resolves.toBe('ran');
    expect(readdirSync(dir)).toEqual([]);
  });

  it('removes a lock nobody refreshed for staleMs while this waiter watched, though its pid now names a running process', async () => {
    // A holder that stopped, whose pid another process got since (here, this one).
    writeFileSync(lock, `${process.pid} ${'c'.repeat(24)}`);

    await expect(withFileLock(lock, async () => 'ran', { waitMs: 3_000, staleMs: 300, pollMs: 5 })).resolves.toBe('ran');
    expect(readdirSync(dir)).toEqual([]);
  });

  it('watches a breaker left behind from the first look, so it and the lock both clear within one wait', async () => {
    // Both left by processes that stopped, both pids reused since: each goes only after staleMs unchanged.
    writeFileSync(lock, `${process.pid} ${'d'.repeat(24)}`);
    writeFileSync(`${lock}.break`, `${process.pid} ${'e'.repeat(24)}`);

    await expect(withFileLock(lock, async () => 'ran', { waitMs: 1_500, staleMs: 1_000, pollMs: 5 })).resolves.toBe('ran');
    expect(readdirSync(dir)).toEqual([]);
  });

  it.each([60_000, 3_000])('keeps waiting through a sleep of the machine, counting little of it (staleMs %d), and runs once the holder is done', async staleMs => {
    writeFileSync(lock, `${process.pid} ${'f'.repeat(24)}`);
    const realNow = performance.now.bind(performance);
    const realDateNow = Date.now.bind(Date);
    let looks = 0;
    // The machine sleeps for five minutes right after the waiter's first look: both clocks jump, and the holder,
    // asleep too, has not refreshed its lock yet.
    const spies = [
      jest.spyOn(performance, 'now').mockImplementation(() => realNow() + (++looks > 2 ? 300_000 : 0)),
      jest.spyOn(Date, 'now').mockImplementation(() => realDateNow() + (looks > 2 ? 300_000 : 0)),
    ];
    const events: string[] = [];
    const holderDone = setTimeout(() => {
      events.push('holder out');
      unlinkSync(lock);
    }, 300);

    try {
      await expect(withFileLock(lock, async () => {
        events.push('waiter in');
        return 'ran';
      }, { waitMs: 8_000, staleMs, pollMs: 5 })).resolves.toBe('ran');
    } finally {
      clearTimeout(holderDone);
      for (const spy of spies) spy.mockRestore();
    }
    expect(looks).toBeGreaterThan(2);
    expect(events).toEqual(['holder out', 'waiter in']);
  });

  it('fails at once when it may not remove a lock left behind, rather than waiting as for a holder', async () => {
    writeFileSync(lock, 'a tco that stopped');
    const old = (Date.now() - 120_000) / 1000;
    utimesSync(lock, old, old);
    const spy = jest.spyOn(fsp, 'unlink').mockRejectedValue(Object.assign(new Error('EROFS: read-only file system, unlink'), { code: 'EROFS' }));

    try {
      await expect(withFileLock(lock, async () => 'ran', { waitMs: 1_000, staleMs: 60_000, pollMs: 5 }))
        .rejects.toMatchObject({ code: 'EROFS' });
    } finally {
      spy.mockRestore();
    }
    expect(readFileSync(lock, 'utf8')).toBe('a tco that stopped');
  });

  describe('on Windows', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor;
    const refused = () => Object.assign(new Error('EPERM: operation not permitted, open'), { code: 'EPERM' });

    beforeEach(() => Object.defineProperty(process, 'platform', { value: 'win32' }));
    afterEach(() => Object.defineProperty(process, 'platform', platform));

    it('waits as for a holder while a lock file being deleted refuses to open', async () => {
      writeFileSync(lock, 'being deleted');
      const spy = jest.spyOn(fsp, 'open').mockRejectedValue(refused());

      try {
        await expect(withFileLock(lock, async () => 'ran', QUICK)).rejects.toBeInstanceOf(LockBusyError);
      } finally {
        spy.mockRestore();
      }
    });

    it('fails at once when the folder refuses the lock file and nothing is there (no right to write in it)', async () => {
      const spy = jest.spyOn(fsp, 'open').mockRejectedValue(refused());

      try {
        await expect(withFileLock(lock, async () => 'ran', { waitMs: 1_000, staleMs: 60_000, pollMs: 5 }))
          .rejects.toMatchObject({ code: 'EPERM' });
        expect(spy).toHaveBeenCalledTimes(2);
      } finally {
        spy.mockRestore();
      }
    });

    it('waits as for a holder while a lock left behind is still open somewhere and refuses to be removed', async () => {
      writeFileSync(lock, 'a tco that stopped');
      const old = (Date.now() - 120_000) / 1000;
      utimesSync(lock, old, old);
      const spy = jest.spyOn(fsp, 'unlink').mockRejectedValue(Object.assign(new Error('EBUSY: resource busy or locked, unlink'), { code: 'EBUSY' }));

      try {
        await expect(withFileLock(lock, async () => 'ran', QUICK)).rejects.toBeInstanceOf(LockBusyError);
      } finally {
        spy.mockRestore();
      }
      expect(readFileSync(lock, 'utf8')).toBe('a tco that stopped');
    });
  });

  it('waits longer by default than a lock left behind takes to count as stale', () => {
    expect(DEFAULT_LOCK_TIMING.waitMs).toBeGreaterThan(DEFAULT_LOCK_TIMING.staleMs);
  });

  it('tells fn whether it still holds the lock: a run paused past staleMs may have had it taken over', async () => {
    const seen = await withFileLock(lock, async held => {
      const before = await held.stillHeld();
      writeFileSync(lock, 'taken over as stale by another run');
      return [before, await held.stillHeld()];
    }, QUICK);

    expect(seen).toEqual([true, false]);
  });

  it('leaves a lock another run took over: release removes only its own', async () => {
    await withFileLock(lock, async () => {
      writeFileSync(lock, 'taken over as stale by another run');
    }, QUICK);

    expect(readdirSync(dir)).toEqual(['.x.lock']);
  });

  // A file symlink needs a privilege on Windows (docs/harness.md).
  (process.platform === 'win32' ? it.skip : it)('gives up after waitMs when the path cannot be made yet holds no lock to age', async () => {
    // open 'wx' refuses the dangling link (EEXIST) while stat finds nothing behind it.
    symlinkSync(join(dir, 'nowhere'), lock);

    await expect(withFileLock(lock, async () => 'ran', QUICK)).rejects.toBeInstanceOf(LockBusyError);
  }, 2_000);

  it('fails at once when the folder is not there', async () => {
    await expect(withFileLock(join(dir, 'missing', '.x.lock'), async () => undefined, QUICK))
      .rejects.toMatchObject({ code: 'ENOENT' });
  });
});
