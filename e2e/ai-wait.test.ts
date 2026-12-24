import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { runTcoAsync, Sandbox, type RunResult } from './tco';

const LOGS = 'TaskChute/AI/Logs';
const RUN = 'ai-run-1772067600000-1-0000000a';

type Body = Record<string, unknown>;
const parsed = ({ stdout }: RunResult): Body => JSON.parse(stdout) as Body;

// Several tco runs a test, one after another.
jest.setTimeout(30_000);

describe('tco ai wait（ビルド済み CLI、LEV-483）', () => {
  let sandbox: Sandbox;
  let taskId: string;

  beforeEach(() => {
    sandbox = new Sandbox();
    ({ taskId } = sandbox.json<{ taskId: string }>('add', 'e2e wait', '--ai', '--prompt', 'Summarize').body);
  });
  afterEach(() => sandbox.dispose());

  /**
   * The ledger as TaskChute writes it once it ships the ledger (PR 403 of taskchute-for-obsidian), under the sandbox's
   * HOME: one headless run at work, but for what `more` says.
   */
  function writeLedger(more: Body = {}): void {
    const mark = createHash('sha256').update(realpathSync.native(sandbox.vault).normalize('NFC'), 'utf8').digest('hex').slice(0, 24);
    const folder = join(sandbox.home, '.taskchute', 'runtime');
    mkdirSync(folder, { recursive: true });
    const run = { runId: RUN, taskId, mode: 'headless', status: 'running', startedAt: '2026-02-26T01:00:00.000Z', endedAt: null, log: null, ...more };
    writeFileSync(join(folder, `${mark}.json`), `${JSON.stringify({ schemaVersion: 1, updatedAt: new Date().toISOString(), runs: [run] })}\n`);
  }

  const over = (status: string, log: string): Body => ({ status, endedAt: '2026-02-26T01:05:30.000Z', log });

  function writeLog(status = 'succeeded'): void {
    const folder = sandbox.path(...LOGS.split('/'), '2026-02');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, '20260226-100000-e2e-wait.md'), ['---', `task_id: ${taskId}`, 'task_name: "e2e wait"', 'host: claude',
      `status: ${status}`, `run_id: "${RUN}"`, 'started_at: "2026-02-26T01:00:00.000Z"', 'ended_at: "2026-02-26T01:05:30.000Z"',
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
    writeLedger();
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
    writeLedger();
    const waiting = runTcoAsync(sandbox, ['ai', 'wait', taskId, '--run', RUN, '--timeout', '0.5', '--json']);
    await new Promise(done => setTimeout(done, 1500));
    writeLog();
    writeLedger(over('succeeded', 'saved'));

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
    writeLedger();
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

  const waitFor = (minutes: string, ...run: string[]): Promise<RunResult> =>
    runTcoAsync(sandbox, ['ai', 'wait', taskId, ...run, '--timeout', minutes, '--json']);
  const report = (): RunResult => sandbox.run('ai', 'report', taskId, '--run', RUN, '--outcome', 'succeeded', '--summary', 'Done', '--json');
  const pause = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));

  describe('a chat in the ledger (LEV-678)', () => {
    const SINCE = '2026-02-26T01:01:00.000Z';
    const openChat = {
      runId: RUN, title: 'e2e wait', done: false, queued: false, status: 'running', outcome: null, summary: null, artifacts: [],
      startedAt: '2026-02-26T01:00:00.000Z', endedAt: null, durationSec: null, costUsd: null, exitCode: null, newRunId: null,
    };

    // Every value the plugin writes, none, and one a later version may write: the wait goes by none of them.
    it.each<[string, Body]>([
      ['working', { activity: 'working', activityAt: SINCE }],
      ['waiting', { activity: 'waiting', activityAt: SINCE }],
      ['idle', { activity: 'idle', activityAt: SINCE }],
      ['not told', {}],
      ['not known', { activity: 'dreaming', activityAt: SINCE }],
    ])('waits while it has not reported, and returns by its report though it stays open: activity %s', async (_name, activity) => {
      writeLedger({ mode: 'chat', ...activity });

      const waited = await waitFor('0.01', '--run', RUN);
      expect(waited.status).toBe(2);
      expect(parsed(waited)).toMatchObject({ reason: 'wait_timed_out', runs: [{ ...openChat, taskId }] });

      expect(report().status).toBe(0);
      const returned = await waitFor('0.01', '--run', RUN);
      expect(returned.status).toBe(0);
      expect(parsed(returned)).toEqual({
        success: true,
        action: 'ai-wait',
        runs: [{
          ...openChat, taskId, done: true, outcome: 'succeeded', summary: 'Done',
          warnings: [{
            code: 'terminal-still-open',
            message: 'The run reported its work done while its chat stays open, so its end, time and cost are not known yet: see tco ai logs once its chat is closed.',
          }],
        }],
      });
    });

    it('returns once it reports while tco waits', async () => {
      writeLedger({ mode: 'chat', activity: 'working', activityAt: SINCE });
      const waiting = waitFor('0.5', '--run', RUN);
      await pause(1500);
      expect(report().status).toBe(0);

      const result = await waiting;

      expect(result.status).toBe(0);
      expect(parsed(result)).toMatchObject({ runs: [{ done: true, status: 'running', outcome: 'succeeded' }] });
    });

    it.each<[string, Body]>([
      ['saved', { costUsd: 0.12, warnings: [{ code: 'may-still-run' }] }],
      ['failed', { costUsd: null, warnings: [{ code: 'log-unavailable' }, { code: 'may-still-run' }] }],
    ])('cut off, returns while it has no log, waits once that is being saved after all, and returns once it is %s', async (log, fields) => {
      writeLedger({ mode: 'chat', ...over('interrupted', 'none') });
      const unlogged = await waitFor('0.01', '--run', RUN);
      expect(unlogged.status).toBe(0);
      expect(parsed(unlogged)).toMatchObject({ runs: [{ done: true, status: 'interrupted', costUsd: null }] });

      writeLedger({ mode: 'chat', ...over('interrupted', 'saving') });
      const saving = await waitFor('0.01', '--run', RUN);
      expect(saving.status).toBe(2);
      expect(parsed(saving)).toMatchObject({ reason: 'wait_timed_out', runs: [{ done: false, status: 'interrupted' }] });

      const waiting = waitFor('0.5', '--run', RUN);
      await pause(1500);
      if (log === 'saved') writeLog('interrupted');
      writeLedger({ mode: 'chat', ...over('interrupted', log) });
      const result = await waiting;

      expect(result.status).toBe(0);
      expect(parsed(result)).toMatchObject({ runs: [{ done: true, status: 'interrupted', ...fields }] });
    });
  });

  describe('a TaskChute that writes no ledger', () => {
    it('waits past a report until the log of the run is there, with not-in-ledger', async () => {
      expect(report().status).toBe(0);
      const waited = await waitFor('0.01', '--run', RUN);
      expect(waited.status).toBe(2);
      expect(parsed(waited)).toMatchObject({
        reason: 'wait_timed_out', runs: [{ done: false, status: null, outcome: 'succeeded', warnings: [{ code: 'not-in-ledger' }] }],
      });

      writeLog('stopped');
      const returned = await waitFor('0.01', '--run', RUN);
      expect(returned.status).toBe(0);
      expect(parsed(returned)).toMatchObject({
        runs: [{ done: true, status: 'stopped', outcome: 'succeeded', costUsd: 0.12, warnings: [{ code: 'not-in-ledger' }] }],
      });
    });

    it('cannot tell which run to wait for without --run', async () => {
      const result = await waitFor('0.01');

      expect(result.status).toBe(1);
      expect(parsed(result)).toMatchObject({ success: false, reason: 'run_record_unavailable' });
    });
  });

  it('prints the runs to people, and the error with them', async () => {
    writeLedger();

    const result = await runTcoAsync(sandbox, ['ai', 'wait', taskId, '--timeout', '0.02']);

    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe(`Error: Timed out after 0.02m: 1 of 1 run has not ended. Nothing was written and tco stopped no run: see tco ai logs to know whether it ended.\ne2e wait (${RUN}): not ended, running\n`);
  });
});
