import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CLI, runTcoAsync, Sandbox, type RunResult } from './tco';

/** Another build to run instead, as in start-parallel.test.ts: TCO_PARALLEL_CLI=/path/to/another/dist/tco.js. */
const TCO = process.env.TCO_PARALLEL_CLI ? resolve(process.env.TCO_PARALLEL_CLI) : CLI;

/** Loaded into tco before dist/tco.js: each read of ~/.tcorc takes READ_MS more, so that two tcos let go at once both read it before either writes. */
const PRELOAD = `
const fsp = require('node:fs/promises');
const { readFile } = fsp;
fsp.readFile = async (file, ...rest) => {
  const read = await readFile(file, ...rest).then(value => ({ value }), error => ({ error }));
  if (String(file).endsWith('.tcorc')) await new Promise(done => setTimeout(done, Number(process.env.READ_MS)));
  if (read.error) throw read.error;
  return read.value;
};
`;

jest.setTimeout(60_000);

describe('the first deviceId (CLI E2E, LEV-735)', () => {
  let box: Sandbox;
  let ids: string[];
  const rc = (): string => join(box.home, '.tcorc');
  const lock = (): string => join(box.home, '.tcorc.lock');
  const saved = (): Record<string, unknown> => JSON.parse(readFileSync(rc(), 'utf8')) as Record<string, unknown>;
  const inboxes = (): string[] => readdirSync(box.path('TaskChute/Log/inbox'));
  const states = (): string[] => box.json<{ tasks: Array<{ taskId: string; state: string }> }>('list').body.tasks
    .filter(task => ids.includes(task.taskId)).map(task => task.state);

  /** Starts tco with PRELOAD, not waiting for it. */
  const slowly = (readMs: number, ...args: string[]): Promise<RunResult> => {
    const preload = join(box.root, 'preload.cjs');
    writeFileSync(preload, PRELOAD);
    return runTcoAsync(box, [...args, '--json'], { NODE_OPTIONS: `--require ${preload.replaceAll('\\', '/')}`, READ_MS: String(readMs) }, TCO);
  };

  beforeEach(() => {
    box = new Sandbox();
    ids = ['ひとつめ', 'ふたつめ'].map(title => box.json<{ taskId: string }>('add', title).body.taskId);
    for (const id of ids) expect(box.json('start', id).status).toBe(0);
  });

  afterEach(() => box.dispose());

  it.each([['there is no ~/.tcorc', false], ['~/.tcorc has only the vault path', true]])(
    'is one for two tco stop at once, and both runs are done, when %s', async (_name, initialized) => {
      if (initialized) expect(box.run('init', box.vault).status).toBe(0);

      const stopped = await Promise.all(ids.map(id => slowly(200, 'stop', id)));

      expect(stopped.map(({ status, stdout }) => [status, stdout.includes('"success": true')])).toEqual([[0, true], [0, true]]);
      expect(saved()).toEqual({ ...(initialized && { vaultPath: box.vault }), deviceId: expect.stringMatching(/^tc-dev-tco-/) });
      expect(inboxes()).toEqual([saved().deviceId]);
      expect(states()).toEqual(['done', 'done']);
      expect(readdirSync(box.home)).toEqual(['.tcorc']);
    });

  it('is kept by a tco init that read ~/.tcorc before tco stop wrote it', async () => {
    expect(box.run('init', box.vault).status).toBe(0);

    const init = slowly(1_000, 'init', box.vault);
    const stop = slowly(0, 'stop', ids[0]);

    expect([(await init).status, (await stop).status]).toEqual([0, 0]);
    expect(saved()).toEqual({ vaultPath: box.vault, deviceId: inboxes()[0] });
  });

  /** `<pid> <random>`, as tco writes it. No process has the first pid; the other is this test's, which runs. */
  it.each([['is gone', 2 ** 31 - 1], ['is another program by now', process.pid]])(
    'is made though a tco that was killed left its lock, when its pid %s', (_name, pid) => {
      writeFileSync(lock(), `${pid} ${'0'.repeat(24)}`);

      expect(box.json('stop', ids[0]).status).toBe(0);

      expect(inboxes()).toEqual([saved().deviceId]);
      expect(existsSync(lock())).toBe(false);
    });

  it('is made without the lock where something else has its name, which stays', () => {
    mkdirSync(lock());

    expect(box.json('stop', ids[0]).status).toBe(0);

    expect(inboxes()).toEqual([saved().deviceId]);
    expect(existsSync(lock())).toBe(true);
  });
});
