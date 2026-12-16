import { cpSync } from 'node:fs';
import { join } from 'node:path';
import { filesOf, placesOfValues } from './commandValues';
import { runTcoAsWritten, runTcoAsync, Sandbox, type RunResult } from './tco';

const RUN = 'ai-run-1772067600000-1';

describe('オプションの値の位置に全体のオプションが来た時（LEV-546、ビルド済み CLI）', () => {
  let sandbox: Sandbox;
  let taskId: string;
  /** Another vault that has the same task: where a misread `--vault` would write. */
  let other: string;
  let untouched: Record<string, string>;

  beforeEach(() => {
    sandbox = new Sandbox();
    taskId = sandbox.json<{ taskId: string }>('add', 'e2e value', '--ai', '--prompt', 'x').body.taskId;
    other = join(sandbox.root, 'other');
    cpSync(sandbox.vault, other, { recursive: true });
    untouched = filesOf(sandbox.root);
  });
  afterEach(() => sandbox.dispose());

  const run = (...args: string[]): RunResult => runTcoAsWritten(sandbox, ['--vault', sandbox.vault, ...args]);
  const report = (...rest: string[]): string[] => ['ai', 'report', taskId, '--run', RUN, '--outcome', 'succeeded', ...rest];
  const refusal = (option: string, word: string): string =>
    `option '${option}' needs a value, but tco reads the '${word}' after it as its own option. Write that option after the value, or join the value with =, as in ${option.replace(' ', '=')}, to pass that text.`;

  it.each(['-Vault was locked', 'ordinary'])('ai report の --artifact の後ろの --vault=<別の Vault> を断り、どちらの Vault にも書かない（要約は %s）', summary => {
    const args = report('--summary', summary, '--artifact', `--vault=${other}`, '--artifact=proof.md');
    const error = refusal('--artifact <pathOrUrl>', `--vault=${other}`);

    const refused = run(...args, '--json');
    expect(refused.status).toBe(1);
    expect(JSON.parse(refused.stdout)).toEqual({ success: false, error, code: 'invalid_argument' });
    expect(run(...args)).toEqual({ status: 1, stdout: '', stderr: `Error: ${error}\n` });
    expect(filesOf(sandbox.root)).toEqual(untouched);
  });

  it.each(['-Vision', 'ordinary'])('edit の --body の後ろの --vault=<別の Vault> を断り、どちらの Vault の本文も変えない（題は %s）', title => {
    const refused = run('edit', taskId, '--title', title, '--body', `--vault=${other}`, '--no-time', '--json');
    expect(refused.status).toBe(1);
    expect(JSON.parse(refused.stdout)).toEqual({ success: false, error: refusal('--body <text>', `--vault=${other}`), code: 'invalid_argument' });
    expect(filesOf(sandbox.root)).toEqual(untouched);
  });

  it('= でつないだ値は文字のまま、--vault で選んだ Vault だけに残る', () => {
    const { status } = run(...report('--summary=--json', `--artifact=--vault=${other}`, '--artifact=--dry-run', '--artifact=proof.md'));
    expect(status).toBe(0);
    const written = filesOf(sandbox.root);
    const file = join('vault', 'TaskChute', 'AI', 'Logs', `${RUN}.report.json`);
    expect(JSON.parse(written[file])).toMatchObject({ summary: '--json', artifacts: [`--vault=${other}`, '--dry-run', 'proof.md'] });
    expect(Object.keys(written).filter(name => written[name] !== untouched[name])).toEqual([file]);
  });

  it('値の後ろと位置の引数の後ろに書いた全体のオプションは、今までどおり効く', () => {
    const { status, stdout } = run('add', 'later', '--time', '10:00', '--vault', other, '--json');
    expect({ status, body: JSON.parse(stdout) as unknown }).toMatchObject({ status: 0, body: { success: true } });
    const written = Object.keys(filesOf(sandbox.root)).filter(name => !(name in untouched));
    expect(written).toContain(join('other', 'TaskChute', 'Task', 'later.md'));
    expect(written.filter(name => name.startsWith('vault'))).toEqual([]);
  });

  it('値を取る全部のオプションで断り、どちらの Vault にも書かない', async () => {
    const places = (await placesOfValues()).filter(({ place }) => !place.endsWith('>'));
    expect(places.length).toBeGreaterThan(100);
    const runs = places.flatMap(({ place, argsWith }) => ['--json', '--dry-run', '--vault', `--vault=${other}`].map(word => ({ place, word, args: argsWith(word) })));
    const accepted: string[] = [];
    const work = runs.values();
    await Promise.all(Array.from({ length: 8 }, async () => {
      for (const { place, word, args } of work) {
        const { status, stdout } = await runTcoAsync(sandbox, ['--json', ...args, '--no-such-option']);
        const { error } = JSON.parse(stdout) as { error: string };
        if (status !== 1 || !error.startsWith(`option '${place.split(' ').at(-1)} <`) || !error.includes(`tco reads the '${word}' after it`)) accepted.push(`${place} ${word}: ${error}`);
      }
    }));
    expect(accepted).toEqual([]);
    expect(filesOf(sandbox.root)).toEqual(untouched);
  }, 180_000);
});
