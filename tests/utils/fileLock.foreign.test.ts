import { spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FolderChangedError, ForeignLockError, withFileLock, type LockTiming } from '../../src/utils/fileLock';
import { exitedPid } from '../processes';

/** Longer than any test runs: a test that waits this long fails on jest's own timeout instead. */
const LONG: LockTiming = { waitMs: 600_000, pollMs: 5 };
const RANDOM = 'ab'.repeat(12);
/**
 * Windows makes a symbolic link only with a privilege, and has no FIFO.
 * The tests of a file's content and size, a folder and a hard link run there too.
 */
const posixOnly = process.platform === 'win32' ? it.skip : it;

describe('withFileLock and what tco does not make', () => {
  let dir: string;
  let lock: string;
  let breaker: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'tco-lock-'));
    lock = join(dir, '.tco-add.lock');
    breaker = `${lock}.${RANDOM}.break`;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  const deadToken = (): string => `${exitedPid()} ${RANDOM}`;

  const refusedAtOnce = async (path: string, what: string, opened: boolean): Promise<void> => {
    const ran = jest.fn();
    const err = await withFileLock(lock, ran, LONG).catch((caught: unknown) => caught);
    expect(err).toBeInstanceOf(ForeignLockError);
    expect(err).toMatchObject({ path, what, opened });
    expect(ran).not.toHaveBeenCalled();
  };

  describe('at the lock path, it fails at once and leaves it', () => {
    it('a file with other content, which it read to tell', async () => {
      writeFileSync(lock, 'unrelated content');
      await refusedAtOnce(lock, 'a file whose content is not a tco token', true);
      expect(readFileSync(lock, 'utf8')).toBe('unrelated content');
    });

    it.each([
      ['a pid of 0', `0 ${RANDOM}`],
      ['a pid past the largest', `9999999999 ${RANDOM}`],
      ['a longer random part', `${process.pid} ${RANDOM}00`],
      ['a line end', `${process.pid} ${RANDOM}\n`],
    ])('a token with %s', async (_case, content) => {
      writeFileSync(lock, content);
      await refusedAtOnce(lock, 'a file whose content is not a tco token', true);
      expect(readFileSync(lock, 'utf8')).toBe(content);
    });

    it('a large file, without opening it', async () => {
      writeFileSync(lock, `${process.pid} ${RANDOM}`.padEnd(4096, ' '));
      await refusedAtOnce(lock, 'a file larger than a tco lock', false);
    });

    it('a folder', async () => {
      mkdirSync(lock);
      await refusedAtOnce(lock, 'a folder', false);
      expect(existsSync(lock)).toBe(true);
    });

    it('a second name of another file (a hard link), though that file holds a dead tco\'s token', async () => {
      const other = join(dir, 'other');
      writeFileSync(other, deadToken());
      linkSync(other, lock);

      await refusedAtOnce(lock, 'a file with more than one hard link', false);

      expect(readdirSync(dir).sort()).toEqual(['.tco-add.lock', 'other']);
      expect(readFileSync(lock, 'utf8')).toBe(readFileSync(other, 'utf8'));
    });

    posixOnly('a symbolic link to a FIFO outside, neither followed nor removed', async () => {
      const outside = mkdtempSync(join(tmpdir(), 'tco-lock-outside-'));
      try {
        // Following the link to read the FIFO would wait for a writer forever.
        spawnSync('mkfifo', [join(outside, 'pipe')]);
        symlinkSync(join(outside, 'pipe'), lock);

        await refusedAtOnce(lock, 'a symbolic link', false);

        expect(readdirSync(dir)).toEqual(['.tco-add.lock']);
        expect(readdirSync(outside)).toEqual(['pipe']);
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    });

    posixOnly('a symbolic link to a dead token', async () => {
      const target = join(dir, 'target');
      writeFileSync(target, deadToken());
      symlinkSync(target, lock);

      await refusedAtOnce(lock, 'a symbolic link', false);

      expect(readdirSync(dir).sort()).toEqual(['.tco-add.lock', 'target']);
    });

    posixOnly('a FIFO, without waiting on it', async () => {
      spawnSync('mkfifo', [lock]);
      await refusedAtOnce(lock, 'a special file (a FIFO, socket or device)', false);
      expect(readdirSync(dir)).toEqual(['.tco-add.lock']);
    });
  });

  describe('at the breaker path of a dead lock, it fails at once and leaves both', () => {
    beforeEach(() => writeFileSync(lock, deadToken()));

    it('a file whose content is not a token', async () => {
      writeFileSync(breaker, 'unrelated content');
      await refusedAtOnce(breaker, 'a file whose content is not a tco token', true);
      expect(readdirSync(dir).sort()).toEqual(['.tco-add.lock', `.tco-add.lock.${RANDOM}.break`]);
    });

    it('a folder', async () => {
      mkdirSync(breaker);
      await refusedAtOnce(breaker, 'a folder', false);
      expect(readdirSync(dir).sort()).toEqual(['.tco-add.lock', `.tco-add.lock.${RANDOM}.break`]);
    });

    posixOnly('a FIFO', async () => {
      spawnSync('mkfifo', [breaker]);
      await refusedAtOnce(breaker, 'a special file (a FIFO, socket or device)', false);
      expect(readdirSync(dir).sort()).toEqual(['.tco-add.lock', `.tco-add.lock.${RANDOM}.break`]);
    });

    posixOnly('a symbolic link', async () => {
      symlinkSync(join(dir, 'nowhere'), breaker);
      await refusedAtOnce(breaker, 'a symbolic link', false);
      expect(readdirSync(dir).sort()).toEqual(['.tco-add.lock', `.tco-add.lock.${RANDOM}.break`]);
    });
  });

  describe('removing only what this run made', () => {
    it('leaves its breaker when, by the time it is done with the dead lock, another program put something else there', async () => {
      writeFileSync(lock, deadToken());
      const replaced = `${process.pid} ${'cd'.repeat(12)}`;
      const realUnlink = fsp.unlink;
      let deadLockRemoved = false;
      jest.spyOn(fsp, 'unlink').mockImplementation(async path => {
        await realUnlink(path);
        if (String(path) !== lock || deadLockRemoved) return;
        deadLockRemoved = true;
        writeFileSync(breaker, replaced);
      });

      expect(await withFileLock(lock, async () => 'ran', LONG)).toBe('ran');

      expect(readdirSync(dir)).toEqual([`.tco-add.lock.${RANDOM}.break`]);
      expect(readFileSync(breaker, 'utf8')).toBe(replaced);
    });

    it('removes the lock it made when its token cannot be written', async () => {
      const realOpen = fsp.open;
      jest.spyOn(fsp, 'open').mockImplementation(async (path, ...rest) => {
        const handle = await realOpen(path, ...rest);
        if (String(path) === lock) {
          jest.spyOn(handle, 'writeFile').mockImplementation(async data => {
            await handle.write(String(data).slice(0, 3));
            throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
          });
        }
        return handle;
      });

      await expect(withFileLock(lock, async () => 'ran', LONG)).rejects.toThrow('ENOSPC');
      expect(readdirSync(dir)).toEqual([]);
    });

    it('does not remove a file another program put at the lock path after its token failed to be written', async () => {
      const realOpen = fsp.open;
      jest.spyOn(fsp, 'open').mockImplementation(async (path, ...rest) => {
        const handle = await realOpen(path, ...rest);
        if (String(path) === lock) {
          jest.spyOn(handle, 'writeFile').mockImplementation(async () => {
            renameSync(lock, join(dir, 'moved'));
            writeFileSync(lock, 'another program');
            throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
          });
        }
        return handle;
      });

      await expect(withFileLock(lock, async () => 'ran', LONG)).rejects.toThrow('ENOSPC');
      expect(readFileSync(lock, 'utf8')).toBe('another program');
    });
  });

  describe('a folder that is no longer the one the lock was asked for in', () => {
    const answers = (...seq: boolean[]) => jest.fn(async () => seq.length > 1 ? seq.shift() as boolean : seq[0]);

    it('makes no lock file, and fn does not run', async () => {
      const ran = jest.fn();

      await expect(withFileLock(lock, ran, LONG, answers(false))).rejects.toMatchObject({ name: 'FolderChangedError', held: false });

      expect(ran).not.toHaveBeenCalled();
      expect(readdirSync(dir)).toEqual([]);
    });

    it('removes no dead lock and makes no breaker once it changed', async () => {
      const left = deadToken();
      writeFileSync(lock, left);

      const err = await withFileLock(lock, async () => 'ran', LONG, answers(true, false)).catch((caught: unknown) => caught);

      expect(err).toBeInstanceOf(FolderChangedError);
      expect(readdirSync(dir)).toEqual(['.tco-add.lock']);
      expect(readFileSync(lock, 'utf8')).toBe(left);
    });

    it('does not remove its own lock when it changed while fn ran, and says it held the lock', async () => {
      let during = '';
      const ran = jest.fn(async () => {
        during = readFileSync(lock, 'utf8');
      });

      const err = await withFileLock(lock, ran, LONG, answers(true, false)).catch((caught: unknown) => caught);

      expect(err).toMatchObject({ name: 'FolderChangedError', held: true });
      expect(ran).toHaveBeenCalledTimes(1);
      expect(readFileSync(lock, 'utf8')).toBe(during);
    });
  });
});
