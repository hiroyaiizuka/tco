import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { runTcoAsync, Sandbox, type RunResult } from './tco';

const LOGS = 'TaskChute/AI/Logs';
const RUN = 'ai-run-1772067600000-1-0000000a';

type Body = Record<string, unknown>;
const parsed = ({ stdout }: RunResult): Body => JSON.parse(stdout) as Body;

describe('tco ai wait（ビルド済み CLI、LEV-483）', () => {
  let sandbox: Sandbox;
  let taskId: string;

  beforeEach(() => {
    sandbox = new Sandbox();
    ({ taskId } = sandbox.json<{ taskId: string }>('add', 'e2e wait', '--ai', '--prompt', 'Summarize').body);
  });
  afterEach(() => sandbox.dispose());

  /** The ledger as TaskChute writes it once it ships the ledger (PR 403 of taskchute-for-obsidian at f5be493c), under the sandbox's HOME. */
  function writeLedger(ended: boolean): void {
    const mark = createHash('sha256').update(realpathSync.native(sandbox.vault).normalize('NFC'), 'utf8').digest('hex').slice(0, 24);
    const folder = join(sandbox.home, '.taskchute', 'runtime');
    mkdirSync(folder, { recursive: true });
    const run = {
      runId: RUN, taskId, mode: 'headless', status: ended ? 'succeeded' : 'running', startedAt: '2026-02-26T01:00:00.000Z',
      endedAt: ended ? '2026-02-26T01:05:30.000Z' : null, log: ended ? 'saved' : null,
    };
    writeFileSync(join(folder, `${mark}.json`), `${JSON.stringify({ schemaVersion: 1, updatedAt: new Date().toISOString(), runs: [run] })}\n`);
  }

  function writeLog(): void {
    const folder = sandbox.path(...LOGS.split('/'), '2026-02');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, '20260226-100000-e2e-wait.md'), ['---', `task_id: ${taskId}`, 'task_name: "e2e wait"', 'host: claude',
      'status: succeeded', `run_id: "${RUN}"`, 'started_at: "2026-02-26T01:00:00.000Z"', 'ended_at: "2026-02-26T01:05:30.000Z"',
      'exit_code: 0', 'cost_usd: 0.12', '---', ''].join('\n'));
  }

  /** Every file under the sandbox (vault and HOME), with its content and mtime. */
  function files(): Map<string, string> {
    const found = new Map<string, string>();
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else found.set(relative(sandbox.root, path), `${statSync(path).mtimeMs} ${readFileSync(path, 'utf-8')}`);
      }
    };
    walk(sandbox.root);
    return found;
  }

  it.each([
    ['as it is', {}, []],
    ['under TCO_READONLY=1', { TCO_READONLY: '1' }, []],
    ['under --dry-run', {}, ['--dry-run']],
  ])('times out with exit 2 and the runs, writing nothing, %s', async (_name, env: Record<string, string>, flags: string[]) => {
    writeLedger(false);
    const before = files();

    const result = await runTcoAsync(sandbox, ['ai', 'wait', taskId, '--timeout', '0.05', '--json', ...flags], env);

    expect(result.status).toBe(2);
    expect(parsed(result)).toMatchObject({
      success: false, code: 'conflict', reason: 'wait_timed_out', timedOut: true,
      runs: [{ taskId, runId: RUN, title: 'e2e wait', done: false, status: 'running' }],
    });
    expect(result.stderr).toBe('');
    expect(files()).toEqual(before);
  });

  it('returns with exit 0 once the run ends while it waits', async () => {
    writeLedger(false);
    const waiting = runTcoAsync(sandbox, ['ai', 'wait', taskId, '--run', RUN, '--timeout', '0.5', '--json']);
    await new Promise(done => setTimeout(done, 1500));
    writeLog();
    writeLedger(true);

    const result = await waiting;

    expect(result.status).toBe(0);
    expect(parsed(result)).toEqual({
      success: true,
      action: 'ai-wait',
      runs: [{
        taskId, runId: RUN, title: 'e2e wait', done: true, queued: false, status: 'succeeded', outcome: null, summary: null, artifacts: [],
        startedAt: '2026-02-26T01:00:00.000Z', endedAt: '2026-02-26T01:05:30.000Z', durationSec: 330, costUsd: 0.12, exitCode: 0, newRunId: null,
      }],
    });
  });

  it('hands a large output whole to a pipe before it exits 2', async () => {
    writeLedger(false);
    mkdirSync(sandbox.path(...LOGS.split('/')), { recursive: true });
    const artifacts = Array.from({ length: 50 }, (_, i) => `out/${String(i).padStart(2, '0')}-${'あ'.repeat(1990)}`);
    writeFileSync(sandbox.path(...LOGS.split('/'), `${RUN}.report.json`), `${JSON.stringify({
      schemaVersion: 1, runId: RUN, taskId, outcome: 'succeeded', summary: 'x', artifacts, reportedAt: '2026-02-26T01:05:00.000Z',
    })}\n`);

    const result = await runTcoAsync(sandbox, ['ai', 'wait', taskId, '--timeout', '0.02', '--json']);

    expect(result.status).toBe(2);
    expect(Buffer.byteLength(result.stdout)).toBeGreaterThan(256 * 1024);
    expect((parsed(result).runs as Array<{ artifacts: string[] }>)[0].artifacts).toEqual(artifacts);
  });

  it('prints the runs to people, and the error with them', async () => {
    writeLedger(false);

    const result = await runTcoAsync(sandbox, ['ai', 'wait', taskId, '--timeout', '0.02']);

    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe(`Error: Timed out after 0.02m: 1 of 1 run has not ended. Nothing was written and tco stopped no run: see tco ai logs to know whether it ended.\ne2e wait (${RUN}): not ended, running\n`);
  });
});
