import { appendFileSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTcoAsWritten, Sandbox, type RunResult } from './tco';

type Json = Record<string, unknown>;

/** Each test runs up to 9 tcos one after another. */
jest.setTimeout(60_000);

describe('a broken ~/.tcorc, by someone who uses tco without --vault (CLI E2E, LEV-646)', () => {
  let box: Sandbox;
  let taskId: string;
  let deviceId: string;
  /** ~/.tcorc as tco wrote it: the vault path and the deviceId of the inbox that holds the run. */
  let whole: string;
  const rc = (): string => join(box.home, '.tcorc');

  /** No --vault and no TCO_VAULT_PATH (an empty one counts as not set): the vault comes from the sandbox's ~/.tcorc. */
  const tco = (...args: string[]): RunResult => runTcoAsWritten({ vault: '', home: box.home }, args);
  const json = (...args: string[]): { status: number | null; stderr: string; body: Json } => {
    const { status, stdout, stderr } = tco(...args, '--json');
    return { status, stderr, body: JSON.parse(stdout) as Json };
  };
  const stateOfTask = (): unknown => (json('list').body.tasks as Json[]).find(task => task.taskId === taskId)?.state;
  const inboxes = (): string[] => readdirSync(box.path('TaskChute/Log/inbox')).filter(name => name.startsWith('tc-dev-tco-'));
  const files = (): Record<string, string> => Object.fromEntries((readdirSync(box.root, { recursive: true }) as string[])
    .filter(name => statSync(join(box.root, name)).isFile())
    .map(name => [name, readFileSync(join(box.root, name), 'latin1')]));

  beforeEach(() => {
    box = new Sandbox();
    // Before anything is written: the ~/.tcorc tco uses is the one in the temp folder.
    const { configPath } = box.json<{ vault: { configPath: string } }>('doctor').body.vault;
    if (configPath !== rc()) throw new Error(`tco takes ${configPath} as ~/.tcorc, not ${rc()}`);
    expect(json('init', box.vault).status).toBe(0);
    taskId = json('add', 'Writing').body.taskId as string;
    expect(json('start', taskId).status).toBe(0);
    expect(json('stop', taskId).status).toBe(0);
    whole = readFileSync(rc(), 'utf8');
    ({ deviceId } = JSON.parse(whole) as { deviceId: string });
    expect(inboxes()).toEqual([deviceId]);
  });
  afterEach(() => box.dispose());

  it('says ~/.tcorc is broken instead of asking for tco init, and tco init keeps the inbox', () => {
    writeFileSync(rc(), whole.replace(',', ''));

    const refused = json('list');
    expect(refused).toMatchObject({ status: 1, body: { success: false, code: 'not_found' } });
    expect(refused.body.error).toMatch(/\.tcorc is not valid JSON\. .* fix it rather than removing it or running tco init\./);

    expect(json('init', box.vault)).toEqual({ status: 0, stderr: '', body: { success: true, vaultPath: box.vault } });
    expect(JSON.parse(readFileSync(rc(), 'utf8'))).toEqual({ vaultPath: box.vault, deviceId });
    expect(stateOfTask()).toBe('done');
    const second = json('add', 'Reading').body.taskId as string;
    expect(json('start', second).status).toBe(0);
    expect(json('stop', second).status).toBe(0);
    expect(inboxes()).toEqual([deviceId]);
  });

  it('stops tco init with nothing written while the deviceId is cut short, until it is fixed as the error says', () => {
    writeFileSync(rc(), whole.slice(0, whole.indexOf(deviceId) + deviceId.length - 4));
    const before = files();

    const readonly = runTcoAsWritten({ vault: '', home: box.home }, ['init', box.vault, '--json', '--dry-run']);
    for (const { status, stdout } of [tco('init', box.vault, '--json'), readonly, box.runWithEnv({ TCO_READONLY: '1' }, 'init', box.vault, '--json')]) {
      expect({ status, body: JSON.parse(stdout) as Json }).toEqual({
        status: 1, body: { success: false, code: 'io_error', error: expect.stringContaining(`TaskChute/Log/inbox/ has ${deviceId}.`) },
      });
    }
    expect(files()).toEqual(before);

    writeFileSync(rc(), JSON.stringify({ vaultPath: box.vault, deviceId }));
    expect(stateOfTask()).toBe('done');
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
        status: 1, body: { success: false, code: 'io_error', error: expect.stringContaining(`TaskChute/Log/inbox/ has ${deviceId}.`) },
      });
      expect(readFileSync(rc(), 'utf8')).toBe(text);
    }
  });

  it('writes an empty ~/.tcorc anew, and names the inbox on stderr so that it can be put back', () => {
    writeFileSync(rc(), '');

    const { status, stderr, body } = json('init', box.vault);

    expect({ status, body }).toEqual({ status: 0, body: { success: true, vaultPath: box.vault } });
    expect(stderr.trimEnd().split('\n')).toEqual([expect.stringContaining(`TaskChute/Log/inbox/ has ${deviceId}.`)]);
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
