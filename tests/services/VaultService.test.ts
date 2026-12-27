import { VaultService } from '../../src/services/VaultService';
import { FrontmatterService } from '../../src/services/FrontmatterService';
import { resolve as pathResolve } from 'path';
import fsPromises, { chmod, lstat, mkdtemp, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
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

  describe('readFrontmatterText', () => {
    const LONG = '  - "ゴール/あいうえお.md"\n'.repeat(900);
    let dir: string;
    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), 'tco-frontmatter-text-'));
    });
    afterEach(() => rm(dir, { recursive: true, force: true }));

    it.each<[string, string, Record<string, unknown> | 'throws']>([
      ['a whole note', '---\nid: "あ"\n---\n\nbody\n---\nid: body\n', { id: 'あ' }],
      ['CRLF line ends', '---\r\nid: a\r\n---\r\nbody\r\n', { id: 'a' }],
      ['a BOM', '\uFEFF---\nid: a\n---\nbody', { id: 'a' }],
      ['a note still being written, without its closing line', '---\nid: a\nstatus: run', { id: 'a', status: 'run' }],
      ['a value cut halfway', '---\nid: "a', 'throws'],
      ['a closing line with more behind it', '---\nid: a\n---- x\nother: b\n---\n', { id: 'a' }],
      ['frontmatter longer than what is read first', `---\ngoals:\n${LONG}id: a\n---\nbody`, { goals: Array(900).fill('ゴール/あいうえお.md'), id: 'a' }],
      ['no frontmatter', 'text\n---\nid: a\n---\n', {}],
      ['a blank line before the opening', '\n---\nid: a\n---\n', {}],
      ['a space before the opening', ' ---\nid: a\n---\n', {}],
      ['a BOM and no frontmatter', '\uFEFFtext\n---\nid: a\n---\n', {}],
      ['only dashes', '--', {}],
      ['a tagged opening', '---yaml\nid: a\n---\n', {}],
      ['four dashes', '----\nid: a\n---\n', {}],
      ['an empty block', '---\n---\nid: a\n', {}],
      ['nothing', '', {}],
    ])('gives the frontmatter of the whole text for %s', async (_name, content, expected) => {
      await writeFile(join(dir, 'a.md'), content);
      const vault = new VaultService(dir);
      const service = new FrontmatterService(vault);
      const text = await vault.readFrontmatterText('a.md');

      const read = (raw: string) => () => service.noteFromText(raw).frontmatter;
      if (expected === 'throws') {
        expect(read(text)).toThrow();
        expect(read(content)).toThrow();
      } else {
        expect(read(text)()).toEqual(expected);
        expect(read(content)()).toEqual(expected);
      }
    });

    it('leaves out the text after the frontmatter', async () => {
      await writeFile(join(dir, 'a.md'), `---\nid: a\n---\n${'x'.repeat(1000)}`);

      expect(await new VaultService(dir).readFrontmatterText('a.md')).toBe('---\nid: a\n---');
    });

    it('reads only the first bytes of a long note that does not open with ---', async () => {
      await writeFile(join(dir, 'a.md'), `${'x'.repeat(20_000)}\n---\nid: a\n---\n`);

      expect(await new VaultService(dir).readFrontmatterText('a.md')).toBe('');
    });

    it('fails outside the vault and for a missing note', async () => {
      const vault = new VaultService(dir);

      await expect(vault.readFrontmatterText('../a.md')).rejects.toThrow('Path traversal detected');
      await expect(vault.readFrontmatterText('a.md')).rejects.toMatchObject({ code: 'ENOENT' });
    });
  });

  describe('readRegularFile', () => {
    let dir: string;
    beforeEach(async () => {
      // Short: a socket path has to fit in about 100 bytes.
      dir = await mkdtemp(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'tco-rf-'));
    });
    afterEach(() => rm(dir, { recursive: true, force: true }));

    it('reads a regular file, and gives null for a folder', async () => {
      await writeFile(join(dir, 'a.md'), 'あ\n');
      await mkdir(join(dir, 'f.md'));
      const vault = new VaultService(dir);

      expect([await vault.readRegularFile('a.md'), await vault.readRegularFile('f.md')]).toEqual(['あ\n', null]);
      await expect(vault.readRegularFile('none.md')).rejects.toMatchObject({ code: 'ENOENT' });
    });

    itWithPosixPermissions('gives null, without waiting, for a FIFO and a socket', async () => {
      expect(spawnSync('mkfifo', [join(dir, 'p.md')]).status).toBe(0);
      const server = createServer();
      await new Promise<void>(done => server.listen(join(dir, 's.md'), done));
      try {
        const vault = new VaultService(dir);
        expect([await vault.readRegularFile('p.md'), await vault.readRegularFile('s.md')]).toEqual([null, null]);
      } finally {
        await new Promise(done => server.close(done));
      }
    }, 10_000);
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

    // The test above lists with recursive: false on Windows too.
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

    it('leaves no half-written file when the fallback write fails partway', async () => {
      const realOpen = fsPromises.open;
      const linkSpy = jest.spyOn(fsPromises, 'link').mockRejectedValue(Object.assign(new Error('EIO'), { code: 'EIO' }));
      const openSpy = jest.spyOn(fsPromises, 'open').mockImplementationOnce(async (path, flags) => {
        const handle = await realOpen(path, flags);
        jest.spyOn(handle, 'writeFile').mockImplementationOnce(async data => {
          await handle.write(String(data).slice(0, 3));
          throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
        });
        return handle;
      });

      try {
        await expect(vault.createFile('TaskChute/Log/2026-12-state.json', '{"days":{}}')).rejects.toThrow('ENOSPC');
      } finally {
        linkSpy.mockRestore();
        openSpy.mockRestore();
      }

      expect(await readdir(join(vaultRoot, 'TaskChute', 'Log'))).toEqual([]);
    });

    it('never puts its file over one another writer put at the path while it wrote, where there are no hard links', async () => {
      const realOpen = fsPromises.open;
      const target = join(vaultRoot, 'TaskChute', 'Log', '2026-12-state.json');
      const linkSpy = jest.spyOn(fsPromises, 'link').mockRejectedValue(Object.assign(new Error('ENOTSUP'), { code: 'ENOTSUP' }));
      const openSpy = jest.spyOn(fsPromises, 'open').mockImplementation(async (path, ...rest) => {
        const handle = await realOpen(path, ...rest);
        if (path === target) {
          // Another writer (a sync, a person) moves the new file away and saves its own at the path.
          await fsPromises.rename(target, `${target}.moved`);
          await writeFile(target, 'another writer', 'utf-8');
        }
        return handle;
      });

      try {
        await vault.createFile('TaskChute/Log/2026-12-state.json', '{"days":{}}');
        expect(linkSpy).toHaveBeenCalled();
      } finally {
        linkSpy.mockRestore();
        openSpy.mockRestore();
      }

      expect(await readFile(target, 'utf-8')).toBe('another writer');
    });

    it('leaves a file that is already there untouched (another writer got there first)', async () => {
      const target = join(vaultRoot, 'TaskChute', 'Log', '2026-12-state.json');
      await writeFile(target, '{"days":{"2026-12-01":{"comments":[1]}}}', 'utf-8');

      expect(await vault.createFile('TaskChute/Log/2026-12-state.json', '{"days":{}}')).toBe(false);

      expect(await readFile(target, 'utf-8')).toBe('{"days":{"2026-12-01":{"comments":[1]}}}');
      expect(await readdir(join(vaultRoot, 'TaskChute', 'Log'))).toEqual(['2026-12-state.json']);
    });

    describe('and removeMadeFile to undo it', () => {
      const FILE = 'TaskChute/Log/CLAUDE.md';
      const TEXT = '@AGENTS.md\n';

      it.each([['linked into place', true], ['written in place, where there are no hard links', false]])('removes the file it made, %s', async (_how, links) => {
        const linkSpy = links ? null : jest.spyOn(fsPromises, 'link').mockRejectedValueOnce(Object.assign(new Error('ENOTSUP'), { code: 'ENOTSUP' }));
        try {
          await vault.createFile(FILE, TEXT);
        } finally {
          linkSpy?.mockRestore();
        }

        await vault.removeMadeFile(FILE, TEXT);

        expect(await readdir(join(vaultRoot, 'TaskChute', 'Log'))).toEqual([]);
      });

      it.each([['linked into place', true], ['written in place', false]])('keeps a file of the same text another writer put there while tco made its own, %s', async (_how, links) => {
        const target = join(vaultRoot, FILE);
        const realOpen = fsPromises.open;
        const realLink = fsPromises.link;
        const ways: string[] = [];
        const theirs = async (way: string): Promise<void> => {
          ways.push(way);
          await fsPromises.rename(target, `${target}.moved`);
          await writeFile(target, TEXT, 'utf-8');
        };
        const linkSpy = jest.spyOn(fsPromises, 'link').mockImplementation(async (from, to) => {
          if (!links) throw Object.assign(new Error('ENOTSUP'), { code: 'ENOTSUP' });
          await realLink(from, to);
          await theirs('linked');
        });
        const openSpy = jest.spyOn(fsPromises, 'open').mockImplementation(async (path, ...rest) => {
          const handle = await realOpen(path, ...rest);
          if (path === target) await theirs('written');
          return handle;
        });
        try {
          await vault.createFile(FILE, TEXT);
        } finally {
          linkSpy.mockRestore();
          openSpy.mockRestore();
        }
        expect(ways).toEqual([links ? 'linked' : 'written']);

        await expect(vault.removeMadeFile(FILE, TEXT)).rejects.toThrow('was changed, moved or removed');

        expect(await readFile(target, 'utf-8')).toBe(TEXT);
      });

      it('removes a file whose own text has U+FFFD in it', async () => {
        await vault.createFile(FILE, '\uFFFD\uFFFD\n');

        await vault.removeMadeFile(FILE, '\uFFFD\uFFFD\n');

        expect(await readdir(join(vaultRoot, 'TaskChute', 'Log'))).toEqual([]);
      });

      it('keeps the file it made once another writer saved bytes that only read as the same text', async () => {
        const target = join(vaultRoot, FILE);
        const theirs = Buffer.from([0x82, 0xa0, 0x0a]); // One letter in Shift_JIS: as UTF-8, two U+FFFD.
        await vault.createFile(FILE, '\uFFFD\uFFFD\n');
        const made = await lstat(target, { bigint: true });
        await writeFile(target, theirs);
        expect((await lstat(target, { bigint: true })).ino).toBe(made.ino);
        expect(await readFile(target, 'utf-8')).toBe('\uFFFD\uFFFD\n');

        await expect(vault.removeMadeFile(FILE, '\uFFFD\uFFFD\n')).rejects.toThrow('was changed, moved or removed');

        expect(await readFile(target)).toEqual(theirs);
      });

      it('keeps a link another writer put there, also to the very file it made', async () => {
        const target = join(vaultRoot, FILE);
        await vault.createFile(FILE, TEXT);
        await fsPromises.rename(target, `${target}.moved`);
        await symlink(`${target}.moved`, target);

        await expect(vault.removeMadeFile(FILE, TEXT)).rejects.toThrow('was changed, moved or removed');

        expect((await lstat(target)).isSymbolicLink()).toBe(true);
      });

      it('keeps a file it did not make, and one whose file system gives no number to tell it by', async () => {
        await writeFile(join(vaultRoot, FILE), TEXT, 'utf-8');
        await expect(vault.removeMadeFile(FILE, TEXT)).rejects.toThrow('was changed, moved or removed');

        const realOpen = fsPromises.open;
        const realLstat = fsPromises.lstat;
        const unnumbered = (info: object): never => Object.assign(info, { dev: 0n, ino: 0n }) as never;
        const spies = [
          jest.spyOn(fsPromises, 'open').mockImplementation(async (path, ...rest) => {
            const handle = await realOpen(path, ...rest);
            const look = handle.stat.bind(handle);
            handle.stat = (async () => unnumbered(await look({ bigint: true }))) as never;
            return handle;
          }),
          jest.spyOn(fsPromises, 'lstat').mockImplementation((async (path: string) => unnumbered(await realLstat(path, { bigint: true }))) as never),
        ];
        try {
          await vault.createFile('TaskChute/Log/Other.md', TEXT);
          await expect(vault.removeMadeFile('TaskChute/Log/Other.md', TEXT)).rejects.toThrow('was changed, moved or removed');
        } finally {
          for (const spy of spies) spy.mockRestore();
        }
        expect((await readdir(join(vaultRoot, 'TaskChute', 'Log'))).sort()).toEqual(['CLAUDE.md', 'Other.md']);
      });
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

    // The test above replaces a file and looks for a temp file on Windows too.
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
