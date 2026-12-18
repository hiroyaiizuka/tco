import fsp, { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { aiLogsCommand } from '../../src/commands/aiLogs';
import { doctorCommand } from '../../src/commands/doctor';
import { AiRunLogService } from '../../src/services/AiRunLogService';
import { VaultService } from '../../src/services/VaultService';
import { ExecutionSandbox, at } from './execution-sandbox';

const DAY = '2026-02-26';
const NOW = at(DAY, '12:00:00');
const LOGS = 'TaskChute/AI/Logs';
const MONTH = `${LOGS}/2026-02`;
const TASK = 'tc-task-digest';
const TASK_PATH = 'TaskChute/Task/digest.md';
const OTHER = 'tc-task-other';
const RUN = 'ai-run-1772067600000-1';
const REPORT = `${LOGS}/${RUN}.report.json`;
const NONE = { outcome: null, summary: null, artifacts: [] };

const note = (taskId: string): string => `---\ntaskId: ${taskId}\ntarget_date: "${DAY}"\nai_task: true\n---\n\n#task\n`;

const reportOf = (fields: Record<string, unknown> = {}): string => JSON.stringify({
  schemaVersion: 1, runId: RUN, taskId: TASK, outcome: 'failed', summary: '権限が無い\n2 行目', artifacts: ['a.md', 'https://example.com'],
  reportedAt: '2026-02-26T01:00:00.000Z', ...fields,
});

describe('the report of a run in tco show and tco ai logs', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
    await box.write(TASK_PATH, note(TASK));
    await box.write('TaskChute/Task/other.md', note(OTHER));
    await log('090000', { run: RUN });
  });
  afterEach(() => box.tearDown());

  async function log(file: string, { run, path = TASK_PATH, pathless = false, start = '00:00:00' }: { run?: string; path?: string; pathless?: boolean; start?: string }): Promise<void> {
    await box.write(`${MONTH}/20260226-${file}-${basename(path)}`, ['---', ...(pathless ? [] : [`task_path: ${JSON.stringify(path)}`]), `task_name: ${JSON.stringify(basename(path, '.md'))}`,
      'host: claude', 'status: succeeded', ...(run === undefined ? [] : [`run_id: ${JSON.stringify(run)}`]),
      `started_at: "${DAY}T${start}.000Z"`, 'exit_code: 0', '---', '', '## Transcript', ''].join('\n'));
  }

  type Fields = Record<'runId' | 'outcome' | 'summary' | 'artifacts', unknown>;
  const pick = ({ runId, outcome, summary, artifacts }: Fields): Fields => ({ runId, outcome, summary, artifacts });

  /** The four fields as both commands give them, and what each said on stderr. */
  async function read(): Promise<{ show: Fields; logs: Fields[]; warnings: string[] }> {
    const error = jest.mocked(console.error);
    error.mockClear();
    const show = (await box.show(TASK, NOW, DAY)).body.lastAiRun as Fields;
    const logs = (await box.aiLogs(NOW)).body.runs as Fields[];
    return { show: pick(show), logs: logs.map(pick), warnings: error.mock.calls.map(([line]) => String(line)) };
  }

  it('is in both, beside what the log says of the process', async () => {
    await box.write(REPORT, reportOf());

    const fields = { runId: RUN, outcome: 'failed', summary: '権限が無い\n2 行目', artifacts: ['a.md', 'https://example.com'] };
    expect(await read()).toEqual({ show: fields, logs: [fields], warnings: [] });
    expect((await box.show(TASK, NOW, DAY)).body.lastAiRun).toMatchObject({ status: 'succeeded', exitCode: 0 });
  });

  // A run resumed with the same run id has its log rewritten with how the resumed part ended; its report stands.
  it.each([
    ['failed', 1, 'succeeded', '直せた'],
    ['succeeded', 0, 'failed', '権限が無い'],
    ['stopped', 143, 'succeeded', '直せた'],
  ])('says both when the log says %s (exit %i) and the report %s', async (status, exitCode, outcome, summary) => {
    const path = box.path(`${MONTH}/20260226-090000-digest.md`);
    const log = await readFile(path, 'utf-8');
    await writeFile(path, log.replace('status: succeeded', `status: ${status}`).replace('exit_code: 0', `exit_code: ${exitCode}`));
    await box.write(REPORT, reportOf({ outcome, summary }));

    const both = { status, exitCode, outcome, summary };
    expect((await box.show(TASK, NOW, DAY)).body.lastAiRun).toMatchObject(both);
    expect((await box.aiLogs(NOW)).body).toMatchObject({ runs: [both], total: { runs: 1, succeeded: status === 'succeeded' ? 1 : 0 } });

    const shown = await box.showText(TASK, NOW, DAY);
    expect(shown).toContain(`\n  last run   ${status}, `);
    expect(shown).toContain(`\n  reported   ${outcome}: ${summary}\n`);
    const { stdout } = await box.text(services => aiLogsCommand(services, { json: false }, NOW));
    expect(stdout).toMatch(new RegExp(`\\n\\S+ \\d\\d:\\d\\d +${status} .*\\n  reported ${outcome}: ${summary}\\n`));
  });

  it('is [] artifacts when the report has none', async () => {
    await box.write(REPORT, reportOf({ artifacts: undefined }));

    expect((await read()).show).toEqual({ runId: RUN, outcome: 'failed', summary: '権限が無い\n2 行目', artifacts: [] });
  });

  it('is null without a report, with the run id of the log; nothing is made up from status or exit_code', async () => {
    expect(await read()).toEqual({ show: { runId: RUN, ...NONE }, logs: [{ runId: RUN, ...NONE }], warnings: [] });

    await log('090000', {});
    await box.write(REPORT, reportOf());
    expect(await read()).toEqual({ show: { runId: null, ...NONE }, logs: [{ runId: null, ...NONE }], warnings: [`Note: no AI run log has the run_id of the report ${REPORT} yet, so no run listed shows it.`] });
  });

  it.each([
    ['another task', reportOf({ taskId: OTHER })],
    ['another run', reportOf({ runId: 'ai-run-copy' })],
    ['nothing tco can read', '{"schemaVersion":\n1'],
    ['a later schemaVersion', reportOf({ schemaVersion: 2 })],
    ['a time that is no day', reportOf({ reportedAt: '2026-02-30T01:00:00.000Z' })],
    ['an empty summary', reportOf({ summary: '' })],
    ['more artifacts than tco takes', reportOf({ artifacts: Array.from({ length: 51 }, () => 'a') })],
  ])('is left out with one warning line when the file is of %s', async (_name, content) => {
    await box.write(REPORT, content);

    const { show, logs, warnings } = await read();

    expect({ show, logs }).toEqual({ show: { runId: RUN, ...NONE }, logs: [{ runId: RUN, ...NONE }] });
    expect(warnings).toHaveLength(2);
    for (const warning of warnings) {
      expect(warning).toContain('Warning: left out of their runs 1 AI run report(s): ');
      expect(warning).toContain(REPORT);
      expect(warning).not.toContain('\n');
    }
  });

  it('is left out with one warning for all, when the task of the log cannot be told', async () => {
    await unlink(box.path(`${MONTH}/20260226-090000-digest.md`));
    await log('090000', { run: RUN, path: 'TaskChute/Task/gone.md' });
    await log('100000', { run: 'ai-run-2', path: 'TaskChute/Task/gone.md', start: '01:00:00' });
    await box.write(REPORT, reportOf());
    await box.write(`${LOGS}/ai-run-2.report.json`, reportOf({ runId: 'ai-run-2' }));

    const error = jest.mocked(console.error);
    error.mockClear();
    const rows = (await box.aiLogs(NOW)).body.runs as Fields[];

    expect(rows.map(pick)).toEqual([{ runId: 'ai-run-2', ...NONE }, { runId: RUN, ...NONE }]);
    expect(error.mock.calls).toEqual([[expect.stringMatching(/^Warning: left out of their runs 2 AI run report\(s\): .*a task tco cannot tell/)]]);
  });

  it('is tied to a log with only a name by the one note of that name, and by none of two, also for a task given', async () => {
    await log('090000', { run: RUN, pathless: true });
    await box.write(REPORT, reportOf());
    const all = async () => ({ ...await read(), one: ((await box.aiLogs(NOW, { task: TASK })).body.runs as Fields[]) });
    const joined = { runId: RUN, outcome: 'failed', summary: '権限が無い\n2 行目', artifacts: ['a.md', 'https://example.com'] };
    const alone = await all();
    expect([alone.show, ...alone.logs, ...alone.one.map(pick)]).toEqual([joined, joined, joined]);

    await box.write('TaskChute/Task/sub/digest.md', note('tc-task-twin'));
    const twins = await all();
    expect([twins.show, ...twins.logs, ...twins.one.map(pick)]).toEqual(Array(3).fill({ runId: RUN, ...NONE }));
    expect(twins.one).toEqual([{ ...alone.one[0], ...NONE }]);
    expect(twins.warnings).toEqual(Array(2).fill(expect.stringContaining('a task tco cannot tell')));
  });

  it.each([
    ['tco show', async () => (await box.show(TASK, NOW, DAY)).body.lastAiRun],
    ['tco ai logs --task', async () => ((await box.aiLogs(NOW, { task: TASK })).body.runs as Fields[])[0]],
  ])('alone is left out of %s, not the run, when the task notes cannot be listed once the log was read', async (_name, shown) => {
    await box.write(REPORT, reportOf());
    const real = AiRunLogService.prototype.taskIdsOf;
    jest.spyOn(AiRunLogService.prototype, 'taskIdsOf').mockImplementationOnce(function (this: AiRunLogService, entries) {
      jest.spyOn(VaultService.prototype, 'listMarkdownFiles').mockRejectedValueOnce(Object.assign(new Error('EACCES'), { code: 'EACCES' }));
      return real.call(this, entries);
    });
    const error = jest.mocked(console.error);
    error.mockClear();

    expect(await shown()).toMatchObject({ status: 'succeeded', runId: RUN, ...NONE });
    expect(error.mock.calls).toEqual([[expect.stringContaining('a task tco cannot tell')]]);
  });

  it.each([
    ['tco show', async () => {
      const { exitCode, body } = await box.show(TASK, NOW, DAY);
      return { exitCode, taskId: body.taskId, run: body.lastAiRun };
    }],
    ['tco ai logs --task', async () => {
      const { exitCode, body } = await box.aiLogs(NOW, { task: TASK });
      const [run, ...more] = body.runs as Array<Fields & { taskId: string }>;
      expect([body.count, more]).toEqual([1, []]);
      return { exitCode, taskId: run.taskId, run };
    }],
  ])('of another task is left out of %s, not the run, when its note takes the path of the task while tco reads', async (_name, shown) => {
    const readdir = fsp.readdir as (...args: unknown[]) => Promise<unknown>;
    let swapped = false;
    // The logs of the month are listed once the task was found, and before tco looks whose they are.
    (jest.spyOn(fsp, 'readdir') as unknown as jest.SpyInstance<Promise<unknown>, unknown[]>).mockImplementation(async (...args) => {
      if (!swapped && basename(String(args[0])) === basename(MONTH)) {
        swapped = true;
        await rename(box.path(TASK_PATH), box.path('TaskChute/Task/moved.md'));
        await box.write(TASK_PATH, note('tc-task-new'));
        await box.write(REPORT, reportOf({ taskId: 'tc-task-new' }));
      }
      return readdir(...args);
    });
    const error = jest.mocked(console.error);
    error.mockClear();

    const { exitCode, taskId, run } = await shown();

    expect(swapped).toBe(true);
    expect({ exitCode, taskId }).toEqual({ exitCode: undefined, taskId: TASK });
    expect(run).toMatchObject({ status: 'succeeded', runId: RUN, ...NONE });
    expect(error.mock.calls).toEqual([[expect.stringMatching(/^Warning: left out of their runs 1 AI run report\(s\): [^\n]*$/)]]);
  });

  it('is warned of once when two logs have the same run_id', async () => {
    await log('100000', { run: RUN, start: '01:00:00' });
    await box.write(REPORT, '{');
    const error = jest.mocked(console.error);
    error.mockClear();

    expect((await box.aiLogs(NOW)).body.count).toBe(2);

    expect(error.mock.calls).toEqual([[expect.stringMatching(/^Warning: left out of their runs 1 AI run report\(s\): [^;]*$/)]]);
  });

  it('never opens a file elsewhere for a run_id of another form', async () => {
    await log('090000', { run: `../Logs/${RUN}` });
    await box.write(REPORT, reportOf());

    expect(await read()).toEqual({ show: { runId: `../Logs/${RUN}`, ...NONE }, logs: [{ runId: `../Logs/${RUN}`, ...NONE }], warnings: [`Note: no AI run log has the run_id of the report ${REPORT} yet, so no run listed shows it.`] });
  });

  it('is in the human output of both', async () => {
    await box.write(REPORT, reportOf());

    expect(await box.showText(TASK, NOW, DAY)).toContain('\n  reported   failed: 権限が無い\n             2 行目\n');
    const { stdout } = await box.text(services => aiLogsCommand(services, { json: false }, NOW));
    expect(stdout).toContain('\n  reported failed: 権限が無い 2 行目\n');

    await box.write(REPORT, reportOf({ runId: 'ai-run-copy' }));
    expect(await box.showText(TASK, NOW, DAY)).not.toContain('reported ');
    expect((await box.text(services => aiLogsCommand(services, { json: false }, NOW))).stdout).not.toContain('reported ');
  });

  it('never sends a control sequence in the summary to the terminal', async () => {
    await box.write(REPORT, reportOf({ summary: '赤い\u001b[31m字\u0007\n2\t行目' }));

    expect(await box.showText(TASK, NOW, DAY)).toContain('\n  reported   failed: 赤い[31m字\n             2 行目\n');
    const { stdout } = await box.text(services => aiLogsCommand(services, { json: false }, NOW));
    expect(stdout).toContain('\n  reported failed: 赤い[31m字 2 行目\n');
    expect((await read()).show.summary).toBe('赤い\u001b[31m字\u0007\n2\t行目');

    await box.write(REPORT, reportOf({ taskId: 'tc-task-\u001b[31mred' }));
    for (const warning of (await read()).warnings) expect(warning).toContain('is of tc-task-[31mred (');
  });

  it('warns of a task id from a note without its control characters', async () => {
    await box.write(TASK_PATH, note('"tc-task-\\e[31mred"'));
    await box.write(REPORT, reportOf());
    const error = jest.mocked(console.error);
    error.mockClear();

    await box.aiLogs(NOW);

    expect(error.mock.calls).toEqual([[expect.stringContaining('log is of tc-task-[31mred (')]]);
  });

  it('is cut in the table of tco ai logs without splitting an emoji', async () => {
    await box.write(REPORT, reportOf({ summary: `${'a'.repeat(96)}😀${'b'.repeat(20)}` }));

    const { stdout } = await box.text(services => aiLogsCommand(services, { json: false }, NOW));
    expect(stdout).toContain(`\n  reported failed: ${'a'.repeat(96)}...\n`);
  });

  it('is never taken for a run log, and neither is its lock', async () => {
    const before = (await box.aiLogs(NOW)).body;
    await box.write(`${LOGS}/ai-run-unlogged.report.json`, reportOf({ runId: 'ai-run-unlogged' }));
    await box.write(`${MONTH}/ai-run-unlogged.report.json`, reportOf({ runId: 'ai-run-unlogged' }));
    await box.write(`${LOGS}/.tco-ai-report.lock`, `1 ${'ab'.repeat(12)}`);

    expect((await box.aiLogs(NOW)).body).toEqual(before);
    const { stdout } = await box.text(() => doctorCommand({ json: false, vault: box.vault }, NOW));
    expect(stdout).toContain(`${LOGS}: 1 month folder(s), 1 run note(s)`);
  });
});
