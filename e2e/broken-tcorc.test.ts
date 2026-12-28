import { appendFileSync, cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { KEEP_TCORC, OTHER_ID, VAULT_MEANWHILE, WHICH_DEVICE_ID } from '../tests/brokenTcorc';
import { runTcoAsWritten, Sandbox, type RunResult } from './tco';

type Json = Record<string, unknown>;

/** The inbox folder of the plugin on this computer: beside tco's, and before it by name. */
const PLUGIN_ID = 'tc-dev-00000000-1111-4222-8333-444444444444';

/** Each test runs up to 10 tcos one after another. */
jest.setTimeout(60_000);

describe('a broken ~/.tcorc (CLI E2E, LEV-646)', () => {
  let box: Sandbox;
  let taskId: string;
  let deviceId: string;
  /** ~/.tcorc as tco wrote it: the vault path and the deviceId of the inbox that holds the run. */
  let whole: string;
  const rc = (): string => join(box.home, '.tcorc');

  const parsed = ({ status, stdout, stderr }: RunResult): { status: number | null; stderr: string; body: Json } =>
    ({ status, stderr, body: JSON.parse(stdout) as Json });
  /** With --vault, as every command that writes gets here. */
  const json = (...args: string[]): ReturnType<typeof parsed> => parsed(box.run(...args, '--json'));
  /** tco list with no --vault and no TCO_VAULT_PATH (an empty one counts as not set): the vault comes from the sandbox's ~/.tcorc. */
  const listByTcorc = (): ReturnType<typeof parsed> => parsed(runTcoAsWritten({ vault: '', home: box.home }, ['list', '--json']));
  const stateOf = (id: string, list = listByTcorc()): unknown => (list.body.tasks as Json[]).find(task => task.taskId === id)?.state;
  const stateOfTask = (): unknown => stateOf(taskId);
  const runOnce = (title: string): string => {
    const id = json('add', title).body.taskId as string;
    expect(json('start', id).status).toBe(0);
    expect(json('stop', id).status).toBe(0);
    return id;
  };
  const inboxes = (): string[] => readdirSync(box.path('TaskChute/Log/inbox')).filter(name => name.startsWith('tc-dev-tco-'));
  /** The deviceId as a person sees it in ~/.tcorc, whole or cut short. */
  const shownId = (): string | undefined => readFileSync(rc(), 'utf8').match(/"deviceId": "([\w-]+)/)?.[1];
  /**
   * Fixes ~/.tcorc by hand as WHICH_DEVICE_ID says: the deviceId the file shows if a folder of this computer has that very
   * name, or else the name of this computer's tco folder, or none. box.vault is the only vault this computer's tco wrote to.
   */
  const fixAsTheErrorSays = (error: unknown): string | undefined => {
    expect(error).toContain(WHICH_DEVICE_ID);
    const folder = box.path('TaskChute/Log/inbox');
    const all = readdirSync(folder).sort();
    expect(all).toContain(PLUGIN_ID);
    const mine = all.filter(name => name !== PLUGIN_ID);
    const shown = shownId();
    const kept = shown !== undefined && mine.includes(shown) ? shown : mine[0];
    writeFileSync(rc(), JSON.stringify({ vaultPath: '...', ...(kept && { deviceId: kept }) }));
    return kept;
  };
  const cutShort = (): string => whole.slice(0, whole.indexOf(deviceId) + deviceId.length - 4);
  const files = (): Record<string, string> => Object.fromEntries((readdirSync(box.root, { recursive: true }) as string[])
    .filter(name => statSync(join(box.root, name)).isFile())
    .map(name => [name, readFileSync(join(box.root, name), 'latin1')]));

  beforeEach(() => {
    box = new Sandbox();
    // Before anything is written: the ~/.tcorc tco uses is the one in the temp folder.
    const { configPath } = box.json<{ vault: { configPath: string } }>('doctor').body.vault;
    if (configPath !== rc()) throw new Error(`tco takes ${configPath} as ~/.tcorc, not ${rc()}`);
    expect(json('init', box.vault).status).toBe(0);
    taskId = runOnce('Writing');
    whole = readFileSync(rc(), 'utf8');
    ({ deviceId } = JSON.parse(whole) as { deviceId: string });
    expect(inboxes()).toEqual([deviceId]);
    mkdirSync(box.path('TaskChute/Log/inbox', PLUGIN_ID));
    expect(readdirSync(box.path('TaskChute/Log/inbox')).sort()).toEqual([PLUGIN_ID, deviceId]);
  });
  afterEach(() => box.dispose());

  it('says ~/.tcorc is broken instead of asking for tco init, and tco init keeps the inbox', () => {
    writeFileSync(rc(), whole.replace(',', ''));

    const refused = listByTcorc();
    expect(refused).toMatchObject({ status: 1, body: { success: false, code: 'not_found' } });
    expect(refused.body.error).toBe(`${rc()} is not valid JSON. ${KEEP_TCORC} ${VAULT_MEANWHILE}`);
    // As that says, naming the vault is enough for tco add, and not for tco list, which reads the run log.
    expect(json('add', 'Meanwhile').status).toBe(0);
    expect(json('list')).toMatchObject({ status: 1, body: { code: 'io_error', error: expect.stringContaining(KEEP_TCORC) } });

    expect(json('init', box.vault)).toEqual({ status: 0, stderr: '', body: { success: true, vaultPath: box.vault } });
    expect(JSON.parse(readFileSync(rc(), 'utf8'))).toEqual({ vaultPath: box.vault, deviceId });
    expect(stateOfTask()).toBe('done');
    runOnce('Reading');
    expect(inboxes()).toEqual([deviceId]);
  });

  it('stops tco init with nothing written while the deviceId is cut short, until it is fixed as the error says', () => {
    writeFileSync(rc(), cutShort());
    const before = files();

    let error: unknown;
    for (const run of [
      box.run('init', box.vault, '--json', '--dry-run'), box.runWithEnv({ TCO_READONLY: '1' }, 'init', box.vault, '--json'),
      box.run('init', box.vault, '--json'),
    ]) {
      const { status, body } = parsed(run);
      expect({ status, body }).toEqual({
        status: 1, body: { success: false, code: 'io_error', error: expect.stringContaining(`TaskChute/Log/inbox/ has ${deviceId}. Next: `) },
      });
      error = body.error;
    }
    expect(files()).toEqual(before);

    expect(shownId()).toBe(deviceId.slice(0, -4));
    expect(fixAsTheErrorSays(error)).toBe(deviceId);
    expect(json('init', box.vault)).toMatchObject({ status: 0, stderr: '' });
    expect(stateOfTask()).toBe('done');
  });

  it('would lose the run without a word if the deviceId cut short were kept, which is why the error says not to', () => {
    writeFileSync(rc(), JSON.stringify({ vaultPath: '...', deviceId: deviceId.slice(0, -4) }));

    expect(json('init', box.vault)).toMatchObject({ status: 0, stderr: '' });
    expect(stateOfTask()).toBe('idle');
  });

  it('keeps a deviceId set by hand, and the run in its inbox, once fixed as the error says', () => {
    rmSync(box.path('TaskChute/Log/inbox', deviceId), { recursive: true });
    writeFileSync(rc(), JSON.stringify({ vaultPath: box.vault, deviceId: 'my-mac' }));
    const byHand = runOnce('Reading');
    writeFileSync(rc(), `{"vaultPath": ${JSON.stringify(box.vault)} "deviceId": "my-mac"}`);

    const { status, body } = json('init', box.vault);
    expect(status).toBe(1);
    expect(body.error).toContain('inbox/ has no tc-dev-tco-... folder. Next: ');

    expect(fixAsTheErrorSays(body.error)).toBe('my-mac');
    expect(json('init', box.vault)).toMatchObject({ status: 0, stderr: '' });
    expect(JSON.parse(readFileSync(rc(), 'utf8'))).toEqual({ vaultPath: box.vault, deviceId: 'my-mac' });
    expect(stateOf(byHand)).toBe('done');
  });

  it('does not lead to another computer\'s inbox in a vault this tco never wrote to, and keeps its own once fixed as the error says', () => {
    const elsewhere = join(box.root, 'elsewhere');
    cpSync(join(__dirname, '../tests/fixtures/vault'), elsewhere, { recursive: true });
    mkdirSync(join(elsewhere, 'TaskChute/Log/inbox', OTHER_ID), { recursive: true });
    writeFileSync(rc(), cutShort());

    const { status, body } = json('init', elsewhere);
    expect(status).toBe(1);
    expect(body.error).toContain(`TaskChute/Log/inbox/ has ${OTHER_ID}. Next: `);

    expect(fixAsTheErrorSays(body.error)).toBe(deviceId);
    expect(json('init', elsewhere)).toMatchObject({ status: 0, stderr: '' });
    expect(JSON.parse(readFileSync(rc(), 'utf8'))).toEqual({ vaultPath: elsewhere, deviceId });
    expect(stateOf(taskId, json('list'))).toBe('done');
  });

  it('starts a new inbox where only the plugin has one, once fixed with no deviceId as the error says', () => {
    rmSync(box.path('TaskChute/Log/inbox', deviceId), { recursive: true });
    writeFileSync(rc(), cutShort());

    const { status, body } = json('init', box.vault);
    expect(status).toBe(1);
    expect(body.error).toContain('inbox/ has no tc-dev-tco-... folder. Next: ');

    expect(fixAsTheErrorSays(body.error)).toBeUndefined();
    expect(json('init', box.vault)).toMatchObject({ status: 0, stderr: '' });
    const again = runOnce('Reading');
    expect(inboxes()).toEqual([(JSON.parse(readFileSync(rc(), 'utf8')) as Json).deviceId]);
    expect(stateOf(again)).toBe('done');
  });

  it('does not take the deviceId of another computer from a comment, a git conflict or another item', () => {
    const other = '"deviceId": "tc-dev-tco-99999999-8888-4777-a666-555555555555"';
    const vaultItem = `"vaultPath": ${JSON.stringify(box.vault)}`;
    for (const text of [
      `{\n  // ${other}\n  ${vaultItem}\n}`,
      `{\n<<<<<<< HEAD\n  ${vaultItem}\n=======\n  ${vaultItem},\n  ${other}\n>>>>>>> other\n}`,
      `{${vaultItem}}, "backup": {${other}}}`,
      `${vaultItem}, "backup": {${other}}}`,
    ]) {
      writeFileSync(rc(), text);

      expect(json('init', box.vault)).toMatchObject({
        status: 1, body: { success: false, code: 'io_error', error: expect.stringContaining(`TaskChute/Log/inbox/ has ${deviceId}. Next: `) },
      });
      expect(readFileSync(rc(), 'utf8')).toBe(text);
    }
  });

  it('writes an empty ~/.tcorc anew, and names the inbox on stderr so that it can be put back', () => {
    writeFileSync(rc(), '');

    const { status, stderr, body } = json('init', box.vault);

    expect({ status, body }).toEqual({ status: 0, body: { success: true, vaultPath: box.vault } });
    expect(stderr.trimEnd().split('\n')).toEqual([expect.stringContaining(`TaskChute/Log/inbox/ has ${deviceId}. If a folder there is this computer's, `)]);
    expect(stateOfTask()).toBe('idle');
    writeFileSync(rc(), JSON.stringify({ ...JSON.parse(readFileSync(rc(), 'utf8')) as Json, deviceId }));
    expect(stateOfTask()).toBe('done');
  });

  it('reads an inbox again once its broken last line, ended by a newline, is deleted as docs/commands.md says', () => {
    const [monthFile] = readdirSync(box.path('TaskChute/Log/inbox', deviceId));
    const inbox = box.path('TaskChute/Log/inbox', deviceId, monthFile);
    appendFileSync(inbox, `{"schemaVersion":1,"op":"ups${'\0'.repeat(8)}\n`);

    expect(json('list')).toMatchObject({ status: 1, body: { code: 'io_error', error: expect.stringContaining('(the last line is cut short or broken: ') } });

    const lines = readFileSync(inbox, 'utf8').split('\n').filter(line => line.trim() !== '');
    writeFileSync(inbox, `${lines.slice(0, -1).join('\n')}\n`);
    expect(stateOfTask()).toBe('done');
  });
});
