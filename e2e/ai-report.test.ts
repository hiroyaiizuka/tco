import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { runTcoAsync, Sandbox, type RunResult } from './tco';

const LOGS = 'TaskChute/AI/Logs';
const RUN = 'ai-run-1772067600000-1';

type Body = Record<string, unknown>;
const parsed = ({ stdout }: RunResult): Body => JSON.parse(stdout) as Body;

/**
 * Loaded before dist/tco.js. ROLE names the process. With HOLD it waits, its report's temp file written whole, right
 * before the report takes its name; every process says when it first looked whether the holder of a lock runs. It
 * gives up by itself, so a failed test leaves none behind.
 */
const PRELOAD = `
const fsp = require('node:fs/promises');
const fs = require('node:fs');
const path = require('node:path');
const { rename } = fsp;
const { ROLE, GATES, HOLD } = process.env;
const say = what => fs.writeFileSync(path.join(GATES, ROLE + '.' + what), '');
fsp.rename = async (from, to) => {
  if (HOLD === '1' && String(to).endsWith('.report.json')) {
    const since = Date.now();
    say('held');
    while (!fs.existsSync(path.join(GATES, ROLE + '.go'))) {
      if (Date.now() - since > 60000) process.exit(99);
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  }
  return rename(from, to);
};
const kill = process.kill.bind(process);
process.kill = (pid, signal) => {
  const result = kill(pid, signal);
  if (signal === 0) say('waits');
  return result;
};
`;

// The run ID is typed here or set as TCO_RUN_ID by the test. That the plugin hands its own run the ID is not tested here.
describe('tco ai report（ビルド済み CLI）', () => {
  let sandbox: Sandbox;
  let taskId: string;
  let filePath: string;

  beforeEach(() => {
    sandbox = new Sandbox();
    ({ taskId, filePath } = sandbox.json<{ taskId: string; filePath: string }>('add', 'e2e report', '--ai', '--prompt', 'Summarize').body);
  });
  afterEach(() => sandbox.dispose());

  const reportFile = (): string => sandbox.path(...LOGS.split('/'), `${RUN}.report.json`);
  const report = (task: string, runId: string, ...content: string[]) => sandbox.json('ai', 'report', task, '--run', runId, ...content);
  const DONE = ['--outcome', 'succeeded', '--summary', '3 件を要約した', '--artifact', 'out/a.md', '--artifact', 'https://example.com/b'];
  const inLogs = (): string[] => {
    const folder = sandbox.path(...LOGS.split('/'));
    return existsSync(folder) ? readdirSync(folder).sort() : [];
  };

  function writeLog(name: string, runId: string, startedAt: string): void {
    const folder = sandbox.path(...LOGS.split('/'), startedAt.slice(0, 7));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `${name}-e2e-report.md`), ['---', `task_path: ${JSON.stringify(filePath)}`, 'task_name: "e2e report"', 'host: claude',
      'status: succeeded', `run_id: ${JSON.stringify(runId)}`, `started_at: "${startedAt}"`, 'exit_code: 0', '---', '', '## Transcript', ''].join('\n'));
  }

  /**
   * Reports `content` for RUN while another tco, which reports for `aheadRun`, has the lock and is about to write.
   * `meanwhile` runs once the second one waits for the lock; after it the first goes on.
   */
  async function reportDuring(aheadRun: string, content: string[], meanwhile: () => void): Promise<{ ahead: RunResult; waited: RunResult }> {
    const gates = join(sandbox.root, 'gates');
    mkdirSync(gates);
    const preload = join(sandbox.root, 'preload.cjs');
    writeFileSync(preload, PRELOAD);
    const start = (role: string, hold: string, runId: string, ...what: string[]) => {
      const exit = runTcoAsync(sandbox, ['ai', 'report', taskId, '--run', runId, ...what, '--json'],
        { NODE_OPTIONS: `--require ${preload.replaceAll('\\', '/')}`, GATES: gates, ROLE: role, HOLD: hold });
      let over: RunResult | undefined;
      void exit.then(result => {
        over = result;
      });
      const says = async (word: string): Promise<void> => {
        while (!existsSync(join(gates, `${role}.${word}`))) {
          if (over) throw new Error(`${role} ended before "${word}": ${over.stdout}${over.stderr}`);
          await new Promise(resolve => setTimeout(resolve, 5));
        }
      };
      return { exit, says };
    };

    const ahead = start('ahead', '1', aheadRun, '--outcome', 'succeeded', '--summary', 'A');
    let behind: ReturnType<typeof start> | undefined;
    try {
      await ahead.says('held');
      behind = start('behind', '0', RUN, ...content);
      await behind.says('waits');
      meanwhile();
    } finally {
      writeFileSync(join(gates, 'ahead.go'), '');
      await Promise.all([ahead.exit, behind?.exit]);
    }
    return { ahead: await ahead.exit, waited: await behind.exit };
  }

  it('taskId と --run を渡して1回だけ書き、打ち直し・違う報告・別のタスク・形の合わない ID に決まった答えを返す', () => {
    const first = report(taskId, RUN, ...DONE);
    expect(first).toEqual({
      status: 0,
      body: {
        success: true, action: 'ai-report', taskId, runId: RUN, outcome: 'succeeded', summary: '3 件を要約した',
        artifacts: ['out/a.md', 'https://example.com/b'], changed: true, reportPath: `${LOGS}/${RUN}.report.json`,
        reportedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
        warning: expect.stringContaining(`no AI run log has run_id ${RUN}`),
      },
    });
    const { reportedAt } = first.body;
    const written = readFileSync(reportFile(), 'utf8');
    expect(JSON.parse(written)).toEqual({
      schemaVersion: 1, runId: RUN, taskId, outcome: 'succeeded', summary: '3 件を要約した',
      artifacts: ['out/a.md', 'https://example.com/b'], reportedAt,
    });
    const { mtimeMs } = statSync(reportFile());
    const expectUntouched = (): void => {
      expect(readFileSync(reportFile(), 'utf8')).toBe(written);
      expect(statSync(reportFile()).mtimeMs).toBe(mtimeMs);
      expect(inLogs()).toEqual([`${RUN}.report.json`]);
    };

    const again = report(taskId, RUN, ...DONE);
    expect(again.status).toBe(0);
    expect(again.body).toEqual({ ...first.body, changed: false, warning: undefined });
    expectUntouched();
    const readonly = sandbox.runWithEnv({ TCO_READONLY: '1' }, 'ai', 'report', taskId, '--run', RUN, ...DONE, '--json');
    expect([readonly.status, parsed(readonly).changed]).toEqual([0, false]);
    expectUntouched();

    const different = report(taskId, RUN, '--outcome', 'failed', '--summary', '権限が無い');
    expect(different).toEqual({
      status: 1,
      body: {
        success: false, code: 'conflict', reason: 'report_conflict', error: expect.any(String),
        existing: {
          taskId, runId: RUN, outcome: 'succeeded', summary: '3 件を要約した', artifacts: ['out/a.md', 'https://example.com/b'], reportedAt,
        },
      },
    });
    expectUntouched();

    const other = sandbox.json<{ taskId: string }>('add', 'e2e other', '--ai', '--prompt', 'x').body.taskId;
    const mismatch = report(other, RUN, ...DONE);
    expect([mismatch.status, mismatch.body.code, mismatch.body.reason]).toEqual([1, 'conflict', 'run_task_mismatch']);
    expectUntouched();

    const malformed = report(taskId, 'ai-run-../x', ...DONE);
    expect([malformed.status, malformed.body.code]).toEqual([1, 'invalid_argument']);
    expectUntouched();
  });

  it('古い実行は stale_run と currentRunId で断って何も書かず、新しい実行の報告は warning なしで受けて show と ai logs に出す', () => {
    const newer = 'ai-run-1772067600000-0';
    writeLog('20260226-100000', RUN, '2026-02-26T01:00:00.000Z');
    writeLog('20260226-110000', newer, '2026-02-26T02:00:00.000Z');

    const stale = report(taskId, RUN, ...DONE);
    expect(stale.status).toBe(1);
    expect(stale.body).toEqual({ success: false, code: 'conflict', reason: 'stale_run', currentRunId: newer, error: expect.any(String) });
    expect(inLogs()).toEqual(['2026-02']);

    const env = { TCO_TASK_ID: taskId, TCO_RUN_ID: newer };
    const taken = parsed(sandbox.runWithEnv(env, 'ai', 'report', '--outcome', 'failed', '--summary', '権限が無い', '--json'));
    expect(taken).toMatchObject({ success: true, changed: true, taskId, runId: newer, outcome: 'failed' });
    expect(taken).not.toHaveProperty('warning');

    const fields = { runId: newer, outcome: 'failed', summary: '権限が無い', artifacts: [] };
    expect(sandbox.json<{ lastAiRun: Body }>('show', taskId).body.lastAiRun).toMatchObject({ status: 'succeeded', ...fields });
    expect(sandbox.json<{ runs: Body[] }>('ai', 'logs', '--month', '2026-02').body.runs)
      .toEqual([expect.objectContaining(fields), expect.objectContaining({ runId: RUN, outcome: null, summary: null, artifacts: [] })]);
  });

  it.each([
    ['引用符を忘れた要約', ['--summary', '3', '件を要約した']],
    ['--artifact の後の 2 つ目', ['--summary', 'A', '--artifact', 'out/a.md', 'out/b.md']],
    ['値が無くて次の名前を要約に取った --summary', ['--summary', '--artifact', 'out/a.md']],
  ])('余った引数は捨てずに断り、欠けた報告を残さない：%s', (_name, content) => {
    const refused = report(taskId, RUN, '--outcome', 'succeeded', ...content);

    expect([refused.status, refused.body.code]).toEqual([1, 'invalid_argument']);
    expect(inLogs()).toEqual([]);
  });

  it.each([
    ['--summary', '2 件は返事が要る'],
    ['--outcome', 'failed'],
    ['--run', 'ai-run-1772067600000-2'],
  ])('%s を 2 回渡すと、前の値を捨てずに断り、報告を残さない', (option, second) => {
    const refused = report(taskId, RUN, ...DONE, option, second);

    expect([refused.status, refused.body]).toEqual([1, expect.objectContaining({
      success: false, code: 'invalid_argument', error: expect.stringContaining(`${option} `),
    })]);
    expect(inLogs()).toEqual([]);
  });

  it('要る物が無い時と --dry-run は何も書かない', () => {
    const missing = sandbox.json('ai', 'report', taskId, '--run', RUN, '--summary', 'x');
    expect([missing.status, missing.body.code]).toEqual([1, 'invalid_argument']);

    const planned = report(taskId, RUN, ...DONE, '--dry-run');
    expect(planned).toMatchObject({ status: 0, body: { success: true, dryRun: true, changed: true, plannedWrites: [{ op: 'write' }] } });
    expect(inLogs()).toEqual([]);
  });

  it.each([
    ['同じ内容なら、待った側は changed: false で成功する', ['--outcome', 'succeeded', '--summary', 'A'], 0,
      { success: true, changed: false, summary: 'A' }],
    ['違う内容なら、待った側は report_conflict になる', ['--outcome', 'failed', '--summary', 'B'], 1,
      { success: false, code: 'conflict', reason: 'report_conflict', existing: { outcome: 'succeeded', summary: 'A' } }],
  ])('2つの tco が同時に報告しても残るのは1つ：%s', async (_name, content, status, body) => {
    const { ahead, waited } = await reportDuring(RUN, content, () => expect(existsSync(reportFile())).toBe(false));

    expect(parsed(ahead)).toMatchObject({ success: true, changed: true, summary: 'A' });
    expect(waited.status).toBe(status);
    expect(parsed(waited)).toMatchObject(body);
    expect(JSON.parse(readFileSync(reportFile(), 'utf8'))).toMatchObject({ outcome: 'succeeded', summary: 'A' });
    expect(inLogs()).toEqual([`${RUN}.report.json`]);
  });

  it('待つ間にノートが入れ替わり、ログのパスが別のタスクの物になったら、run_task_mismatch で断って何も書かない', async () => {
    const aheadRun = 'ai-run-ahead';
    const note = sandbox.path(...filePath.split('/'));

    const { ahead, waited } = await reportDuring(aheadRun, DONE, () => {
      const text = readFileSync(note, 'utf8');
      writeFileSync(note.replace(/\.md$/, ' moved.md'), text);
      writeFileSync(note, text.replace(taskId, 'tc-task-e2e-new'));
      writeLog('20260226-100000', RUN, '2026-02-26T01:00:00.000Z');
    });

    expect(parsed(ahead)).toMatchObject({ success: true, runId: aheadRun });
    expect(waited.status).toBe(1);
    expect(parsed(waited)).toEqual({ success: false, code: 'conflict', reason: 'run_task_mismatch', error: expect.any(String) });
    expect(inLogs()).toEqual(['2026-02', `${aheadRun}.report.json`]);
  });

  /**
   * The run ledger of the sandbox's vault, where TaskChute writes it once it ships the ledger (PR 403 of taskchute-for-obsidian at
   * 30e4959d): under HOME, named by the SHA-256 of the vault's real path in NFC, one line of JSON.
   */
  function writeLedger(runs: Array<Record<string, unknown>>): string {
    const mark = createHash('sha256').update(realpathSync.native(sandbox.vault).normalize('NFC'), 'utf8').digest('hex').slice(0, 24);
    const folder = join(sandbox.home, '.taskchute', 'runtime');
    mkdirSync(folder, { recursive: true });
    const path = join(folder, `${mark}.json`);
    // Written just now, as the plugin does every 30 s while a run is at work.
    writeFileSync(path, `${JSON.stringify({ schemaVersion: 1, updatedAt: new Date().toISOString(), runs })}\n`);
    return path;
  }
  const ledgerRun = (runId: string, status: string, ended: boolean) => ({
    runId, taskId, mode: 'headless', status, startedAt: '2026-02-26T01:00:00.000Z',
    endedAt: ended ? '2026-02-26T01:05:00.000Z' : null, log: ended ? 'saved' : null,
  });

  it('実行台帳を読み、止めた実行は stale_run で断り、今の実行は「ログが無い」の warning なしで受ける。台帳には何も書かない（LEV-565）', () => {
    const ledger = writeLedger([ledgerRun(RUN, 'stopped', true)]);
    const unchanged = () => ({ text: readFileSync(ledger, 'utf-8'), mtimeMs: statSync(ledger).mtimeMs });
    const before = unchanged();

    const refused = report(taskId, RUN, ...DONE);
    expect(refused.status).toBe(1);
    expect(refused.body).toMatchObject({ success: false, code: 'conflict', reason: 'stale_run', currentRunId: null });
    expect(refused.body.error).toContain(`the run ledger ${ledger} says stopped`);
    expect(inLogs()).toEqual([]);
    expect(unchanged()).toEqual(before);

    writeLedger([ledgerRun(RUN, 'running', false)]);
    const taken = report(taskId, RUN, ...DONE);
    expect(taken.status).toBe(0);
    expect(taken.body).toMatchObject({ success: true, changed: true });
    expect(taken.body).not.toHaveProperty('warning');
    expect(readdirSync(join(sandbox.home, '.taskchute', 'runtime'))).toEqual([basename(ledger)]);
  });
});
