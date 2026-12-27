import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync, type PathLike, type StatOptions, type Stats } from 'node:fs';
import fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VaultService } from '../../src/services/VaultService';
import { birthMs, DAY_MS, fileTimes, itOnMac, setBirthTime, setExactMtime } from '../birthTime';
import { itWithPosixPermissions } from '../permissions';

const FOLDER = 'TaskChute/Task';
const NAME = '会議.md';
const NOTE = `${FOLDER}/${NAME}`;

const WRITES: Array<[name: string, write: (vault: VaultService, content: string) => Promise<void>]> = [
  ['writeFile', (vault, content) => vault.writeFile(NOTE, content)],
  ['writeFileIfUnchanged', async (vault, content) => {
    await vault.writeFileIfUnchanged(NOTE, content, await vault.readFileWithSnapshot(NOTE));
  }],
];

/** LEV-520: the plugin and tco list a task without target_date on the day its file was made. */
describe('the birth time of a note VaultService rewrites', () => {
  let root: string;
  let path: string;
  let vault: VaultService;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'tco-birth-'));
    mkdirSync(join(root, FOLDER), { recursive: true });
    path = join(root, 'TaskChute', 'Task', NAME);
    writeFileSync(path, 'old');
    vault = new VaultService(root);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  const names = (): string[] => readdirSync(join(root, FOLDER));

  /** What the disk gives a file written now: some disks go by a coarser clock than Date.now(). */
  const diskTime = (): number => {
    const probe = join(root, 'probe');
    writeFileSync(probe, '');
    return statSync(probe).mtimeMs;
  };

  /** Run `write`; the note's mtime must then be a time of that run. */
  const writtenNow = async (write: () => Promise<void>): Promise<void> => {
    const from = diskTime();
    await write();
    const to = diskTime();
    const { mtimeMs } = statSync(path);
    expect([mtimeMs >= from, mtimeMs <= to]).toEqual([true, true]);
  };

  const refused = (): Error => Object.assign(new Error('EPERM: operation not permitted, utime'), { code: 'EPERM' });

  /** The note's stat reports this birth time. */
  const reportBirth = (birthtimeMs: number): void => {
    const real = fsp.stat;
    jest.spyOn(fsp, 'stat').mockImplementation((async (file: PathLike, options?: StatOptions) => {
      const info = await real(file, options);
      if (String(file).endsWith(NAME) && statSync(file).ino === statSync(path).ino) (info as Stats).birthtimeMs = birthtimeMs;
      return info;
    }) as typeof fsp.stat);
  };

  describe.each(WRITES)('%s', (_name, write) => {
    itOnMac('stays, and the mtime is the time of the write', async () => {
      const made = Date.now() - 2 * DAY_MS;
      setBirthTime(path, made);

      await writtenNow(() => write(vault, 'new'));

      expect(readFileSync(path, 'utf8')).toBe('new');
      expect(birthMs(path)).toBe(made);
      expect(names()).toEqual([NAME]);
    });

    // Obsidian compares the size and the mtime rounded to a millisecond, so one millisecond too few hides this write.
    itOnMac('stays, and the mtime keeps its rounded millisecond, when the write ends on half a millisecond', async () => {
      setBirthTime(path, 1797179863310);
      utimesSync(path, 1797352663.3101366, 1797352663.3101366);
      const before = Math.round(statSync(path).mtimeMs);
      const real = fsp.chmod;
      let left: number | undefined;
      jest.spyOn(fsp, 'chmod').mockImplementationOnce(async (file, mode) => {
        await real(file, mode);
        setExactMtime(String(file), 1797352663310.5);
        left = statSync(file).mtimeMs;
      });

      await write(vault, 'new');

      expect(left).toBe(1797352663310.5);
      expect([before, Math.round(statSync(path).mtimeMs)]).toEqual([1797352663310, 1797352663311]);
      expect(birthMs(path)).toBe(1797179863310);
    });

    itOnMac('keeps its rounded millisecond through one rewrite after another, from half a millisecond', async () => {
      setExactMtime(path, 1797179863310.5);
      expect(statSync(path).birthtimeMs).toBe(1797179863310.5);

      const made: number[] = [];
      for (const text of ['a', 'b', 'c', 'd', 'e']) {
        await write(vault, text);
        made.push(birthMs(path));
      }

      expect(made).toEqual([1797179863311, 1797179863311, 1797179863311, 1797179863311, 1797179863311]);
    });

    itOnMac('is given up, and the note still written, where no time can be set', async () => {
      setBirthTime(path, Date.now() - 2 * DAY_MS);
      const from = Date.now();
      jest.spyOn(fsp, 'utimes').mockRejectedValue(refused());

      await writtenNow(() => write(vault, 'new'));

      expect(readFileSync(path, 'utf8')).toBe('new');
      expect(birthMs(path)).toBeGreaterThanOrEqual(from);
      expect(names()).toEqual([NAME]);
    });

    itOnMac('is given up where no time can be set and the disk itself moves the mtime a little later', async () => {
      setBirthTime(path, Date.now() - 2 * DAY_MS);
      const from = diskTime();
      const real = fsp.utimes;
      jest.spyOn(fsp, 'utimes').mockImplementation(async file => {
        const later = (Date.now() + 5) / 1000;
        await real(file, later, later);
        throw refused();
      });

      await write(vault, 'new');

      expect(readFileSync(path, 'utf8')).toBe('new');
      expect(statSync(path).mtimeMs).toBeGreaterThanOrEqual(from);
      expect(names()).toEqual([NAME]);
    });

    /** The `nth` stat of the temp file fails. */
    const failTempStat = (nth: number): void => {
      const real = fsp.stat;
      let seen = 0;
      jest.spyOn(fsp, 'stat').mockImplementation((async (file: PathLike, options?: StatOptions) => {
        if (String(file).includes('.tmp-') && (seen += 1) === nth) throw Object.assign(new Error('EIO'), { code: 'EIO' });
        return real(file, options);
      }) as typeof fsp.stat);
    };

    itOnMac('is given up, and the note still written, when tco cannot stat its temp file', async () => {
      setBirthTime(path, Date.now() - 2 * DAY_MS);
      failTempStat(1);

      await writtenNow(() => write(vault, 'new'));

      expect(readFileSync(path, 'utf8')).toBe('new');
      expect(names()).toEqual([NAME]);
    });

    itOnMac('fails the write, with the old note as it was, when tco cannot tell whether a failed time took effect', async () => {
      setBirthTime(path, Date.now() - 2 * DAY_MS);
      const before = fileTimes(path);
      jest.spyOn(fsp, 'utimes').mockRejectedValueOnce(refused());
      failTempStat(2);

      await expect(write(vault, 'new')).rejects.toMatchObject({ code: 'EIO' });

      expect(readFileSync(path, 'utf8')).toBe('old');
      expect(fileTimes(path)).toEqual(before);
      expect(names()).toEqual([NAME]);
    });

    itOnMac('never leaves the note with an old mtime when setting it fails after it took effect', async () => {
      setBirthTime(path, Date.now() - 2 * DAY_MS);
      const real = fsp.utimes;
      const utimes = jest.spyOn(fsp, 'utimes').mockImplementationOnce(async (...args) => {
        await real(...args);
        throw refused();
      });

      await writtenNow(() => write(vault, 'new'));

      expect(readFileSync(path, 'utf8')).toBe('new');
      expect(names()).toEqual([NAME]);
      expect(utimes).toHaveBeenCalledTimes(2);
    });

    itOnMac('fails the write, with the old note as it was, when the mtime cannot be set again', async () => {
      setBirthTime(path, Date.now() - 2 * DAY_MS);
      const before = fileTimes(path);
      const real = fsp.utimes;
      jest.spyOn(fsp, 'utimes').mockRejectedValue(refused()).mockImplementationOnce(real);

      await expect(write(vault, 'new')).rejects.toMatchObject({ code: 'EPERM' });

      expect(readFileSync(path, 'utf8')).toBe('old');
      expect(fileTimes(path)).toEqual(before);
      expect(names()).toEqual([NAME]);
    });

    it.each<[what: string, code: string, fail: (error: Error) => void]>([
      ['the disk is full halfway through the new text', 'ENOSPC', error => {
        const real = fsp.writeFile;
        jest.spyOn(fsp, 'writeFile').mockImplementationOnce(async (file, data, options) => {
          await real(file, String(data).slice(0, 1), options);
          throw error;
        });
      }],
      ['the folder refuses the rename', 'EACCES', error => jest.spyOn(fsp, 'rename').mockRejectedValueOnce(error)],
    ])('stays with the old note, and no temp file does, when %s', async (_what, code, fail) => {
      if (process.platform === 'darwin') setBirthTime(path, Date.now() - 2 * DAY_MS);
      const before = fileTimes(path);
      fail(Object.assign(new Error(code), { code }));

      await expect(write(vault, 'new')).rejects.toMatchObject({ code });

      expect(readFileSync(path, 'utf8')).toBe('old');
      expect(fileTimes(path)).toEqual(before);
      expect(names()).toEqual([NAME]);
    });

    // On Windows, the tests above of a full disk and a refused rename run in place of this one.
    itWithPosixPermissions('stays with the old note when tco may not write to its folder', async () => {
      const before = fileTimes(path);
      chmodSync(join(root, FOLDER), 0o555);

      try {
        await expect(write(vault, 'new')).rejects.toMatchObject({ code: 'EACCES' });
      } finally {
        chmodSync(join(root, FOLDER), 0o755);
      }

      expect(readFileSync(path, 'utf8')).toBe('old');
      expect(fileTimes(path)).toEqual(before);
      expect(names()).toEqual([NAME]);
    });

    it.each([
      ['0, which stands for none', () => 0],
      ['later than now', () => Date.now() + DAY_MS],
    ])('is left alone when it is %s', async (_what, reported) => {
      const utimes = jest.spyOn(fsp, 'utimes');
      reportBirth(reported());
      const from = Date.now();

      await writtenNow(() => write(vault, 'new'));

      expect(readFileSync(path, 'utf8')).toBe('new');
      expect(utimes.mock.calls).toEqual([]);
      if (process.platform === 'darwin') expect(birthMs(path)).toBeGreaterThanOrEqual(from);
    });

    describe.each(['linux', 'win32'])('on %s', platform => {
      const real = process.platform;
      beforeEach(() => Object.defineProperty(process, 'platform', { value: platform }));
      afterEach(() => Object.defineProperty(process, 'platform', { value: real }));

      it('is not carried: the note is written whole and no time is set', async () => {
        const utimes = jest.spyOn(fsp, 'utimes');
        reportBirth(Date.now() - 2 * DAY_MS);

        await writtenNow(() => write(vault, 'new'));

        expect(readFileSync(path, 'utf8')).toBe('new');
        expect(names()).toEqual([NAME]);
        expect(utimes.mock.calls).toEqual([]);
      });
    });
  });

  itOnMac('is carried before the last check: what another writer saves meanwhile stays', async () => {
    setBirthTime(path, Date.now() - 2 * DAY_MS);
    const snapshot = await vault.readFileWithSnapshot(NOTE);
    const real = fsp.utimes;
    jest.spyOn(fsp, 'utimes').mockImplementationOnce(real).mockImplementationOnce(async (...args) => {
      await real(...args);
      writeFileSync(path, 'Obsidian');
    });

    await expect(vault.writeFileIfUnchanged(NOTE, 'new', snapshot)).rejects.toMatchObject({ code: 'conflict' });

    expect(readFileSync(path, 'utf8')).toBe('Obsidian');
    expect(names()).toEqual([NAME]);
  });

  it('does not hide a write from a reader of the version before it, however close, at the same size', async () => {
    if (process.platform === 'darwin') setBirthTime(path, Date.now() - 2 * DAY_MS);
    for (let round = 100; round < 150; round += 1) {
      const snapshot = await vault.readFileWithSnapshot(NOTE);
      await vault.writeFile(NOTE, `a${round}`);
      await expect(vault.writeFileIfUnchanged(NOTE, `b${round}`, snapshot)).rejects.toMatchObject({ code: 'conflict' });
      expect(readFileSync(path, 'utf8')).toBe(`a${round}`);
    }
  });

  // Only the mtime tells these apart, and other disks keep it too coarsely for two writes this close.
  itOnMac('does not hide two writes that end in the same text', async () => {
    setBirthTime(path, Date.now() - 2 * DAY_MS);
    for (let round = 0; round < 50; round += 1) {
      const snapshot = await vault.readFileWithSnapshot(NOTE);
      await vault.writeFile(NOTE, 'new');
      await vault.writeFile(NOTE, snapshot.content);
      await expect(vault.writeFileIfUnchanged(NOTE, 'late', snapshot)).rejects.toMatchObject({ code: 'conflict' });
    }
  });
});
