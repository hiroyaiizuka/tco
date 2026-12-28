import { ConfigService } from '../../src/services/ConfigService';
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ISSUED_ID, KEPT, NOTHING_LEFT, UNCLEAR, UNSEEN } from '../brokenTcorc';
import { itWithPosixPermissions } from '../permissions';

describe('ConfigService', () => {
  describe('resolveVaultPath', () => {
    it('should prioritize CLI option', async () => {
      const service = new ConfigService();
      const path = await service.resolveVaultPath('/cli/path');
      expect(path).toBe('/cli/path');
    });

    it('should fall back to environment variable', async () => {
      const original = process.env.TCO_VAULT_PATH;
      process.env.TCO_VAULT_PATH = '/env/path';
      try {
        const service = new ConfigService();
        const path = await service.resolveVaultPath();
        expect(path).toBe('/env/path');
      } finally {
        if (original !== undefined) {
          process.env.TCO_VAULT_PATH = original;
        } else {
          delete process.env.TCO_VAULT_PATH;
        }
      }
    });

    it('should throw if no path is configured', async () => {
      const original = process.env.TCO_VAULT_PATH;
      delete process.env.TCO_VAULT_PATH;
      try {
        const service = new ConfigService();
        const loadConfigSpy = jest.spyOn(service, 'loadConfig').mockResolvedValue(null);
        await expect(service.resolveVaultPath()).rejects.toThrow('Vault path not configured');
        expect(loadConfigSpy).toHaveBeenCalledTimes(1);
      } finally {
        if (original !== undefined) {
          process.env.TCO_VAULT_PATH = original;
        }
      }
    });
  });

  describe('loadConfig schema validation', () => {
    let tempRoot: string;

    beforeEach(async () => {
      tempRoot = await mkdtemp(join(tmpdir(), 'tco-config-schema-'));
    });

    afterEach(async () => {
      if (tempRoot) {
        await rm(tempRoot, { recursive: true, force: true });
      }
    });

    it('should return null when vaultPath is not a string', async () => {
      const service = new ConfigService();
      (service as unknown as { configPath: string }).configPath = join(tempRoot, '.tcorc');
      await writeFile(join(tempRoot, '.tcorc'), JSON.stringify({ vaultPath: 12345 }), 'utf-8');

      const config = await service.loadConfig();
      expect(config).toBeNull();
    });

    it('should return null when vaultPath is empty string', async () => {
      const service = new ConfigService();
      (service as unknown as { configPath: string }).configPath = join(tempRoot, '.tcorc');
      await writeFile(join(tempRoot, '.tcorc'), JSON.stringify({ vaultPath: '' }), 'utf-8');

      const config = await service.loadConfig();
      expect(config).toBeNull();
    });

    it('should return null when vaultPath is whitespace only', async () => {
      const service = new ConfigService();
      (service as unknown as { configPath: string }).configPath = join(tempRoot, '.tcorc');
      await writeFile(join(tempRoot, '.tcorc'), JSON.stringify({ vaultPath: '   ' }), 'utf-8');

      const config = await service.loadConfig();
      expect(config).toBeNull();
    });

    it('should trim vaultPath whitespace', async () => {
      const service = new ConfigService();
      (service as unknown as { configPath: string }).configPath = join(tempRoot, '.tcorc');
      await writeFile(join(tempRoot, '.tcorc'), JSON.stringify({ vaultPath: '  /my/vault  ' }), 'utf-8');

      const config = await service.loadConfig();
      expect(config).toEqual({ vaultPath: '/my/vault' });
    });

    it('should return null when JSON is an array', async () => {
      const service = new ConfigService();
      (service as unknown as { configPath: string }).configPath = join(tempRoot, '.tcorc');
      await writeFile(join(tempRoot, '.tcorc'), '["/some/path"]', 'utf-8');

      const config = await service.loadConfig();
      expect(config).toBeNull();
    });

    it('should return null when vaultPath property is missing', async () => {
      const service = new ConfigService();
      (service as unknown as { configPath: string }).configPath = join(tempRoot, '.tcorc');
      await writeFile(join(tempRoot, '.tcorc'), JSON.stringify({ other: 'value' }), 'utf-8');

      const config = await service.loadConfig();
      expect(config).toBeNull();
    });
  });

  describe('validateObsidianVaultPath', () => {
    let tempRoot: string;

    beforeEach(async () => {
      tempRoot = await mkdtemp(join(tmpdir(), 'tco-config-test-'));
    });

    afterEach(async () => {
      if (tempRoot) {
        await rm(tempRoot, { recursive: true, force: true });
      }
    });

    it('should throw when directory does not exist', () => {
      const service = new ConfigService();
      const missing = join(tempRoot, 'missing-vault');
      expect(() => service.validateObsidianVaultPath(missing)).toThrow('Directory does not exist');
    });

    it('should throw when .obsidian directory is missing', async () => {
      const service = new ConfigService();
      const vaultDir = join(tempRoot, 'vault-without-obsidian');
      await mkdir(vaultDir, { recursive: true });
      expect(() => service.validateObsidianVaultPath(vaultDir)).toThrow('Not an Obsidian vault');
    });

    it('should throw when .obsidian exists but is not a directory', async () => {
      const service = new ConfigService();
      const vaultDir = join(tempRoot, 'vault-with-file-obsidian');
      await mkdir(vaultDir, { recursive: true });
      await writeFile(join(vaultDir, '.obsidian'), 'not-a-directory', 'utf-8');
      expect(() => service.validateObsidianVaultPath(vaultDir)).toThrow('Not an Obsidian vault');
    });

    it('should return absolute path for valid Obsidian vault', async () => {
      const service = new ConfigService();
      const vaultDir = join(tempRoot, 'vault');
      await mkdir(join(vaultDir, '.obsidian'), { recursive: true });
      expect(service.validateObsidianVaultPath(vaultDir)).toBe(resolve(vaultDir));
    });
  });

  describe('deviceId', () => {
    let home: string;
    let originalHome: string | undefined;

    beforeEach(async () => {
      home = await mkdtemp(join(tmpdir(), 'tco-config-device-'));
      originalHome = process.env.HOME;
      process.env.HOME = home;
    });

    afterEach(async () => {
      process.env.HOME = originalHome;
      await rm(home, { recursive: true, force: true });
    });

    const readRc = async (): Promise<Record<string, unknown>> => {
      const { readFile } = await import('node:fs/promises');
      return JSON.parse(await readFile(join(home, '.tcorc'), 'utf-8')) as Record<string, unknown>;
    };

    it('issues tc-dev-tco-<uuid> once and keeps vaultPath and other keys', async () => {
      await writeFile(join(home, '.tcorc'), JSON.stringify({ vaultPath: '/vault', other: 1 }));
      const service = new ConfigService();

      const first = await service.getOrCreateDeviceId();
      const second = await new ConfigService().getOrCreateDeviceId();

      expect(first).toMatch(/^tc-dev-tco-[0-9a-f-]{36}$/);
      expect(second).toBe(first);
      expect(await readRc()).toEqual({ vaultPath: '/vault', other: 1, deviceId: first });
    });

    it('loadDeviceId never issues one', async () => {
      await writeFile(join(home, '.tcorc'), JSON.stringify({ vaultPath: '/vault' }));

      expect(await new ConfigService().loadDeviceId()).toBeNull();
      expect(await readRc()).toEqual({ vaultPath: '/vault' });
    });

    it('saveConfig (tco init) keeps an existing deviceId', async () => {
      await writeFile(join(home, '.tcorc'), JSON.stringify({ vaultPath: '/old', deviceId: 'tc-dev-tco-x' }));

      await new ConfigService().saveConfig({ vaultPath: '/new' });

      expect(await readRc()).toEqual({ vaultPath: '/new', deviceId: 'tc-dev-tco-x' });
    });

    it('refuses a deviceId that is not one safe folder name', async () => {
      await writeFile(join(home, '.tcorc'), JSON.stringify({ vaultPath: '/v', deviceId: '../escape' }));

      await expect(new ConfigService().getOrCreateDeviceId()).rejects.toThrow('Invalid deviceId');
    });

    it('does not overwrite a ~/.tcorc it cannot parse', async () => {
      await writeFile(join(home, '.tcorc'), '{ broken');

      await expect(new ConfigService().getOrCreateDeviceId()).rejects.toThrow('not valid JSON');
      const { readFile } = await import('node:fs/promises');
      expect(await readFile(join(home, '.tcorc'), 'utf-8')).toBe('{ broken');
    });

    describe('saveConfig over a ~/.tcorc that is not a JSON object (LEV-646)', () => {
      const rc = (): string => join(home, '.tcorc');

      it.each(KEPT)('carries the deviceId over: %s', async (_name, content) => {
        await writeFile(rc(), content);

        expect(await new ConfigService().saveConfig({ vaultPath: '/new' })).toBeNull();

        expect(await readRc()).toEqual({ vaultPath: '/new', deviceId: ISSUED_ID });
      });

      it.each([...UNCLEAR, ...UNSEEN])('stops and leaves every byte: %s', async (_name, content) => {
        await writeFile(rc(), content);

        await expect(new ConfigService().saveConfig({ vaultPath: '/new' })).rejects.toMatchObject({
          code: 'io_error', message: expect.stringMatching(/nothing was written\. .* Next: .* as \{"vaultPath": .*, then retry\. Keep the file's deviceId only if /),
        });

        expect(await readFile(rc())).toEqual(Buffer.from(content));
      });

      it.each(NOTHING_LEFT)('writes it anew: %s', async (_name, content) => {
        await writeFile(rc(), content);

        await new ConfigService().saveConfig({ vaultPath: '/new' });

        expect(await readRc()).toEqual({ vaultPath: '/new' });
      });

      // On Windows, the tests above of broken content run in place of this one.
      itWithPosixPermissions('stops at a file it may not read, though it may write it', async () => {
        await writeFile(rc(), JSON.stringify({ vaultPath: '/v', deviceId: ISSUED_ID }));
        await chmod(rc(), 0o200);

        await expect(new ConfigService().saveConfig({ vaultPath: '/new' })).rejects.toMatchObject({
          code: 'io_error', message: expect.stringContaining('It may hold the deviceId of tco\'s inbox, so do not remove it.'),
        });

        await chmod(rc(), 0o600);
        expect(await readRc()).toEqual({ vaultPath: '/v', deviceId: ISSUED_ID });
      });
    });

    it('reads a JSON object after a BOM, and saveConfig keeps all its keys', async () => {
      await writeFile(join(home, '.tcorc'), `\uFEFF${JSON.stringify({ vaultPath: '/v', deviceId: 'my-mac', other: 1 })}`);

      expect(await new ConfigService().loadConfig()).toEqual({ vaultPath: '/v' });
      expect(await new ConfigService().loadDeviceId()).toBe('my-mac');
      await new ConfigService().saveConfig({ vaultPath: '/new' });

      expect(await readRc()).toEqual({ vaultPath: '/new', deviceId: 'my-mac', other: 1 });
    });
  });
});
