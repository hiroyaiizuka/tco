import { VaultService } from '../../src/services/VaultService';
import { resolve as pathResolve } from 'path';
import { chmod, lstat, mkdtemp, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { itUnlessRoot, itWithPosixPermissions } from '../permissions';

describe('VaultService', () => {
  describe('resolve - relative vault path', () => {
    it('should work correctly when vault path is relative', () => {
      // Simulate: --vault tests/fixtures/vault (relative)
      const vault = new VaultService('tests/fixtures/vault');
      // Internal resolve should NOT throw for valid paths
      expect(() => vault.resolve('TaskChute/Task/test.md')).not.toThrow();
    });

    it('should resolve correctly with relative vault path', () => {
      const vault = new VaultService('tests/fixtures/vault');
      const expected = pathResolve('tests/fixtures/vault', 'TaskChute/Task/test.md');
      expect(vault.resolve('TaskChute/Task/test.md')).toBe(expected);
    });
  });

  describe('resolve - path traversal prevention', () => {
    // An absolute path on this OS: /tmp/vault, or D:\tmp\vault on Windows (the current drive).
    const VAULT = pathResolve('/tmp/vault');

    it('should resolve normal relative paths', () => {
      const vault = new VaultService('/tmp/vault');
      expect(vault.resolve('TaskChute/Task/test.md')).toBe(join(VAULT, 'TaskChute', 'Task', 'test.md'));
    });

    it('should reject paths that escape vault via ..', () => {
      const vault = new VaultService('/tmp/vault');
      expect(() => vault.resolve('../../etc/passwd')).toThrow('Path traversal detected');
    });

    it('should reject paths that resolve to sibling directory with shared prefix', () => {
      // This is the key attack vector: /tmp/vault resolves /tmp/vault2/secret.md
      // which passes a naive startsWith('/tmp/vault') check
      const vault = new VaultService('/tmp/vault');
      expect(() => vault.resolve('../vault2/secret.md')).toThrow('Path traversal detected');
    });

    it('should allow vault root itself', () => {
      const vault = new VaultService('/tmp/vault');
      // Resolving '.' should return the vault path itself
      expect(vault.resolve('.')).toBe(VAULT);
    });

    it('should allow nested paths', () => {
      const vault = new VaultService('/tmp/vault');
      expect(vault.resolve('a/b/../c')).toBe(join(VAULT, 'a', 'c'));
    });

    it('should reject paths that normalize to outside even with .. in the middle', () => {
      const vault = new VaultService('/tmp/vault');
      expect(() => vault.resolve('a/../../outside')).toThrow('Path traversal detected');
    });

    it('should allow nested paths when vault root is filesystem root', () => {
      const vault = new VaultService('/');
      expect(vault.resolve('tmp/vault/test.md')).toBe(join(VAULT, 'test.md'));
    });

    it('should reject symlink paths that point outside the vault', async () => {
      const tempRoot = await mkdtemp(join(tmpdir(), 'tco-vault-symlink-'));
      const vaultRoot = join(tempRoot, 'vault');
      const outsideDir = join(tempRoot, 'outside');

      try {
        await mkdir(join(vaultRoot, '.obsidian'), { recursive: true });
        await mkdir(join(vaultRoot, 'TaskChute'), { recursive: true });
        await mkdir(outsideDir, { recursive: true });
        await symlink(outsideDir, join(vaultRoot, 'TaskChute', 'Task'));

        const vault = new VaultService(vaultRoot);
        expect(() => vault.resolve('TaskChute/Task/evil.md')).toThrow('Path traversal detected');
      } finally {
        await rm(tempRoot, { recursive: true, force: true });
      }
    });
  });

  describe('moveToTrash', () => {
    it('should keep existing trash file and move with a unique name on collision', async () => {
      const tempRoot = await mkdtemp(join(tmpdir(), 'tco-vault-trash-'));
      const vaultRoot = join(tempRoot, 'vault');

      try {
        await mkdir(join(vaultRoot, 'TaskChute', 'Task'), { recursive: true });
        await mkdir(join(vaultRoot, '.trash'), { recursive: true });

        await writeFile(join(vaultRoot, '.trash', 'task.md'), 'older-trash', 'utf-8');
        await writeFile(join(vaultRoot, 'TaskChute', 'Task', 'task.md'), 'newly-deleted', 'utf-8');

        const vault = new VaultService(vaultRoot);
        await vault.moveToTrash('TaskChute/Task/task.md');

        const trashFiles = await readdir(join(vaultRoot, '.trash'));
        expect(trashFiles.length).toBe(2);

        const trashContents = await Promise.all(
          trashFiles.map(async name => readFile(join(vaultRoot, '.trash', name), 'utf-8')),
        );
        expect(trashContents).toContain('older-trash');
        expect(trashContents).toContain('newly-deleted');
      } finally {
        await rm(tempRoot, { recursive: true, force: true });
      }
    });
  });

  describe('listMarkdownFiles', () => {
    it('should include markdown files in nested subdirectories', async () => {
      const tempRoot = await mkdtemp(join(tmpdir(), 'tco-vault-list-'));
      const vaultRoot = join(tempRoot, 'vault');

      try {
        await mkdir(join(vaultRoot, 'TaskChute', 'Task', 'project', 'deep'), { recursive: true });
        await writeFile(join(vaultRoot, 'TaskChute', 'Task', 'root.md'), '# root', 'utf-8');
        await writeFile(join(vaultRoot, 'TaskChute', 'Task', 'project', 'child.md'), '# child', 'utf-8');
        await writeFile(join(vaultRoot, 'TaskChute', 'Task', 'project', 'deep', 'leaf.md'), '# leaf', 'utf-8');
        await writeFile(join(vaultRoot, 'TaskChute', 'Task', 'project', 'note.txt'), 'ignore', 'utf-8');

        const vault = new VaultService(vaultRoot);
        const files = await vault.listMarkdownFiles('TaskChute/Task');

        expect(files).toEqual(expect.arrayContaining([
          'TaskChute/Task/root.md',
          'TaskChute/Task/project/child.md',
          'TaskChute/Task/project/deep/leaf.md',
        ]));
        expect(files).toHaveLength(3);
      } finally {
        await rm(tempRoot, { recursive: true, force: true });
      }
    });

    it('lists only the files right in the folder with recursive: false', async () => {
      const tempRoot = await mkdtemp(join(tmpdir(), 'tco-vault-list-'));
      const vaultRoot = join(tempRoot, 'vault');

      try {
        await mkdir(join(vaultRoot, 'Logs', 'sub'), { recursive: true });
        await writeFile(join(vaultRoot, 'Logs', 'root.md'), '# root', 'utf-8');
        await writeFile(join(vaultRoot, 'Logs', 'sub', 'child.md'), '# child', 'utf-8');

        expect(await new VaultService(vaultRoot).listMarkdownFiles('Logs', { recursive: false })).toEqual(['Logs/root.md']);
      } finally {
        await rm(tempRoot, { recursive: true, force: true });
      }
    });

    itWithPosixPermissions('never reads a subfolder with recursive: false', async () => {
      const tempRoot = await mkdtemp(join(tmpdir(), 'tco-vault-list-'));
      const vaultRoot = join(tempRoot, 'vault');

      try {
        await mkdir(join(vaultRoot, 'Logs', 'locked'), { recursive: true });
        await writeFile(join(vaultRoot, 'Logs', 'root.md'), '# root', 'utf-8');
        await writeFile(join(vaultRoot, 'Logs', 'locked', 'child.md'), '# child', 'utf-8');
        await chmod(join(vaultRoot, 'Logs', 'locked'), 0o000);

        expect(await new VaultService(vaultRoot).listMarkdownFiles('Logs', { recursive: false })).toEqual(['Logs/root.md']);
      } finally {
        await chmod(join(vaultRoot, 'Logs', 'locked'), 0o755);
        await rm(tempRoot, { recursive: true, force: true });
      }
    });

    it('lists markdown files from vault root without leading slash and skips dot directories', async () => {
      const tempRoot = await mkdtemp(join(tmpdir(), 'tco-vault-root-'));
      const vaultRoot = join(tempRoot, 'vault');

      try {
        await mkdir(join(vaultRoot, '.obsidian'), { recursive: true });
        await mkdir(join(vaultRoot, '.trash'), { recursive: true });
        await mkdir(join(vaultRoot, 'Goals', 'Sub'), { recursive: true });
        await writeFile(join(vaultRoot, '.obsidian', 'hidden.md'), '# hidden', 'utf-8');
        await writeFile(join(vaultRoot, '.trash', 'deleted.md'), '# deleted', 'utf-8');
        await writeFile(join(vaultRoot, 'Top.md'), '# top', 'utf-8');
        await writeFile(join(vaultRoot, 'Goals', 'Sub', 'Goal - A.md'), '# goal', 'utf-8');

        const files = (await new VaultService(vaultRoot).listMarkdownFiles('')).sort();
        expect(files).toEqual(['Goals/Sub/Goal - A.md', 'Top.md']);
      } finally {
        await rm(tempRoot, { recursive: true, force: true });
      }
    });
  });

  describe('createFile', () => {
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

    it('creates a missing file whole and leaves no temp file', async () => {
      expect(await vault.createFile('TaskChute/Log/2026-12-state.json', '{"days":{}}')).toBe(true);

      expect(await readFile(join(vaultRoot, 'TaskChute', 'Log', '2026-12-state.json'), 'utf-8')).toBe('{"days":{}}');
      expect(await readdir(join(vaultRoot, 'TaskChute', 'Log'))).toEqual(['2026-12-state.json']);
    });

    it('falls back to an exclusive write where the file system has no hard links', async () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const fsPromises = require('node:fs/promises') as typeof import('node:fs/promises');
      const spy = jest.spyOn(fsPromises, 'link').mockRejectedValue(Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }));
      const target = join(vaultRoot, 'TaskChute', 'Log', '2026-12-state.json');

      try {
        expect(await vault.createFile('TaskChute/Log/2026-12-state.json', '{"days":{}}')).toBe(true);
        expect(await vault.createFile('TaskChute/Log/2026-12-state.json', '{"other":1}')).toBe(false);
      } finally {
        spy.mockRestore();
      }

      expect(await readFile(target, 'utf-8')).toBe('{"days":{}}');
      expect(await readdir(join(vaultRoot, 'TaskChute', 'Log'))).toEqual(['2026-12-state.json']);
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

    it('leaves a file that is already there untouched (another writer got there first)', async () => {
      const target = join(vaultRoot, 'TaskChute', 'Log', '2026-12-state.json');
      await writeFile(target, '{"days":{"2026-12-01":{"comments":[1]}}}', 'utf-8');

      expect(await vault.createFile('TaskChute/Log/2026-12-state.json', '{"days":{}}')).toBe(false);

      expect(await readFile(target, 'utf-8')).toBe('{"days":{"2026-12-01":{"comments":[1]}}}');
      expect(await readdir(join(vaultRoot, 'TaskChute', 'Log'))).toEqual(['2026-12-state.json']);
    });
  });

  describe('writeFile', () => {
    let tempRoot: string;
    let vaultRoot: string;
    let vault: VaultService;

    beforeEach(async () => {
      tempRoot = await mkdtemp(join(tmpdir(), 'tco-vault-write-'));
      vaultRoot = join(tempRoot, 'vault');
      await mkdir(join(vaultRoot, 'TaskChute', 'Log'), { recursive: true });
      vault = new VaultService(vaultRoot);
    });

    afterEach(async () => {
      await rm(tempRoot, { recursive: true, force: true });
    });

    it('creates missing directories and leaves only the target file', async () => {
      await vault.writeFile('TaskChute/New/dir/state.json', '{"a":1}');

      expect(await readFile(join(vaultRoot, 'TaskChute', 'New', 'dir', 'state.json'), 'utf-8')).toBe('{"a":1}');
      expect(await readdir(join(vaultRoot, 'TaskChute', 'New', 'dir'))).toEqual(['state.json']);
    });

    it('replaces an existing file and leaves no temp file', async () => {
      const target = join(vaultRoot, 'TaskChute', 'Log', '2026-02-state.json');
      await writeFile(target, 'old content that is longer than the new one', 'utf-8');

      await vault.writeFile('TaskChute/Log/2026-02-state.json', 'new');

      expect(await readFile(target, 'utf-8')).toBe('new');
      expect(await readdir(join(vaultRoot, 'TaskChute', 'Log'))).toEqual(['2026-02-state.json']);
    });

    itWithPosixPermissions('keeps the mode of the file it replaces', async () => {
      const target = join(vaultRoot, 'TaskChute', 'Log', '2026-02-state.json');
      await writeFile(target, 'old', 'utf-8');
      await chmod(target, 0o600);

      await vault.writeFile('TaskChute/Log/2026-02-state.json', 'new');

      expect((await stat(target)).mode & 0o777).toBe(0o600);
    });

    it('writes through a symlink inside the vault instead of replacing the link', async () => {
      const real = join(vaultRoot, 'TaskChute', 'Log', 'real.json');
      const link = join(vaultRoot, 'TaskChute', 'Log', 'link.json');
      await writeFile(real, 'old', 'utf-8');
      await symlink(real, link);

      await vault.writeFile('TaskChute/Log/link.json', 'new');

      expect((await lstat(link)).isSymbolicLink()).toBe(true);
      expect(await readFile(real, 'utf-8')).toBe('new');
    });

    it('keeps the old file whole when writing the new content fails partway', async () => {
      const target = join(vaultRoot, 'TaskChute', 'Log', '2026-02-state.json');
      await writeFile(target, '{"days":{"old":true}}', 'utf-8');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const fsPromises = require('node:fs/promises') as typeof import('node:fs/promises');
      const realWriteFile = fsPromises.writeFile;
      const spy = jest.spyOn(fsPromises, 'writeFile').mockImplementationOnce(async (path, data, options) => {
        await realWriteFile(path, String(data).slice(0, 5), options);
        throw new Error('ENOSPC: no space left on device');
      });

      try {
        await expect(vault.writeFile('TaskChute/Log/2026-02-state.json', '{"days":{"new":true}}'))
          .rejects.toThrow('ENOSPC');
      } finally {
        spy.mockRestore();
      }

      expect(await readFile(target, 'utf-8')).toBe('{"days":{"old":true}}');
      expect(await readdir(join(vaultRoot, 'TaskChute', 'Log'))).toEqual(['2026-02-state.json']);
    });

    itUnlessRoot('refuses to replace a read-only file, as an in-place write did', async () => {
      const target = join(vaultRoot, 'TaskChute', 'Log', '2026-02-state.json');
      await writeFile(target, 'protected', 'utf-8');
      await chmod(target, 0o444);

      // The OS's own refusal, as an in-place write gets it: Windows calls a read-only file EPERM.
      await expect(vault.writeFile('TaskChute/Log/2026-02-state.json', 'new'))
        .rejects.toMatchObject({ code: process.platform === 'win32' ? 'EPERM' : 'EACCES' });

      expect(await readFile(target, 'utf-8')).toBe('protected');
      expect(await readdir(join(vaultRoot, 'TaskChute', 'Log'))).toEqual(['2026-02-state.json']);
    });

    it('removes the temp file when the final rename fails', async () => {
      await mkdir(join(vaultRoot, 'TaskChute', 'Log', 'occupied.json', 'child'), { recursive: true });

      await expect(vault.writeFile('TaskChute/Log/occupied.json', 'x')).rejects.toThrow();

      expect(await readdir(join(vaultRoot, 'TaskChute', 'Log'))).toEqual(['occupied.json']);
    });
  });

  describe('getFolderState', () => {
    let tempRoot: string;
    let vaultRoot: string;
    let vault: VaultService;

    beforeEach(async () => {
      tempRoot = await mkdtemp(join(tmpdir(), 'tco-vault-folder-state-'));
      vaultRoot = join(tempRoot, 'vault');
      await mkdir(join(vaultRoot, 'TaskChute'), { recursive: true });
      vault = new VaultService(vaultRoot);
    });

    afterEach(async () => {
      await rm(tempRoot, { recursive: true, force: true });
    });

    it('reports absent, empty, dotfile-only, filled with file, filled with subfolder, and non-directory file', async () => {
      expect(vault.getFolderState('TaskChute/Tasks')).toEqual({ exists: false, filled: false });

      await mkdir(join(vaultRoot, 'TaskChute', 'Empty'));
      expect(vault.getFolderState('TaskChute/Empty')).toEqual({ exists: true, filled: false });

      await mkdir(join(vaultRoot, 'TaskChute', 'DotOnly'));
      await writeFile(join(vaultRoot, 'TaskChute', 'DotOnly', '.DS_Store'), 'x', 'utf-8');
      expect(vault.getFolderState('TaskChute/DotOnly')).toEqual({ exists: true, filled: false });

      await mkdir(join(vaultRoot, 'TaskChute', 'WithFile'));
      await writeFile(join(vaultRoot, 'TaskChute', 'WithFile', 'task.md'), '# t', 'utf-8');
      expect(vault.getFolderState('TaskChute/WithFile')).toEqual({ exists: true, filled: true });

      await mkdir(join(vaultRoot, 'TaskChute', 'WithSub', 'inbox'), { recursive: true });
      expect(vault.getFolderState('TaskChute/WithSub')).toEqual({ exists: true, filled: true });

      await writeFile(join(vaultRoot, 'TaskChute', 'RegularFile'), 'not a dir', 'utf-8');
      expect(vault.getFolderState('TaskChute/RegularFile')).toEqual({ exists: false, filled: false });
    });

    it('rejects paths escaping the vault or symlinks pointing outside', async () => {
      const outside = join(tempRoot, 'outside');
      await mkdir(outside, { recursive: true });
      await symlink(outside, join(vaultRoot, 'TaskChute', 'Escape'));

      expect(() => vault.getFolderState('../outside')).toThrow('Path traversal detected');
      expect(() => vault.getFolderState('TaskChute/Escape')).toThrow('Path traversal detected');
    });
  });
});
