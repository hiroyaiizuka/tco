import { existsSync } from 'node:fs';
import fsp, { mkdtemp, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keepFileAs } from '../../src/utils/keptFile';

describe('keepFileAs', () => {
  let dir = '';
  /** Long enough for the next change to a file to get another timestamp. */
  const nextTick = () => new Promise(resolve => setTimeout(resolve, 20));
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'tco-kept-'));
    await writeFile(join(dir, 'note.md'), 'before', 'utf-8');
    await nextTick();
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  it('does not take a later file that got the inode number of the kept one for it', async () => {
    const keptPath = join(dir, '.kept');
    const lstat = fsp.lstat;
    const { ino } = await lstat(join(dir, 'note.md'), { bigint: true });
    const kept = await keepFileAs(join(dir, 'note.md'), keptPath);
    await unlink(keptPath);
    await writeFile(keptPath, 'unrelated', 'utf-8');
    // Its birth time is set here: NTFS hands a name made again within 15 seconds the birth time of the removed file.
    jest.spyOn(fsp, 'lstat').mockImplementation((async (path: string) => {
      const info = await lstat(path, { bigint: true });
      return Object.assign(info, { ino, birthtimeNs: info.birthtimeNs + 1_000_000_000n });
    }) as never);

    expect(await kept.isKept()).toBe(false);
    await expect(kept.putBack()).rejects.toThrow('the note as it was before is not in .kept any more');
    await kept.release();

    expect(await readFile(join(dir, 'note.md'), 'utf-8')).toBe('before');
    expect(await readFile(keptPath, 'utf-8')).toBe('unrelated');
  });

  it.each(['putBack', 'release'] as const)('knows the kept file where Node gives the change time as the birth time (%s)', async last => {
    const lstat = fsp.lstat;
    jest.spyOn(fsp, 'lstat').mockImplementation((async (path: string) => {
      const info = await lstat(path, { bigint: true });
      return Object.assign(info, { birthtimeNs: info.ctimeNs });
    }) as never);
    const kept = await keepFileAs(join(dir, 'note.md'), join(dir, '.kept'));
    await nextTick();
    await writeFile(join(dir, 'new.md'), 'after', 'utf-8');
    await rename(join(dir, 'new.md'), join(dir, 'note.md'));

    await kept[last]();

    expect(await readFile(join(dir, 'note.md'), 'utf-8')).toBe(last === 'putBack' ? 'before' : 'after');
    expect(existsSync(join(dir, '.kept'))).toBe(false);
  });

  it('leaves no second name when it cannot tell which file it kept', async () => {
    jest.spyOn(fsp, 'lstat').mockRejectedValue(Object.assign(new Error('EIO: i/o error, lstat'), { code: 'EIO' }));

    await expect(keepFileAs(join(dir, 'note.md'), join(dir, '.kept'))).rejects.toThrow('EIO: i/o error, lstat');

    expect(existsSync(join(dir, '.kept'))).toBe(false);
  });
});
