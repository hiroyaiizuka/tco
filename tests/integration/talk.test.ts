import fs from 'node:fs';
import { join } from 'node:path';
import { createProgram, runCli } from '../../src/cli';
import { ConfigService } from '../../src/services/ConfigService';
import { SettingsService } from '../../src/services/SettingsService';
import { VaultService } from '../../src/services/VaultService';
import { type TalkJsonBody, talkHarness } from './talkHarness';

describe('tco goal talk / project talk (LEV-472)', () => {
  const { sandbox, runJson, seedHierarchy } = talkHarness();

  describe('argument checks before any read (P1-3)', () => {
    it.each([
      ['goal', '--mode', 'invalid'],
      ['goal', '   '],
      ['project', '--mode', 'invalid'],
      ['project', '   '],
    ])('%s talk %s rejects with invalid_argument without resolving the vault or reading data.json', async (kind, ...rest) => {
      const resolveVault = jest.spyOn(ConfigService.prototype, 'resolveVaultPath');
      const loadSettings = jest.spyOn(SettingsService.prototype, 'loadSettings');
      const readFile = jest.spyOn(VaultService.prototype, 'readFile');
      const args = rest[0] === '--mode' ? [kind, 'talk', '何か', ...rest] : [kind, 'talk', ...rest];
      const log = jest.mocked(console.log);
      const exit = jest.mocked(process.exit);
      log.mockClear();
      exit.mockClear();
      try {
        // A vault that does not exist: resolving it first would answer not_found instead.
        await runCli(['node', 'tco', ...args, '--vault', join(sandbox.workDir, 'no-such-vault'), '--json']);
        const body = JSON.parse(log.mock.calls.at(-1)?.[0] as string) as TalkJsonBody;
        expect((exit.mock.calls[0] as [number] | undefined)?.[0]).toBe(1);
        expect(body.success).toBe(false);
        expect(body.code).toBe('invalid_argument');
        expect(resolveVault).not.toHaveBeenCalled();
        expect(loadSettings).not.toHaveBeenCalled();
        expect(readFile).not.toHaveBeenCalled();
      } finally {
        resolveVault.mockRestore();
        loadSettings.mockRestore();
        readFile.mockRestore();
      }
    });
  });

  describe('Commander instance reuse (--mode does not leak across parseAsync calls)', () => {
    it('resets --mode back to brainstorm on a reused createProgram() instance for both goal talk and project talk', async () => {
      await seedHierarchy();
      const program = createProgram();
      const log = jest.mocked(console.log);

      const parse = async (args: string[]): Promise<TalkJsonBody> => {
        log.mockClear();
        await program.parseAsync(['node', 'tco', ...args, '--vault', sandbox.vault, '--json']);
        return JSON.parse(log.mock.calls.at(-1)?.[0] as string) as TalkJsonBody;
      };

      expect((await parse(['goal', 'talk', '集客する', '--mode', 'advance'])).mode).toBe('advance');
      expect((await parse(['goal', 'talk', '集客する'])).mode).toBe('brainstorm');

      expect((await parse(['project', 'talk', 'Project - 告知と集客', '--mode', 'advance'])).mode).toBe('advance');
      expect((await parse(['project', 'talk', 'Project - 告知と集客'])).mode).toBe('brainstorm');
    });
  });

  it('ignores --dry-run and runs under TCO_READONLY=1 without touching disk', async () => {
    await seedHierarchy();
    const plainGoal = await runJson('goal', 'talk', '集客する');
    const dryGoal = await runJson('goal', 'talk', '集客する', '--dry-run');
    const plainProject = await runJson('project', 'talk', 'Project - 告知と集客');
    const dryProject = await runJson('project', 'talk', 'Project - 告知と集客', '--dry-run');
    process.env.TCO_READONLY = '1';
    const roGoal = await runJson('goal', 'talk', '集客する');
    const roProject = await runJson('project', 'talk', 'Project - 告知と集客');

    expect(dryGoal.body).toEqual(plainGoal.body);
    expect(roGoal.body).toEqual(plainGoal.body);
    expect(dryProject.body).toEqual(plainProject.body);
    expect(roProject.body).toEqual(plainProject.body);
    expect(fs.existsSync(join(sandbox.home, '.tcorc'))).toBe(false);
  });
});
