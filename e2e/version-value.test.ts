import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Command } from 'commander';
import { CLI, runTcoAsync, runTcoAsWritten, Sandbox, type RunResult } from './tco';

const VERSION = (JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')) as { version: string }).version;
const VALUES = ['--version', '-V', '-Vault was locked'];
const RUN = 'ai-run-1772067600000-1';

/** Every place of every command that takes a value, as the arguments that put `value` there. */
async function placesOfValues(): Promise<Array<{ place: string; argsWith: (value: string) => string[] }>> {
  const { createProgram } = await import(CLI) as { createProgram: () => Command };
  const places: Awaited<ReturnType<typeof placesOfValues>> = [];
  const walk = (command: Command, path: string[]): void => {
    for (const sub of command.commands) {
      const name = [...path, sub.name()];
      if (sub.commands.length > 0) {
        walk(sub, name);
        continue;
      }
      const filled = sub.registeredArguments.map(() => 'x');
      sub.registeredArguments.forEach((argument, i) => {
        places.push({ place: `${name.join(' ')} <${argument.name()}>`, argsWith: value => [...name, ...filled.map((x, j) => (j === i ? value : x))] });
      });
      for (const option of sub.options.filter(({ required, optional }) => required || optional)) {
        places.push({ place: `${name.join(' ')} ${option.long}`, argsWith: value => [...name, ...filled, option.long as string, value] });
      }
    }
  };
  walk(createProgram(), []);
  return places;
}

describe('値が --version か -V で始まる時（LEV-546、ビルド済み CLI）', () => {
  let sandbox: Sandbox;

  beforeEach(() => {
    sandbox = new Sandbox();
  });
  afterEach(() => sandbox.dispose());

  const filesOf = (folder: string): Record<string, string> => Object.fromEntries((readdirSync(folder, { recursive: true }) as string[])
    .filter(file => statSync(join(folder, file)).isFile())
    .map(file => [file, readFileSync(join(folder, file), 'utf8')]));

  it('値を取る全部のコマンドで、版の表示と読まず、何もせずに成功で終わらない', async () => {
    const runs = (await placesOfValues()).flatMap(({ place, argsWith }) => VALUES.map(value => ({ place: `${place} = ${value}`, args: argsWith(value) })));
    expect(runs.length).toBeGreaterThan(300);
    const silent: string[] = [];
    const work = runs.values();
    await Promise.all(Array.from({ length: 8 }, async () => {
      for (const { place, args } of work) {
        const { status, stdout } = await runTcoAsync(sandbox, ['--json', ...args], { TCO_READONLY: '1', TCO_DISABLE_LIVE_URI: '1' });
        if (status === 0 && ['', VERSION].includes(stdout.trim())) silent.push(place);
      }
    }));
    expect(silent).toEqual([]);
  }, 180_000);

  it.each(VALUES)('ai report の --summary と --artifact に空白区切りで渡した %s が、その文字のまま残る', value => {
    const { taskId } = sandbox.json<{ taskId: string }>('add', 'e2e report', '--ai', '--prompt', 'x').body;
    const args = ['ai', 'report', taskId, '--run', RUN, '--outcome', 'succeeded', '--summary', value, '--artifact', value];
    const report = { outcome: 'succeeded', summary: value, artifacts: [value] };
    const untouched = filesOf(sandbox.root);

    const planned = sandbox.json(...args, '--dry-run');
    expect(planned).toMatchObject({ status: 0, body: { success: true, dryRun: true, ...report } });
    expect(sandbox.run(...args, '--dry-run').status).toBe(0);
    for (const json of [[], ['--json']]) expect(sandbox.runWithEnv({ TCO_READONLY: '1' }, ...args, ...json).status).toBe(1);
    expect(filesOf(sandbox.root)).toEqual(untouched);

    const human = sandbox.run(...args);
    expect(human.status).toBe(0);
    expect(human.stdout.trim()).not.toBe(VERSION);
    expect(JSON.parse(readFileSync(sandbox.path('TaskChute', 'AI', 'Logs', `${RUN}.report.json`), 'utf8'))).toMatchObject(report);
    expect(sandbox.json(...args)).toMatchObject({ status: 0, body: { success: true, changed: false, ...report } });
  });

  it.each(VALUES)('位置の引数に渡した %s は、知らないオプションとして invalid_argument で断り、何も書かない', value => {
    const untouched = filesOf(sandbox.root);
    const refused = sandbox.json('add', value);
    expect(refused).toEqual({ status: 1, body: { success: false, error: `unknown option '${value}'`, code: 'invalid_argument' } });
    expect(sandbox.run('add', value)).toMatchObject({ status: 1, stdout: '', stderr: expect.stringContaining(`unknown option '${value}'`) as string });
    expect(filesOf(sandbox.root)).toEqual(untouched);

    expect(runTcoAsWritten(sandbox, ['add', '--json', '--', value]).status).toBe(0);
    expect(Object.keys(filesOf(sandbox.root))).toContain(join('vault', 'TaskChute', 'Task', `${value}.md`));
  });

  it('版を聞く形は、版だけを出して exit 0 のまま', () => {
    const asked = (...args: string[]): RunResult => runTcoAsWritten(sandbox, args);
    const shown = { status: 0, stdout: `${VERSION}\n`, stderr: '' };
    for (const args of [
      ['--version'], ['-V'], ['--vault', sandbox.vault, '--version'], ['--dry-run', '-V'], ['--version', 'list'],
      // A group, and a command that takes no argument, have no value the flag could be.
      ['goal', '--version'], ['doctor', '--version'], ['goal', 'list', '-V'], ['--vault', sandbox.vault, 'today', '--version', '--dry-run'],
    ]) {
      expect({ args, ...asked(...args) }).toEqual({ args, ...shown });
    }
    expect(asked('--version', '--json')).toEqual({ status: 0, stdout: '', stderr: '' });
    for (const help of [['--help'], ['help'], ['--vault=x', '--help']]) expect(asked(...help).stdout).toContain('-V, --version');
  });

  it('--vault の値の --version は Vault のパスのまま', () => {
    const empty = mkdtempSync(join(tmpdir(), 'tco-546-'));
    try {
      const refused = runTcoAsWritten({ vault: empty, home: sandbox.home }, ['--vault', '--version', 'list', '--json']);
      expect(refused.status).toBe(1);
      expect(JSON.parse(refused.stdout)).toMatchObject({ success: false, error: expect.stringContaining('--version') as string });
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});
