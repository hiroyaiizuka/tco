import { homedir } from 'node:os';
import { join } from 'node:path';
import { chmod, readFile, rm, writeFile } from 'node:fs/promises';
import { runCli } from '../../src/cli';
import { ConfigService } from '../../src/services/ConfigService';
import { VaultService } from '../../src/services/VaultService';
import { ISSUED_ID, KEPT, NOTHING_LEFT, OTHER_ID, UNCLEAR, UNSEEN } from '../brokenTcorc';
import { itWithPosixPermissions } from '../permissions';
import { ExecutionSandbox, LOG, at } from './execution-sandbox';

/** Runs in place of tco's next wait, so that a test decides what happens meanwhile. */
let mockDuringWait: (() => Promise<void>) | null = null;
jest.mock('node:timers/promises', () => {
  const real = jest.requireActual<typeof import('node:timers/promises')>('node:timers/promises');
  return {
    ...real,
    setTimeout: async (ms: number) => {
      const run = mockDuringWait;
      mockDuringWait = null;
      await (run ? run() : real.setTimeout(ms));
    },
  };
});

interface Run {
  exitCode: number | undefined;
  body: Record<string, unknown>;
  stderr: string[];
}

const MODES = ['live', '--dry-run', 'TCO_READONLY'] as const;
const KEEP = 'It may hold the deviceId of tco\'s inbox: fix it rather than removing it or running tco init. ' +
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
    mockDuringWait = null;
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
          body: { success: false, code: 'io_error', error: expect.stringContaining(`In this vault, ${LOG}/inbox/ has ${ISSUED_ID}, ${OTHER_ID} (maybe other computers').`) },
          stderr: [],
        });

        expect(await readFile(rc())).toEqual(Buffer.from(content));
      });

      itWithPosixPermissions('stops at a file it may not read', async () => {
        await writeFile(rc(), saved({ deviceId: ISSUED_ID }));
        await chmod(rc(), 0o200);

        const { exitCode, body } = await init(mode);

        expect({ exitCode, body }).toEqual({
          exitCode: 1, body: { success: false, code: 'io_error', error: expect.stringMatching(/ cannot be read \(EACCES.*\)\. It may hold the deviceId of tco's inbox, so do not remove it\. Next: make it a file you may read .*, then run the command again\.$/) },
        });
        await chmod(rc(), 0o600);
        expect(await readFile(rc(), 'utf-8')).toBe(saved({ deviceId: ISSUED_ID }));
      });
    });

    describe('says what is wrong and what to do next when it stops', () => {
      const cut = `{"deviceId": "${ISSUED_ID.slice(0, -6)}`;
      const folder = 'tc-dev-tco-... folder under inbox/ in a vault it wrote to, or no deviceId if there is none';
      const unclear = 'It may name a deviceId, but tco cannot tell which to keep; nothing was written.';
      const fixIt = 'Next: fix it by hand as {"vaultPath": "...", "deviceId": "..."}, then retry. ' +
        `Keep the file's deviceId if it is this computer's; if not, use the name of its ${folder}.`;
      const unseen = 'It is not plain UTF-8 text, so tco cannot look for a deviceId in it; nothing was written.';
      const resave = 'Next: if an editor shows its text, save it as UTF-8. If not, write it anew as {"vaultPath": "...", "deviceId": "..."} ' +
        `with the name of this computer's ${folder}. Then retry.`;

      it.each([
        ['a deviceId cut short, with an inbox', cut, true, unclear, fixIt],
        ['a deviceId set by hand, with no inbox of an issued one', '{"vaultPath": "/v" "deviceId": "my-mac"}', false, unclear, fixIt],
        ['text it cannot read, with an inbox', Buffer.alloc(8), true, unseen, resave],
        ['text it cannot read, with no inbox', Buffer.alloc(8), false, unseen, resave],
      ])('%s', async (_name, content, hasInbox, why, next) => {
        await inbox('my-mac');
        if (hasInbox) await inbox(OTHER_ID);
        await writeFile(rc(), content);
        const here = hasInbox ? `${LOG}/inbox/ has ${OTHER_ID} (maybe other computers')` : `${LOG}/inbox/ has no tc-dev-tco-... folder`;

        expect((await init('live')).body.error).toBe(`${rc()} is not valid JSON. ${why} In this vault, ${here}. ${next}`);
      });
    });

    it.each([
      ['the deviceId is cut short', `{"deviceId": "${ISSUED_ID.slice(0, -6)}`],
      ['nothing is left', ''],
    ])('says it could not look for the inboxes while the plugin\'s settings cannot be read: %s', async (_name, content) => {
      await box.write('.obsidian/plugins/taskchute-plus/data.json', '{"specifiedFolder": "Work"');
      await box.write(`Work/TaskChute/Logs/inbox/${ISSUED_ID}/2026-02.jsonl`, '{}\n');
      await writeFile(rc(), content);

      const { body, stderr } = await init('live');

      const said = String(body.error ?? stderr[0]);
      expect(said).toContain('In this vault, the inbox folders could not be checked (tco could not read .obsidian/plugins/taskchute-plus/data.json');
      expect(said).not.toContain('has no tc-dev-tco-... folder');
      if (content === '') expect(said).toContain('. If a folder there is this computer\'s, add its name to ');
    });

    it.each(NOTHING_LEFT)('writes it anew, and names the inboxes in one line on stderr: %s', async (_name, content) => {
      await inbox(ISSUED_ID);
      await writeFile(rc(), content);

      const { exitCode, body, stderr } = await init('live');

      expect({ exitCode, body }).toEqual({ exitCode: undefined, body: { success: true, vaultPath: box.vault } });
      expect(stderr).toEqual([expect.stringContaining(`No deviceId is left in it, so tco will start a new inbox. In this vault, ${LOG}/inbox/ has ${ISSUED_ID} (maybe other computers'). If a folder there is this computer's, add its name to `)]);
      expect(stderr[0]).not.toContain('\n');
      expect(await readFile(rc(), 'utf-8')).toBe(saved({ vaultPath: box.vault }));
    });

    it('looks for the inboxes where the plugin keeps its log', async () => {
      await box.write('.obsidian/plugins/taskchute-plus/data.json', JSON.stringify({ locationMode: 'specifiedFolder', specifiedFolder: 'Work' }));
      await box.write(`Work/TaskChute/Logs/inbox/${ISSUED_ID}/2026-02.jsonl`, '{}\n');
      await writeFile(rc(), '');

      expect((await init('live')).stderr).toEqual([expect.stringContaining(`Work/TaskChute/Logs/inbox/ has ${ISSUED_ID} (`)]);
    });

    it('says nothing more when the vault has no inbox of tco\'s, or ~/.tcorc is not there', async () => {
      await writeFile(rc(), '');
      expect((await init('live')).stderr).toEqual([]);

      await inbox(ISSUED_ID);
      await box.remove('../home/.tcorc');
      expect((await init('live')).stderr).toEqual([]);
    });

    describe('while another tco writes ~/.tcorc over', () => {
      const whole = saved({ vaultPath: '/v', deviceId: ISSUED_ID });
      /** Runs as tco init looks for the inboxes, after it read ~/.tcorc. */
      const whileListing = (write: () => Promise<void>): jest.SpyInstance => {
        const { listEntries } = VaultService.prototype;
        return jest.spyOn(VaultService.prototype, 'listEntries').mockImplementation(async function (this: VaultService, ...args) {
          await write();
          return listEntries.apply(this, args);
        });
      };

      it('waits a moment before it takes an empty file for one with no deviceId', async () => {
        await writeFile(rc(), '');
        mockDuringWait = () => writeFile(rc(), whole);

        const { body, stderr } = await init('live');

        expect({ body, stderr }).toEqual({ body: { success: true, vaultPath: box.vault }, stderr: [] });
        expect(await readFile(rc(), 'utf-8')).toBe(saved({ vaultPath: box.vault, deviceId: ISSUED_ID }));
      });

      it.each([
        ['removed', (): Promise<void> => rm(rc())],
        ['emptied', (): Promise<void> => writeFile(rc(), '')],
        ['written anew with no deviceId', (): Promise<void> => writeFile(rc(), saved({ vaultPath: '/w' }))],
      ])('keeps a deviceId it has read when the file is %s before it writes', async (_name, change) => {
        await writeFile(rc(), KEPT[0][1]);
        const reader = ConfigService.prototype as unknown as { read(): Promise<unknown> };
        const { read } = reader;
        jest.spyOn(reader, 'read').mockImplementationOnce(async function (this: ConfigService) {
          const first = await read.call(this);
          await change();
          return first;
        });

        const { body, stderr } = await init('live');

        expect({ body, stderr }).toEqual({ body: { success: true, vaultPath: box.vault }, stderr: [] });
        expect(JSON.parse(await readFile(rc(), 'utf-8'))).toEqual({ vaultPath: box.vault, deviceId: ISSUED_ID });
      });

      it('decides again when the file changed before it writes', async () => {
        const cut = `{"deviceId": "${ISSUED_ID.slice(0, -6)}`;
        await writeFile(rc(), '');
        whileListing(() => writeFile(rc(), cut));

        expect((await init('live')).body).toEqual(expect.objectContaining({ success: false, code: 'io_error' }));
        expect(await readFile(rc(), 'utf-8')).toBe(cut);
      });

      it('stops with nothing written when the file never stays the same', async () => {
        let written = '';
        await writeFile(rc(), written);
        const listing = whileListing(() => writeFile(rc(), written += ' '));

        expect((await init('live')).body).toEqual({
          success: false, code: 'io_error', error: `${rc()} keeps changing while tco reads it; nothing was written. Next: run tco init again once nothing else writes it.`,
        });
        expect(listing).toHaveBeenCalledTimes(3);
        expect(await readFile(rc(), 'utf-8')).toBe(written);
      });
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
