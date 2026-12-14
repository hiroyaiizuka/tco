import { spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ForeignLockError, LockBusyError, withFileLock, type LockTiming } from '../../src/utils/fileLock';
import { askedWhetherRuns, ended, exitedPid, sleeper } from '../processes';

const QUICK: LockTiming = { waitMs: 150, pollMs: 5 };
/** Longer than any test runs: a test that waits this long fails on jest's own timeout instead. */
const LONG: LockTiming = { waitMs: 600_000, pollMs: 5 };
const RANDOM = 'ab'.repeat(12);
const posixOnly = process.platform === 'win32' ? it.skip : it;

describe('withFileLock', () => {
  let dir: string;
  let lock: string;
  const children: ChildProcess[] = [];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'tco-lock-'));
    lock = join(dir, '.tco-add.lock');
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await Promise.all(children.splice(0).map(ended));
    rmSync(dir, { recursive: true, force: true });
  });

  const held = (pid: number): string => `${pid} ${RANDOM}`;

  it('holds the lock file with its own token while fn runs and removes it after, returning what fn returns', async () => {
    let during = '';
    const result = await withFileLock(lock, async () => {
      during = readFileSync(lock, 'utf8');
      return 'ran';
    }, QUICK);

    expect(result).toBe('ran');
    expect(during).toMatch(new RegExp(`^${process.pid} [0-9a-f]{24}$`));
    expect(readdirSync(dir)).toEqual([]);
  });

  it('removes the lock file when fn throws, and passes the error on', async () => {
    await expect(withFileLock(lock, async () => {
      throw new Error('boom');
    }, QUICK)).rejects.toThrow('boom');

    expect(readdirSync(dir)).toEqual([]);
  });

  it('runs one holder at a time', async () => {
    let inside = 0;
    let most = 0;
    const order: number[] = [];
    await Promise.all(Array.from({ length: 6 }, (_, i) => withFileLock(lock, async () => {
      inside += 1;
      most = Math.max(most, inside);
      await new Promise(resolve => setImmediate(resolve));
      order.push(i);
      inside -= 1;
    }, LONG)));

    expect(most).toBe(1);
    expect(order.sort()).toEqual([0, 1, 2, 3, 4, 5]);
    expect(readdirSync(dir)).toEqual([]);
  });

  describe('a lock another process holds', () => {
    it('is never taken while its holder runs: LockBusyError after waitMs, the lock as it was', async () => {
      const holder = sleeper();
      children.push(holder);
      writeFileSync(lock, held(holder.pid as number));
      const ran = jest.fn();

      const err = await withFileLock(lock, ran, QUICK).catch((caught: unknown) => caught);

      expect(err).toBeInstanceOf(LockBusyError);
      expect((err as LockBusyError).holder).toEqual({ kind: 'process', pid: holder.pid, runs: true, breaker: `${lock}.${RANDOM}.break` });
      expect(ran).not.toHaveBeenCalled();
      expect(readFileSync(lock, 'utf8')).toBe(held(holder.pid as number));
      expect(readdirSync(dir)).toEqual(['.tco-add.lock']);
    });

    it('is taken once its holder has ended, and not before', async () => {
      const holder = sleeper();
      children.push(holder);
      writeFileSync(lock, held(holder.pid as number));
      const seen = askedWhetherRuns(holder.pid as number);
      let ranWhileHolderRan: boolean | undefined;
      let holderEnded = false;

      const run = withFileLock(lock, async () => {
        ranWhileHolderRan = !holderEnded;
        return 'ran';
      }, LONG);
      await seen;
      await ended(holder);
      holderEnded = true;

      expect(await run).toBe('ran');
      expect(ranWhileHolderRan).toBe(false);
      expect(readdirSync(dir)).toEqual([]);
    });

    it('is removed and taken at once when its holder no longer runs', async () => {
      writeFileSync(lock, held(exitedPid()));

      expect(await withFileLock(lock, async () => readFileSync(lock, 'utf8'), LONG)).toMatch(new RegExp(`^${process.pid} `));
      expect(readdirSync(dir)).toEqual([]);
    });

    it('is removed and taken at once when its pid is this process\'s but the token is not one this process holds', async () => {
      // An earlier tco the system gave this pid was killed holding it.
      writeFileSync(lock, held(process.pid));

      const during = await withFileLock(lock, async () => readFileSync(lock, 'utf8'), LONG);

      expect(during).toMatch(new RegExp(`^${process.pid} [0-9a-f]{24}$`));
      expect(during).not.toBe(held(process.pid));
      expect(readdirSync(dir)).toEqual([]);
    });

    it('is not taken by another lock of this process while this process holds it', async () => {
      let letGo = (): void => undefined;
      let entered = (): void => undefined;
      const inside = new Promise<void>(resolve => {
        entered = resolve;
      });
      const first = withFileLock(lock, () => new Promise<string>(resolve => {
        letGo = () => resolve('first');
        entered();
      }), LONG);
      await inside;
      const heldToken = readFileSync(lock, 'utf8');

      const second = await withFileLock(lock, async () => 'second', QUICK).catch((caught: unknown) => caught);
      const stillHeld = readFileSync(lock, 'utf8');
      letGo();

      expect(second).toBeInstanceOf(LockBusyError);
      expect(stillHeld).toBe(heldToken);
      expect(await first).toBe('first');
      expect(readdirSync(dir)).toEqual([]);
    });

    it('counts a holder the system will not let this process signal (EPERM) as running', async () => {
      const pid = exitedPid();
      writeFileSync(lock, held(pid));
      jest.spyOn(process, 'kill').mockImplementation(() => {
        throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
      });

      await expect(withFileLock(lock, async () => 'ran', QUICK)).rejects.toBeInstanceOf(LockBusyError);
      expect(readFileSync(lock, 'utf8')).toBe(held(pid));
    });

    it('waits on an empty lock file (made a moment ago, or left by a holder killed right then), and leaves it', async () => {
      writeFileSync(lock, '');

      const err = await withFileLock(lock, async () => 'ran', QUICK).catch((caught: unknown) => caught);

      expect(err).toBeInstanceOf(LockBusyError);
      expect((err as LockBusyError).holder).toEqual({ kind: 'no-token' });
      expect(readFileSync(lock, 'utf8')).toBe('');
    });

    it.each(['4242', '4242 ', `4242 ${'ab'.repeat(5)}`])('waits on a token its holder is still writing (%p), and leaves it', async content => {
      writeFileSync(lock, content);

      const err = await withFileLock(lock, async () => 'ran', QUICK).catch((caught: unknown) => caught);

      expect(err).toBeInstanceOf(LockBusyError);
      expect((err as LockBusyError).holder).toEqual({ kind: 'no-token' });
      expect(readFileSync(lock, 'utf8')).toBe(content);
    });

    it('says the lock changed hands when, past the wait, it removed a dead lock and another took the path first', async () => {
      writeFileSync(lock, held(exitedPid()));
      const holder = sleeper();
      children.push(holder);
      const realUnlink = fsp.unlink;
      jest.spyOn(fsp, 'unlink').mockImplementation(async path => {
        await realUnlink(path);
        if (String(path) === lock) writeFileSync(lock, held(holder.pid as number));
      });

      const err = await withFileLock(lock, async () => 'ran', { waitMs: 0, pollMs: 5 }).catch((caught: unknown) => caught);

      expect(err).toBeInstanceOf(LockBusyError);
      expect((err as LockBusyError).holder).toEqual({ kind: 'changing' });
      expect(readFileSync(lock, 'utf8')).toBe(held(holder.pid as number));
    });

    it('says the lock changed hands when it was free at the last look but another took it first', async () => {
      const holder = sleeper();
      children.push(holder);
      writeFileSync(lock, held(holder.pid as number));
      const realLstat = fsp.lstat;
      // Each look finds the path free, and each try to make it finds another's lock there.
      jest.spyOn(fsp, 'lstat').mockImplementation(async (path, ...rest) => {
        if (String(path) === lock) throw Object.assign(new Error('gone'), { code: 'ENOENT' });
        return realLstat(path, ...rest);
      });

      const err = await withFileLock(lock, async () => 'ran', QUICK).catch((caught: unknown) => caught);

      expect(err).toBeInstanceOf(LockBusyError);
      expect((err as LockBusyError).holder).toEqual({ kind: 'changing' });
      expect(readFileSync(lock, 'utf8')).toBe(held(holder.pid as number));
    });

    it('is not removed while another waiter is removing it: the breaker it left keeps the lock, and both stay', async () => {
      const pid = exitedPid();
      writeFileSync(lock, held(pid));
      writeFileSync(`${lock}.${RANDOM}.break`, `${pid} ${'cd'.repeat(12)}`);

      const err = await withFileLock(lock, async () => 'ran', QUICK).catch((caught: unknown) => caught);

      expect(err).toBeInstanceOf(LockBusyError);
      expect((err as LockBusyError).holder).toEqual({ kind: 'process', pid, runs: false, breaker: `${lock}.${RANDOM}.break` });
      expect(readdirSync(dir).sort()).toEqual(['.tco-add.lock', `.tco-add.lock.${RANDOM}.break`]);
    });

    it('is removed though a breaker of an earlier lock is left: each breaker names its own lock', async () => {
      writeFileSync(lock, held(exitedPid()));
      const earlier = `${lock}.${'ef'.repeat(12)}.break`;
      writeFileSync(earlier, 'left by a waiter killed long ago');

      expect(await withFileLock(lock, async () => 'ran', LONG)).toBe('ran');
      expect(readdirSync(dir)).toEqual([`.tco-add.lock.${'ef'.repeat(12)}.break`]);
    });

    it('never removes a lock made after it judged the old one dead', async () => {
      writeFileSync(lock, held(exitedPid()));
      const newHolder = sleeper();
      children.push(newHolder);
      const fresh = `${newHolder.pid} ${'12'.repeat(12)}`;
      const realOpen = fsp.open;
      jest.spyOn(fsp, 'open').mockImplementation(async (path, ...rest) => {
        const handle = await realOpen(path, ...rest);
        // Between this waiter's look and its breaker, another removed the dead lock and a new holder made one.
        if (String(path).endsWith('.break')) writeFileSync(lock, fresh);
        return handle;
      });

      await expect(withFileLock(lock, async () => 'ran', QUICK)).rejects.toBeInstanceOf(LockBusyError);
      expect(readFileSync(lock, 'utf8')).toBe(fresh);
      expect(readdirSync(dir)).toEqual(['.tco-add.lock']);
    });
  });

  describe('something at the lock path that tco did not make', () => {
    const expectLeftAlone = async (what: string): Promise<void> => {
      const err = await withFileLock(lock, async () => 'ran', LONG).catch((caught: unknown) => caught);
      expect(err).toBeInstanceOf(ForeignLockError);
      expect((err as ForeignLockError).what).toBe(what);
    };

    it('fails at once on a file with other content, and leaves it', async () => {
      writeFileSync(lock, 'unrelated content');
      await expectLeftAlone('a file tco did not make');
      expect(readFileSync(lock, 'utf8')).toBe('unrelated content');
    });

    it.each([
      ['a pid of 0', `0 ${RANDOM}`],
      ['a pid past the largest', `9999999999 ${RANDOM}`],
      ['a longer random part', `${process.pid} ${RANDOM}00`],
      ['a line end', `${process.pid} ${RANDOM}\n`],
    ])('fails at once on a token with %s, and leaves it', async (_case, content) => {
      writeFileSync(lock, content);
      await expectLeftAlone('a file tco did not make');
      expect(readFileSync(lock, 'utf8')).toBe(content);
    });

    it('fails at once on a large file without reading it all', async () => {
      writeFileSync(lock, `${process.pid} ${RANDOM}`.padEnd(4096, ' '));
      await expectLeftAlone('a file tco did not make');
    });

    it('fails at once on a folder, and leaves it', async () => {
      mkdirSync(lock);
      await expectLeftAlone('a folder');
      expect(existsSync(lock)).toBe(true);
    });

    posixOnly('fails at once on a symbolic link to a file outside, without reading or removing either', async () => {
      const outside = mkdtempSync(join(tmpdir(), 'tco-lock-outside-'));
      try {
        // A FIFO: following the link to read it would wait for a writer forever.
        spawnSync('mkfifo', [join(outside, 'pipe')]);
        symlinkSync(join(outside, 'pipe'), lock);

        await expectLeftAlone('a symbolic link');

        expect(readdirSync(dir)).toEqual(['.tco-add.lock']);
        expect(readdirSync(outside)).toEqual(['pipe']);
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    });

    posixOnly('fails at once on a symbolic link to a dead token, and removes neither', async () => {
      const target = join(dir, 'target');
      writeFileSync(target, held(exitedPid()));
      symlinkSync(target, lock);

      await expectLeftAlone('a symbolic link');

      expect(readdirSync(dir).sort()).toEqual(['.tco-add.lock', 'target']);
    });

    posixOnly('fails at once on a FIFO without waiting on it', async () => {
      spawnSync('mkfifo', [lock]);
      await expectLeftAlone('a special file (a FIFO, socket or device)');
      expect(readdirSync(dir)).toEqual(['.tco-add.lock']);
    });
  });

  it('leaves a lock another run holds by the time it releases: it removes only its own', async () => {
    const other = `${process.pid} ${'34'.repeat(12)}`;

    await withFileLock(lock, async () => {
      writeFileSync(lock, other);
    }, QUICK);

    expect(readFileSync(lock, 'utf8')).toBe(other);
  });

  it('fails at once when the folder is not there', async () => {
    await expect(withFileLock(join(dir, 'missing', '.tco-add.lock'), async () => 'ran', LONG)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  describe('on Windows', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor;
    const refused = () => Object.assign(new Error('EPERM: operation not permitted, open'), { code: 'EPERM' });

    beforeEach(() => Object.defineProperty(process, 'platform', { value: 'win32' }));
    afterEach(() => Object.defineProperty(process, 'platform', platform));

    it('waits as for a holder while a lock file refuses to open, and says Windows would not open it', async () => {
      writeFileSync(lock, held(process.pid));
      jest.spyOn(fsp, 'open').mockRejectedValue(refused());

      const err = await withFileLock(lock, async () => 'ran', QUICK).catch((caught: unknown) => caught);

      expect(err).toBeInstanceOf(LockBusyError);
      expect((err as LockBusyError).holder).toEqual({ kind: 'unopenable' });
      expect(readFileSync(lock, 'utf8')).toBe(held(process.pid));
    });

    it('fails at once when the folder refuses the lock file and nothing is there (no right to write in it)', async () => {
      const open = jest.spyOn(fsp, 'open').mockRejectedValue(refused());

      await expect(withFileLock(lock, async () => 'ran', LONG)).rejects.toMatchObject({ code: 'EPERM' });
      expect(open).toHaveBeenCalledTimes(2);
    });

    it('tries a dead lock that refuses to be removed for a moment again, then takes it', async () => {
      writeFileSync(lock, held(exitedPid()));
      const realUnlink = fsp.unlink;
      jest.spyOn(fsp, 'unlink')
        .mockRejectedValueOnce(Object.assign(new Error('EBUSY: resource busy or locked, unlink'), { code: 'EBUSY' }))
        .mockImplementation(realUnlink);

      expect(await withFileLock(lock, async () => 'ran', LONG)).toBe('ran');
      expect(readdirSync(dir)).toEqual([]);
    });
  });
});
