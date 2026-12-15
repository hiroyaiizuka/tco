import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { runTco, Sandbox, startTco, type RunResult } from './tco';

const LOGS = 'TaskChute/AI/Logs';
const RUN = 'ai-run-1772067600000-1';
/** 300 KB as UTF-8: more than a pipe and the buffer of a reader that does not read take in. */
const ARTIFACTS = Array.from({ length: 50 }, () => '字'.repeat(2000));

interface Unread {
  stdout: Readable;
  end: () => Promise<{ status: number | null; signal: NodeJS.Signals | null; stderr: string }>;
}

describe('大きな出力を、すぐには読まないパイプで受ける（ビルド済み CLI）', () => {
  let sandbox: Sandbox;
  let conflict: string[];

  beforeEach(() => {
    sandbox = new Sandbox();
    const { taskId, filePath } = sandbox.json<{ taskId: string; filePath: string }>('add', 'e2e pipe', '--ai', '--prompt', 'x').body;
    const logs = sandbox.path(...LOGS.split('/'));
    mkdirSync(join(logs, '2026-02'), { recursive: true });
    writeFileSync(join(logs, '2026-02', '20260226-100000-e2e-pipe.md'), ['---', `task_path: ${JSON.stringify(filePath)}`,
      `run_id: ${RUN}`, 'status: succeeded', 'started_at: "2026-02-26T01:00:00.000Z"', '---', ''].join('\n'));
    // Written here, not by tco: Windows takes no command line this long.
    writeFileSync(join(logs, `${RUN}.report.json`), JSON.stringify({
      schemaVersion: 1, runId: RUN, taskId, outcome: 'succeeded', summary: 'A', artifacts: ARTIFACTS, reportedAt: '2026-02-26T01:00:00.000Z',
    }));
    conflict = ['ai', 'report', taskId, '--run', RUN, '--outcome', 'failed', '--summary', 'B', '--json'];
  });
  afterEach(() => sandbox.dispose());

  /** Starts tco and leaves its output unread until tco has ended, or has had time to with the pipe full. */
  async function leaveUnread(args: string[], env: Record<string, string>): Promise<Unread> {
    const child = startTco(sandbox, args, env);
    const exit = once(child, 'exit') as Promise<[number | null, NodeJS.Signals | null]>;
    const closed = once(child, 'close');
    const stderr: string[] = [];
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => stderr.push(chunk));
    await once(child.stdout, 'readable');
    await Promise.race([exit, new Promise(resolve => setTimeout(resolve, 300))]);
    return {
      stdout: child.stdout,
      end: async () => {
        await closed;
        const [status, signal] = await exit;
        return { status, signal, stderr: stderr.join('') };
      },
    };
  }

  async function readLate(args: string[], env: Record<string, string>): Promise<RunResult> {
    const { stdout, end } = await leaveUnread(args, env);
    const chunks: string[] = [];
    stdout.setEncoding('utf8').on('data', (chunk: string) => chunks.push(chunk));
    const { status, stderr } = await end();
    return { status, stdout: chunks.join(''), stderr };
  }

  const MODES: Array<[string, string[], Record<string, string>]> = [
    ['普通の実行', [], {}],
    ['--dry-run', ['--dry-run'], {}],
    ['TCO_READONLY=1', [], { TCO_READONLY: '1' }],
  ];

  it.each(MODES)('失敗の JSON が最後まで届く：%s', async (_name, more, env) => {
    const args = [...conflict, ...more];
    const late = await readLate(args, env);

    expect([late.status, late.stderr]).toEqual([1, '']);
    expect(JSON.parse(late.stdout)).toMatchObject({ success: false, reason: 'report_conflict', existing: { outcome: 'succeeded', artifacts: ARTIFACTS } });
    expect(late).toEqual(runTco(sandbox, args, undefined, env));
  });

  it('成功の JSON も最後まで届く', async () => {
    const late = await readLate(['ai', 'logs', '--month', '2026-02', '--json'], {});

    expect(late.status).toBe(0);
    expect(JSON.parse(late.stdout)).toMatchObject({ success: true, runs: [{ runId: RUN, artifacts: ARTIFACTS }] });
  });

  it.each(MODES)('読む側が先に閉じたら、待ち続けず、例外も出さずに、同じ終了コードで終わる：%s', async (_name, more, env) => {
    const { stdout, end } = await leaveUnread([...conflict, ...more], env);
    stdout.destroy();

    expect(await end()).toEqual({ status: 1, signal: null, stderr: '' });
  });
});
