import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VaultService } from '../../src/services/VaultService';
import { itWithPosixPermissions } from '../permissions';

describe('VaultService.isSameFile', () => {
  let tempRoot: string;
  let vaultRoot: string;
  let vault: VaultService;

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'tco-vault-same-file-'));
    vaultRoot = join(tempRoot, 'vault');
    await mkdir(join(vaultRoot, 'Real'), { recursive: true });
    await writeFile(join(vaultRoot, 'Real', 'A.md'), 'a', 'utf-8');
    await writeFile(join(vaultRoot, 'Real', 'B.md'), 'b', 'utf-8');
    vault = new VaultService(vaultRoot);
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it('is true for one path, false for two files or a missing one', () => {
    expect(vault.isSameFile('Real/A.md', 'Real/A.md')).toBe(true);
    expect(vault.isSameFile('Real/A.md', 'Real/B.md')).toBe(false);
    expect(vault.isSameFile('Real/A.md', 'Real/none.md')).toBe(false);
    expect(vault.isSameFile('Real/none.md', 'Real/none.md')).toBe(true);
    expect(vault.isSameFile('Real/A.md/x.md', 'Real/A.md')).toBe(false);
  });

  it('is true for another letter case exactly when the disk finds the file under it', () => {
    expect(vault.isSameFile('real/a.md', 'Real/A.md')).toBe(existsSync(join(vaultRoot, 'real', 'a.md')));
    expect(vault.isSameFile('real/a.md', 'Real/B.md')).toBe(false);
  });

  itWithPosixPermissions('is true for a file reached through a symlinked folder in the vault', async () => {
    await symlink(join(vaultRoot, 'Real'), join(vaultRoot, 'Linked'));

    expect(vault.isSameFile('Linked/A.md', 'Real/A.md')).toBe(true);
    expect(vault.isSameFile('Linked/B.md', 'Real/A.md')).toBe(false);
  });

  itWithPosixPermissions('checks the vault boundary first, as resolve does', async () => {
    await mkdir(join(tempRoot, 'outside'));
    await writeFile(join(tempRoot, 'outside', 'A.md'), 'a', 'utf-8');
    await symlink(join(tempRoot, 'outside'), join(vaultRoot, 'Escape'));

    expect(() => vault.isSameFile('../outside/A.md', 'Real/A.md')).toThrow('Path traversal detected');
    expect(() => vault.isSameFile('Real/A.md', 'Escape/A.md')).toThrow('Path traversal detected');
  });
});
