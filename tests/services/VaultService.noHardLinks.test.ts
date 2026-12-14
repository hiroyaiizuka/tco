import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VaultService } from '../../src/services/VaultService';

describe('VaultService.createFile', () => {
  let tempRoot: string;
  let vaultRoot: string;
  let vault: VaultService;

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'tco-vault-create-'));
    vaultRoot = join(tempRoot, 'vault');
    await mkdir(join(vaultRoot, 'TaskChute', 'Log'), { recursive: true });
    vault = new VaultService(vaultRoot);
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  describe('where the file system has no hard links', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fsPromises = require('node:fs/promises') as typeof import('node:fs/promises');
    const target = () => join(vaultRoot, 'TaskChute', 'Log', '2026-12-state.json');
    let linkSpy: jest.SpyInstance;

    beforeEach(() => {
      linkSpy = jest.spyOn(fsPromises, 'link').mockRejectedValue(Object.assign(new Error('ENOTSUP: operation not supported'), { code: 'ENOTSUP' }));
    });
    afterEach(() => jest.restoreAllMocks());

    it('lets a reader see no file, an empty one or the whole file, never part of it', async () => {
      const realRename = fsPromises.rename;
      const seenBeforeRename: string[] = [];
      jest.spyOn(fsPromises, 'rename').mockImplementation(async (from, to) => {
        seenBeforeRename.push(await readFile(target(), 'utf-8'));
        return realRename(from, to);
      });

      expect(await vault.createFile('TaskChute/Log/2026-12-state.json', '{"days":{}}')).toBe(true);

      expect(linkSpy).toHaveBeenCalledTimes(1);
      expect(seenBeforeRename).toEqual(['']);
      expect(await readFile(target(), 'utf-8')).toBe('{"days":{}}');
      expect(await readdir(join(vaultRoot, 'TaskChute', 'Log'))).toEqual(['2026-12-state.json']);
    });

    it('leaves no file when the whole file cannot take the place of its empty claim', async () => {
      jest.spyOn(fsPromises, 'rename').mockRejectedValue(Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' }));

      await expect(vault.createFile('TaskChute/Log/2026-12-state.json', '{"days":{}}')).rejects.toThrow('EIO');

      expect(await readdir(join(vaultRoot, 'TaskChute', 'Log'))).toEqual([]);
    });

    it('leaves a file another writer put at the path meanwhile', async () => {
      jest.spyOn(fsPromises, 'rename').mockImplementation(async () => {
        await writeFile(target(), 'another writer', 'utf-8');
        throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' });
      });

      await expect(vault.createFile('TaskChute/Log/2026-12-state.json', '{"days":{}}')).rejects.toThrow('EIO');

      expect(await readFile(target(), 'utf-8')).toBe('another writer');
    });

    it('removes its empty claim when it cannot look at it', async () => {
      const realOpen = fsPromises.open;
      jest.spyOn(fsPromises, 'open').mockImplementation(async (path, ...rest) => {
        const handle = await realOpen(path, ...rest);
        if (path === target()) jest.spyOn(handle, 'stat').mockRejectedValue(Object.assign(new Error('ESTALE: stale file handle, fstat'), { code: 'ESTALE' }));
        return handle;
      });

      await expect(vault.createFile('TaskChute/Log/2026-12-state.json', '{"days":{}}')).rejects.toThrow('ESTALE');

      expect(await readdir(join(vaultRoot, 'TaskChute', 'Log'))).toEqual([]);
    });

    describe('on Windows', () => {
      const platform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor;
      beforeEach(() => Object.defineProperty(process, 'platform', { value: 'win32' }));
      afterEach(() => Object.defineProperty(process, 'platform', platform));

      it.each(['EPERM', 'EACCES', 'EBUSY'])('tries again while another process has the claim open (%s), then puts the whole file', async code => {
        const realRename = fsPromises.rename;
        let refusals = 2;
        const renameSpy = jest.spyOn(fsPromises, 'rename').mockImplementation(async (from, to) => {
          if (refusals-- > 0) throw Object.assign(new Error(`${code}: in use, rename`), { code });
          return realRename(from, to);
        });

        expect(await vault.createFile('TaskChute/Log/2026-12-state.json', '{"days":{}}')).toBe(true);

        expect(renameSpy).toHaveBeenCalledTimes(3);
        expect(await readFile(target(), 'utf-8')).toBe('{"days":{}}');
        expect(await readdir(join(vaultRoot, 'TaskChute', 'Log'))).toEqual(['2026-12-state.json']);
      });
    });
  });
});
