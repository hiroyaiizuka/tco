import { chmod, lstat, mkdtemp, mkdir, readdir, readFile, rm, stat, symlink, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PlannedVaultService } from '../../src/services/PlannedVaultService';
import { VaultService } from '../../src/services/VaultService';
import { TcoError } from '../../src/utils/tcoError';
import { WritePlan } from '../../src/utils/writePlan';
import { itUnlessRoot, itWithPosixPermissions } from '../permissions';

describe('VaultService CAS optimistic locking (readFileWithSnapshot / writeFileIfUnchanged)', () => {
  let tempRoot: string;
  let vaultRoot: string;
  let vault: VaultService;

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'tco-vault-cas-'));
    vaultRoot = join(tempRoot, 'vault');
    await mkdir(join(vaultRoot, 'TaskChute', 'Goals'), { recursive: true });
    vault = new VaultService(vaultRoot);
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('writes atomically when unchanged and leaves no temp file', async () => {
    const rel = 'TaskChute/Goals/Goal - Alpha.md';
    await writeFile(join(vaultRoot, rel), '---\nstatus: todo\n---\n', 'utf-8');

    const snap = await vault.readFileWithSnapshot(rel);
    await vault.writeFileIfUnchanged(rel, `${snap.content}\n- 2026-12-12 done\n`, snap);

    expect(await readFile(join(vaultRoot, rel), 'utf-8')).toBe('---\nstatus: todo\n---\n\n- 2026-12-12 done\n');
    expect(await readdir(join(vaultRoot, 'TaskChute', 'Goals'))).toEqual(['Goal - Alpha.md']);
  });

  itWithPosixPermissions('preserves existing file mode on CAS write', async () => {
    const rel = 'TaskChute/Goals/Goal - Mode.md';
    const abs = join(vaultRoot, rel);
    await writeFile(abs, 'before', 'utf-8');
    await chmod(abs, 0o600);

    const snap = await vault.readFileWithSnapshot(rel);
    await vault.writeFileIfUnchanged(rel, 'after', snap);

    expect(await readFile(abs, 'utf-8')).toBe('after');
    expect((await stat(abs)).mode & 0o777).toBe(0o600);
  });

  it('writes through a symlink inside the vault without replacing the link', async () => {
    const realAbs = join(vaultRoot, 'TaskChute', 'Goals', 'Real.md');
    const linkAbs = join(vaultRoot, 'TaskChute', 'Goals', 'Link.md');
    await writeFile(realAbs, 'before', 'utf-8');
    await symlink(realAbs, linkAbs);

    const snap = await vault.readFileWithSnapshot('TaskChute/Goals/Link.md');
    await vault.writeFileIfUnchanged('TaskChute/Goals/Link.md', 'after', snap);

    expect((await lstat(linkAbs)).isSymbolicLink()).toBe(true);
    expect(await readFile(realAbs, 'utf-8')).toBe('after');
  });

  it('rejects with conflict when content changes even if mtimeMs stays identical (same-ms race)', async () => {
    const rel = 'TaskChute/Goals/Goal - Race.md';
    const abs = join(vaultRoot, rel);
    const fixedTime = new Date(Date.UTC(2026, 11, 12, 12, 0, 0));
    await writeFile(abs, 'original content', 'utf-8');
    await utimes(abs, fixedTime, fixedTime);

    const snap = await vault.readFileWithSnapshot(rel);

    // Concurrent writer replaces content and restores the exact same mtime.
    await writeFile(abs, 'concurrent writer content', 'utf-8');
    await utimes(abs, fixedTime, fixedTime);
    expect((await stat(abs)).mtimeMs).toBe(snap.mtimeMs);

    await expect(vault.writeFileIfUnchanged(rel, 'stale update', snap))
      .rejects.toMatchObject({ code: 'conflict' });
    expect(await readFile(abs, 'utf-8')).toBe('concurrent writer content');
    expect(await readdir(join(vaultRoot, 'TaskChute', 'Goals'))).toEqual(['Goal - Race.md']);
  });

  it('rejects with conflict when mtimeMs changes even with identical content', async () => {
    const rel = 'TaskChute/Goals/Goal - Touched.md';
    const abs = join(vaultRoot, rel);
    await writeFile(abs, 'same content', 'utf-8');

    const snap = await vault.readFileWithSnapshot(rel);
    const later = new Date(snap.mtimeMs + 5000);
    await utimes(abs, later, later);

    await expect(vault.writeFileIfUnchanged(rel, 'updated', snap))
      .rejects.toMatchObject({ code: 'conflict' });
    expect(await readFile(abs, 'utf-8')).toBe('same content');
  });

  it('rejects with conflict when the file is deleted after snapshot', async () => {
    const rel = 'TaskChute/Goals/Goal - Gone.md';
    const abs = join(vaultRoot, rel);
    await writeFile(abs, 'will vanish', 'utf-8');

    const snap = await vault.readFileWithSnapshot(rel);
    await unlink(abs);

    await expect(vault.writeFileIfUnchanged(rel, 'updated', snap))
      .rejects.toMatchObject({ code: 'conflict' });
    expect(await readdir(join(vaultRoot, 'TaskChute', 'Goals'))).toEqual([]);
  });

  it('gives reason note_changed for a version that is gone, and none for a file put where none was', async () => {
    const rel = 'TaskChute/Goals/Goal - New.md';
    await vault.writeFileIfUnchanged(rel, 'first', null);
    const snap = await vault.readFileWithSnapshot(rel);
    await expect(vault.assertUnchanged(rel, snap)).resolves.toBeUndefined();
    await writeFile(join(vaultRoot, rel), 'second', 'utf-8');

    for (const stale of [() => vault.assertUnchanged(rel, snap), () => vault.writeFileIfUnchanged(rel, 'third', snap)]) {
      await expect(stale()).rejects.toMatchObject({ code: 'conflict', details: { reason: 'note_changed' } });
    }
    await expect(vault.writeFileIfUnchanged(rel, 'third', null)).rejects.toMatchObject({ code: 'conflict', details: undefined });
    expect(await readFile(join(vaultRoot, rel), 'utf-8')).toBe('second');
  });

  it('detects concurrent modification right before rename and removes the temp file', async () => {
    const rel = 'TaskChute/Goals/Goal - LateRace.md';
    const abs = join(vaultRoot, rel);
    await writeFile(abs, 'v1', 'utf-8');
    const snap = await vault.readFileWithSnapshot(rel);

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fsPromises = require('node:fs/promises') as typeof import('node:fs/promises');
    const realWriteFile = fsPromises.writeFile;
    const spy = jest.spyOn(fsPromises, 'writeFile').mockImplementationOnce(async (p, data, options) => {
      await realWriteFile(p, data, options);
      // Simulate another writer modifying target after tmp file was written but before rename.
      await realWriteFile(abs, 'v2 from Obsidian', 'utf-8');
    });

    try {
      await expect(vault.writeFileIfUnchanged(rel, 'v2 from tco', snap))
        .rejects.toMatchObject({ code: 'conflict' });
    } finally {
      spy.mockRestore();
    }

    expect(await readFile(abs, 'utf-8')).toBe('v2 from Obsidian');
    expect(await readdir(join(vaultRoot, 'TaskChute', 'Goals'))).toEqual(['Goal - LateRace.md']);
  });

  it('fails to read a file that goes right after its text was read', async () => {
    const rel = 'TaskChute/Goals/Goal - Read.md';
    await writeFile(join(vaultRoot, rel), 'v1', 'utf-8');

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fsPromises = require('node:fs/promises') as typeof import('node:fs/promises');
    const realReadFile = fsPromises.readFile;
    const spy = jest.spyOn(fsPromises, 'readFile').mockImplementationOnce(async (...args) => {
      const text = await realReadFile(...args);
      await unlink(join(vaultRoot, rel));
      return text;
    });

    try {
      await expect(vault.readFileWithSnapshot(rel)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      spy.mockRestore();
    }
  });

  it('gives the same conflict when the file is removed right after it was found unchanged', async () => {
    const rel = 'TaskChute/Goals/Goal - Removed.md';
    await writeFile(join(vaultRoot, rel), 'v1', 'utf-8');
    const snap = await vault.readFileWithSnapshot(rel);

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fsPromises = require('node:fs/promises') as typeof import('node:fs/promises');
    const realReadFile = fsPromises.readFile;
    const spy = jest.spyOn(fsPromises, 'readFile').mockImplementationOnce(async (...args) => {
      const text = await realReadFile(...args);
      await unlink(join(vaultRoot, rel));
      return text;
    });

    try {
      await expect(vault.writeFileIfUnchanged(rel, 'v2', snap))
        .rejects.toMatchObject({ code: 'conflict', details: { reason: 'note_changed' } });
    } finally {
      spy.mockRestore();
    }
    expect(await readdir(join(vaultRoot, 'TaskChute', 'Goals'))).toEqual([]);
  });

  it('gives the same conflict when the folder is renamed while the new text is written', async () => {
    const rel = 'TaskChute/Goals/Goal - Away.md';
    await writeFile(join(vaultRoot, rel), 'v1', 'utf-8');
    const snap = await vault.readFileWithSnapshot(rel);

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fsPromises = require('node:fs/promises') as typeof import('node:fs/promises');
    const realAccess = fsPromises.access;
    const spy = jest.spyOn(fsPromises, 'access').mockImplementationOnce(async (...args) => {
      await realAccess(...args);
      await fsPromises.rename(join(vaultRoot, 'TaskChute', 'Goals'), join(vaultRoot, 'TaskChute', 'Moved'));
    });

    try {
      await expect(vault.writeFileIfUnchanged(rel, 'v2', snap))
        .rejects.toMatchObject({ code: 'conflict', details: { reason: 'note_changed' } });
    } finally {
      spy.mockRestore();
    }
    expect(await readFile(join(vaultRoot, 'TaskChute', 'Moved', 'Goal - Away.md'), 'utf-8')).toBe('v1');
  });

  it('gives the same conflict when a file took the place of the folder', async () => {
    const rel = 'TaskChute/Goals/Goal - Gone.md';
    await writeFile(join(vaultRoot, rel), 'v1', 'utf-8');
    const snap = await vault.readFileWithSnapshot(rel);
    await rm(join(vaultRoot, 'TaskChute', 'Goals'), { recursive: true });
    await writeFile(join(vaultRoot, 'TaskChute', 'Goals'), 'a file', 'utf-8');

    for (const stale of [() => vault.assertUnchanged(rel, snap), () => vault.writeFileIfUnchanged(rel, 'v2', snap)]) {
      await expect(stale()).rejects.toMatchObject({ code: 'conflict', details: { reason: 'note_changed' } });
    }
  });

  it('writes nothing over the same text, and still fails on a file that changed', async () => {
    const rel = 'TaskChute/Goals/Goal - Same.md';
    const abs = join(vaultRoot, rel);
    await writeFile(abs, 'v1', 'utf-8');
    const snap = await vault.readFileWithSnapshot(rel);
    const { ino, mtimeMs } = await stat(abs);
    const plan = new WritePlan(false);

    for (const service of [vault, new PlannedVaultService(vaultRoot, plan)]) {
      await service.writeFileIfUnchanged(rel, 'v1', snap);
    }
    expect(await stat(abs)).toMatchObject({ ino, mtimeMs });
    expect(plan.writes).toEqual([]);

    await writeFile(abs, 'v2 from Obsidian', 'utf-8');
    for (const service of [vault, new PlannedVaultService(vaultRoot, plan)]) {
      await expect(service.writeFileIfUnchanged(rel, 'v1', snap)).rejects.toMatchObject({ code: 'conflict' });
    }
  });

  itUnlessRoot('refuses to overwrite a read-only file', async () => {
    const rel = 'TaskChute/Goals/Goal - Locked.md';
    const abs = join(vaultRoot, rel);
    await writeFile(abs, 'locked', 'utf-8');
    await chmod(abs, 0o444);
    const snap = await vault.readFileWithSnapshot(rel);

    try {
      await expect(vault.writeFileIfUnchanged(rel, 'new', snap))
        .rejects.toMatchObject({ code: process.platform === 'win32' ? 'EPERM' : 'EACCES' });
      expect(await readFile(abs, 'utf-8')).toBe('locked');
    } finally {
      await chmod(abs, 0o644);
    }
  });

  it('gives the same conflict when the note goes between the last check and the move to the trash', async () => {
    const rel = 'TaskChute/Goals/Goal - Renamed.md';
    const abs = join(vaultRoot, rel);
    await writeFile(abs, 'before', 'utf-8');
    const snap = await vault.readFileWithSnapshot(rel);
    const check = vault.assertUnchanged.bind(vault);
    jest.spyOn(vault, 'assertUnchanged').mockImplementationOnce(async (...args) => {
      await check(...args);
      await unlink(abs);
    });

    await expect(vault.moveToTrash(rel, snap)).rejects.toMatchObject({ code: 'conflict', details: { reason: 'note_changed' } });
  });

  it('rejects path traversal on both snapshot and CAS write', async () => {
    await expect(vault.readFileWithSnapshot('../outside.md')).rejects.toThrow('Path traversal detected');
    await expect(vault.writeFileIfUnchanged('../outside.md', 'x', {
      content: '', mtimeMs: 0, sha256: '',
    })).rejects.toThrow('Path traversal detected');
  });

  describe('PlannedVaultService CAS behavior', () => {
    it('plans writes without modifying disk and rejects stale snapshots on disk or overlay', async () => {
      const rel = 'TaskChute/Goals/Goal - Planned.md';
      const abs = join(vaultRoot, rel);
      await writeFile(abs, 'initial', 'utf-8');

      const plan = new WritePlan(true);
      const planned = new PlannedVaultService(vaultRoot, plan);

      const snap = await planned.readFileWithSnapshot(rel);
      await planned.writeFileIfUnchanged(rel, 'first planned', snap);

      expect(plan.writes).toEqual([{ op: 'write', path: abs, bytes: Buffer.byteLength('first planned', 'utf-8') }]);
      expect(await readFile(abs, 'utf-8')).toBe('initial');
      expect(await planned.readFile(rel)).toBe('first planned');

      // Re-using the stale snapshot against the updated overlay fails with conflict.
      await expect(planned.writeFileIfUnchanged(rel, 'stale', snap)).rejects.toBeInstanceOf(TcoError);
      await expect(planned.writeFileIfUnchanged(rel, 'stale', snap)).rejects.toMatchObject({ code: 'conflict' });

      // Fresh snapshot from overlay succeeds.
      const snap2 = await planned.readFileWithSnapshot(rel);
      await planned.writeFileIfUnchanged(rel, 'second planned', snap2);
      expect(await planned.readFile(rel)).toBe('second planned');

      // Separate PlannedVaultService detects disk change before any overlay entry exists.
      const plan2 = new WritePlan(true);
      const planned2 = new PlannedVaultService(vaultRoot, plan2);
      const diskSnap = await planned2.readFileWithSnapshot(rel);
      await writeFile(abs, 'changed on disk', 'utf-8');
      await expect(planned2.writeFileIfUnchanged(rel, 'stale', diskSnap)).rejects.toMatchObject({ code: 'conflict' });
      expect(plan2.writes).toEqual([]);
    });
  });
});
