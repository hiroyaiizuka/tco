import { homedir } from 'node:os';
import { join } from 'node:path';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { runCli } from '../../src/cli';
import { ISSUED_ID, KEPT, NOTHING_LEFT, OTHER_ID, UNCLEAR, UNSEEN } from '../brokenTcorc';
import { itWithPosixPermissions } from '../permissions';
import { ExecutionSandbox, LOG, at } from './execution-sandbox';

interface Run {
  exitCode: number | undefined;
  body: Record<string, unknown>;
  stderr: string[];
}

const MODES = ['live', '--dry-run', 'TCO_READONLY'] as const;
const KEEP = 'It holds the deviceId of tco\'s inbox: fix it rather than removing it or running tco init. ' +
  'The deviceId is the name of its tc-dev-tco-... folder under inbox/ in the vault\'s TaskChute log folder.';
const MEANWHILE = 'Until then, name the vault with --vault or TCO_VAULT_PATH.';

describe('a ~/.tcorc that is not a JSON object (LEV-646)', () => {
  const box = new ExecutionSandbox();
  const rc = (): string => join(box.home, '.tcorc');
  let vaultEnv: string | undefined;

  beforeEach(async () => {
    vaultEnv = process.env.TCO_VAULT_PATH;
    delete process.env.TCO_VAULT_PATH;
    await box.setUp();
    if (homedir() !== box.home) throw new Error(`HOME is not the sandbox: ${homedir()}`);
  });
  afterEach(async () => {
    delete process.env.TCO_READONLY;
    if (vaultEnv !== undefined) process.env.TCO_VAULT_PATH = vaultEnv;
    await box.tearDown();
  });

  async function tco(...args: string[]): Promise<Run> {
    const [log, error, exit] = [jest.mocked(console.log), jest.mocked(console.error), jest.mocked(process.exit)];
    for (const mock of [log, error, exit]) mock.mockClear();
    await runCli(['node', 'tco', ...args, '--json']);
    return {
      exitCode: (exit.mock.calls[0] as [number] | undefined)?.[0],
      body: JSON.parse(log.mock.calls.at(-1)?.[0] as string) as Record<string, unknown>,
      stderr: error.mock.calls.map(call => String(call[0])),
    };
  }

  function init(mode: typeof MODES[number]): Promise<Run> {
    if (mode === 'TCO_READONLY') process.env.TCO_READONLY = '1';
    return tco('init', box.vault, ...(mode === '--dry-run' ? [mode] : []));
  }

  const inbox = (id: string): Promise<void> => box.write(`${LOG}/inbox/${id}/2026-02.jsonl`, '{}\n');
  const saved = (config: Record<string, unknown>): string => JSON.stringify(config, null, 2);

  describe('tco init', () => {
    it.each(KEPT)('writes it anew with its deviceId: %s', async (_name, content) => {
      await inbox(ISSUED_ID);
      await writeFile(rc(), content);

      expect(await init('live')).toEqual({ exitCode: undefined, body: { success: true, vaultPath: box.vault }, stderr: [] });

      expect(await readFile(rc(), 'utf-8')).toBe(saved({ vaultPath: box.vault, deviceId: ISSUED_ID }));
    });

    it('plans the same file under --dry-run and TCO_READONLY, and writes nothing', async () => {
      const content = KEPT[0][1];
      await writeFile(rc(), content);
      const plannedWrites = [{ op: 'write', path: rc(), bytes: Buffer.byteLength(saved({ vaultPath: box.vault, deviceId: ISSUED_ID })) }];

      expect((await init('--dry-run')).body).toEqual({ success: true, vaultPath: box.vault, dryRun: true, plannedWrites });
      expect((await init('TCO_READONLY')).body).toEqual(expect.objectContaining({ success: false, code: 'readonly', plannedWrites }));

      expect(await readFile(rc(), 'utf-8')).toBe(content);
    });

    describe.each(MODES)('%s', mode => {
      it.each([...UNCLEAR, ...UNSEEN])('stops, leaves every byte and names the inboxes: %s', async (_name, content) => {
        await inbox(ISSUED_ID);
        await inbox(OTHER_ID);
        await inbox('device-of-the-plugin');
        await writeFile(rc(), content);

        expect(await init(mode)).toEqual({
          exitCode: 1,
          body: { success: false, code: 'io_error', error: expect.stringContaining(`In this vault, ${LOG}/inbox/ has ${ISSUED_ID}, ${OTHER_ID}.`) },
          stderr: [],
        });

        expect(await readFile(rc())).toEqual(Buffer.from(content));
      });

      itWithPosixPermissions('stops at a file it may not read', async () => {
        await writeFile(rc(), saved({ deviceId: ISSUED_ID }));
        await chmod(rc(), 0o200);

        const { exitCode, body } = await init(mode);

        expect({ exitCode, body }).toEqual({
          exitCode: 1, body: { success: false, code: 'io_error', error: expect.stringMatching(/ cannot be read \(EACCES.*\)\. It holds the deviceId/) },
        });
        await chmod(rc(), 0o600);
        expect(await readFile(rc(), 'utf-8')).toBe(saved({ deviceId: ISSUED_ID }));
      });
    });

    it('says what is wrong and how to fix it when it stops', async () => {
      await writeFile(rc(), `{"deviceId": "${ISSUED_ID.slice(0, -6)}`);

      expect((await init('live')).body.error).toBe(`${rc()} is not valid JSON. It names a deviceId, but tco cannot tell for certain which; ` +
        'nothing was written. Fix it by hand as {"vaultPath": "...", "deviceId": "tc-dev-tco-..."}, then retry. The deviceId is the name of the folder ' +
        'that this computer\'s tco writes under inbox/ in the vault\'s TaskChute log folder. In this vault, there is none.');
    });

    it.each(NOTHING_LEFT)('writes it anew, and names the inboxes in one line on stderr: %s', async (_name, content) => {
      await inbox(ISSUED_ID);
      await writeFile(rc(), content);

      const { exitCode, body, stderr } = await init('live');

      expect({ exitCode, body }).toEqual({ exitCode: undefined, body: { success: true, vaultPath: box.vault } });
      expect(stderr).toEqual([expect.stringContaining(`No deviceId is left in it, so tco will start a new inbox. In this vault, ${LOG}/inbox/ has ${ISSUED_ID}.`)]);
      expect(stderr[0]).not.toContain('\n');
      expect(await readFile(rc(), 'utf-8')).toBe(saved({ vaultPath: box.vault }));
    });

    it('looks for the inboxes where the plugin keeps its log', async () => {
      await box.write('.obsidian/plugins/taskchute-plus/data.json', JSON.stringify({ locationMode: 'specifiedFolder', specifiedFolder: 'Work' }));
      await box.write(`Work/TaskChute/Logs/inbox/${ISSUED_ID}/2026-02.jsonl`, '{}\n');
      await writeFile(rc(), '');

      expect((await init('live')).stderr).toEqual([expect.stringContaining(`Work/TaskChute/Logs/inbox/ has ${ISSUED_ID}.`)]);
    });

    it('says nothing more when the vault has no inbox of tco\'s, or ~/.tcorc is not there', async () => {
      await writeFile(rc(), '');
      expect((await init('live')).stderr).toEqual([]);

      await inbox(ISSUED_ID);
      await box.remove('../home/.tcorc');
      expect((await init('live')).stderr).toEqual([]);
    });
  });

  describe('with no --vault and no TCO_VAULT_PATH', () => {
    it.each([
      ['not JSON', '{ broken', 'is not valid JSON.'],
      ['empty', '', 'is not valid JSON.'],
      ['not an object', '[]', 'must contain a JSON object.'],
    ])('tco list and tco doctor say ~/.tcorc is broken, and not to run tco init: %s', async (_name, content, problem) => {
      await writeFile(rc(), content);
      const failure = { success: false, code: 'not_found', error: `${rc()} ${problem} ${KEEP} ${MEANWHILE}` };

      expect(await tco('list')).toEqual({ exitCode: 1, body: failure, stderr: [] });
      const doctor = await tco('doctor');
      expect(doctor.exitCode).toBe(1);
      expect(doctor.body).toEqual(expect.objectContaining(failure));
      expect(doctor.body.checks).toContainEqual({ id: 'device-id', ok: false, message: `${rc()} ${problem} ${KEEP}` });
    });

    it.each([
      ['there is no file', null],
      ['it names no vault', '{"other": 1}'],
      ['its vaultPath is not text', '{"vaultPath": 1}'],
    ])('they still say to run tco init when %s', async (_name, content) => {
      if (content !== null) await writeFile(rc(), content);
      const failure = { success: false, code: 'not_found', error: 'Vault path not configured. Run `tco init` or set --vault / TCO_VAULT_PATH.' };

      expect((await tco('list')).body).toEqual(failure);
      expect((await tco('doctor')).body).toEqual(expect.objectContaining(failure));
    });
  });

  it('tco stop, which needs the deviceId, does not say to remove a broken ~/.tcorc', async () => {
    expect((await box.start('tc-task-daily-001', at('2026-02-26', '09:00:00'))).body.success).toBe(true);
    await writeFile(rc(), '{ broken');

    expect((await box.stop('tc-task-daily-001', at('2026-02-26', '09:30:00'))).body).toEqual({
      success: false, code: 'io_error', error: `${rc()} is not valid JSON. ${KEEP}`,
    });
  });
});
