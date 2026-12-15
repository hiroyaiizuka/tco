import { existsSync } from 'node:fs';
import fsp, { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keepFileAs } from '../../src/utils/keptFile';

describe('keepFileAs', () => {
  let dir = '';
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'tco-kept-'));
    await writeFile(join(dir, 'note.md'), 'before', 'utf-8');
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
    await new Promise(resolve => setTimeout(resolve, 20));
    await writeFile(keptPath, 'unrelated', 'utf-8');
    jest.spyOn(fsp, 'lstat').mockImplementation((async (path: string) =>
      Object.assign(await lstat(path, { bigint: true }), { ino })) as never);

    expect(await kept.isKept()).toBe(false);
    await expect(kept.putBack()).rejects.toThrow('the note as it was before is not in .kept any more');
    await kept.release();

    expect(await readFile(join(dir, 'note.md'), 'utf-8')).toBe('before');
    expect(await readFile(keptPath, 'utf-8')).toBe('unrelated');
  });

  it('leaves no second name when it cannot tell which file it kept', async () => {
    jest.spyOn(fsp, 'lstat').mockRejectedValue(Object.assign(new Error('EIO: i/o error, lstat'), { code: 'EIO' }));

    await expect(keepFileAs(join(dir, 'note.md'), join(dir, '.kept'))).rejects.toThrow('EIO: i/o error, lstat');

    expect(existsSync(join(dir, '.kept'))).toBe(false);
  });
});
