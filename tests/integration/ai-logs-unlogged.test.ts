import { aiLogsCommand, type AiLogsOptions } from '../../src/commands/aiLogs';
import { composeLedger, ledgerRun, placeLedger } from '../runLedger';
import { ExecutionSandbox, at } from './execution-sandbox';

const NOW = at('2026-02-26', '10:00:00');
const LOGS = 'TaskChute/AI/Logs';
const TASK = 'tc-task-digest';
const TASK_PATH = 'TaskChute/Task/digest.md';
const OTHER = 'tc-task-other';
const RUN = 'ai-run-1772067600000-1-0000000a';
const time = (day: string, clock: string): string => at(day, clock).toISOString();

const note = (taskId: string): string => `---\ntaskId: ${taskId}\ntarget_date: "2026-02-26"\nai_task: true\n---\n\n#task\n`;

describe('tco ai logs, of the runs that reported but have no log (LEV-565)', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
    await box.write(TASK_PATH, note(TASK));
    await box.write('TaskChute/Task/other.md', note(OTHER));
  });
  afterEach(() => box.tearDown());

  const reported = (runId: string, reportedAt: string, taskId = TASK): Promise<void> =>
    box.write(`${LOGS}/${runId}.report.json`, JSON.stringify({ schemaVersion: 1, runId, taskId, outcome: 'succeeded', summary: 'done', reportedAt }));
  const logged = (month: string, runId: string, startedAt: string): Promise<void> =>
    box.write(`${LOGS}/${month}/${runId}.md`, ['---', `task_id: ${TASK}`, `task_path: "${TASK_PATH}"`, 'task_name: "digest"', 'host: claude',
      'status: succeeded', `run_id: "${runId}"`, `started_at: "${startedAt}"`, '---', ''].join('\n'));
  const stderr = async (options: Partial<AiLogsOptions> = {}): Promise<string> =>
    (await box.text(services => aiLogsCommand(services, { json: true, ...options }, NOW))).stderr;
  const one = (runId: string): string => `Note: no AI run log has the run_id of the report ${LOGS}/${runId}.report.json yet, so no run listed shows it.`;

  it('says so in one line on stderr, also with --json, and lists the runs as before', async () => {
    await reported(RUN, time('2026-02-26', '09:00:00'));

    expect(await stderr()).toBe(one(RUN));
    expect((await box.aiLogs(NOW, {})).body).toMatchObject({ success: true, runs: [], count: 0 });
    expect((await box.text(services => aiLogsCommand(services, { json: false }, NOW))).stderr).toBe(one(RUN));
  });

  it('says nothing of a report whose run is logged, in its month or any before', async () => {
    await reported(RUN, time('2026-02-26', '09:00:00'));
    await logged('2026-02', RUN, time('2026-02-26', '08:00:00'));
    await reported('ai-run-from-january', time('2026-02-01', '09:00:00'));
    await logged('2026-01', 'ai-run-from-january', time('2026-01-31', '23:00:00'));
    await reported('ai-run-from-december', time('2026-02-02', '09:00:00'));
    await logged('2025-12', 'ai-run-from-december', time('2025-12-31', '23:00:00'));

    expect(await stderr()).toBe('');
  });

  it('says nothing of a run the ledger lists as at work or saving its log, and names one whose log failed', async () => {
    await reported(RUN, time('2026-02-26', '09:00:00'));
    await reported('ai-run-saving', time('2026-02-26', '09:10:00'));
    await reported('ai-run-failed', time('2026-02-26', '09:20:00'));
    const start = time('2026-02-26', '08:00:00');
    const end = time('2026-02-26', '09:30:00');
    placeLedger(box.vault, composeLedger(time('2026-02-26', '09:59:00'), [
      ledgerRun(RUN, TASK, start),
      ledgerRun('ai-run-saving', TASK, start, { status: 'succeeded', at: end, log: 'saving' }),
      ledgerRun('ai-run-failed', TASK, start, { status: 'succeeded', at: end, log: 'failed' }),
    ]));

    expect(await stderr()).toBe(one('ai-run-failed'));
  });

  it('says nothing of a report made after it read the ledger, as its run may have begun after', async () => {
    // By the clock, as the AI writes it: a minute after the command reads the ledger.
    const later = new Date(Date.now() + 60_000);
    await reported('ai-run-to-come', later.toISOString());

    expect(await stderr({ month: `${later.getFullYear()}-${String(later.getMonth() + 1).padStart(2, '0')}` })).toBe('');
  });

  it('names a run at work in a ledger the plugin stopped writing, as it may be at work no more', async () => {
    await reported(RUN, time('2026-02-26', '09:00:00'));
    placeLedger(box.vault, composeLedger(time('2026-02-26', '09:56:59'), [ledgerRun(RUN, TASK, time('2026-02-26', '08:00:00'))]));

    expect(await stderr()).toBe(one(RUN));
  });

  it('says nothing of a conversation whose CLI ended, still running until its shell ends and its log is written (LEV-607)', async () => {
    await reported(RUN, time('2026-02-26', '09:00:00'));
    await reported('ai-run-new', time('2026-02-26', '09:40:00'));
    const start = time('2026-02-26', '08:00:00');
    placeLedger(box.vault, composeLedger(time('2026-02-26', '09:59:00'), [
      { ...ledgerRun(RUN, TASK, start), cliEndedAt: time('2026-02-26', '09:30:00') },
      ledgerRun('ai-run-new', TASK, time('2026-02-26', '09:35:00')),
    ]));

    expect(await stderr()).toBe('');
  });

  it('keeps to the month, the day and the task asked for', async () => {
    await reported(RUN, time('2026-02-26', '09:00:00'));
    await reported('ai-run-yesterday', time('2026-02-25', '09:00:00'));
    await reported('ai-run-of-january', time('2026-01-31', '09:00:00'));
    await reported('ai-run-of-other', time('2026-02-26', '09:30:00'), OTHER);

    expect(await stderr({ date: 'today', task: TASK })).toBe(one(RUN));
    expect(await stderr({ month: '2026-01' })).toBe(one('ai-run-of-january'));
    expect(await stderr({ task: OTHER })).toBe(one('ai-run-of-other'));
  });

  it('says nothing of a report made before the days the plugin keeps a log, read as the plugin reads them', async () => {
    await reported('ai-run-of-january', time('2026-01-20', '09:00:00'));
    expect(await stderr({ month: '2026-01' })).toBe('');

    const settings = (retention: unknown): Promise<void> => box.write('.obsidian/plugins/taskchute-plus/data.json',
      JSON.stringify({ useOrderBasedSort: true, slotKeys: {}, locationMode: 'vaultRoot', aiTaskLogRetentionDays: retention }));
    await settings(40);
    expect(await stderr({ month: '2026-01' })).toBe(one('ai-run-of-january'));
    // 37 days and an hour before NOW: whole days, as the plugin rounds them.
    await settings(37.6);
    expect(await stderr({ month: '2026-01' })).toBe(one('ai-run-of-january'));
    await settings(37.4);
    expect(await stderr({ month: '2026-01' })).toBe('');
    // At least a day, and the default for what is no number.
    await settings(0);
    expect(await stderr({ month: '2026-01' })).toBe('');
    await settings('40');
    expect(await stderr({ month: '2026-01' })).toBe('');
  });

  it('finds the log of a run whose last turn began in a month after its report', async () => {
    await reported(RUN, time('2026-02-26', '09:00:00'));
    await logged('2026-03', RUN, time('2026-03-01', '09:00:00'));

    expect(await stderr({ month: '2026-02' })).toBe('');
  });

  it('says nothing when a log of a month it reads cannot be read, as it may be the run\'s', async () => {
    await reported(RUN, time('2026-02-26', '09:00:00'));
    await box.write(`${LOGS}/2026-02/broken.md`, ['---', `run_id: "${RUN}"`, 'started_at: [', '---', ''].join('\n'));

    expect(await stderr()).not.toContain('Note:');
  });

  it('counts them all, and names three, newest first', async () => {
    for (const [i, clock] of ['09:01:00', '09:04:00', '09:02:00', '09:03:00'].entries()) await reported(`ai-run-${i}`, time('2026-02-26', clock));

    expect(await stderr()).toBe('Note: no AI run log has the run_id of 4 reports yet, so no run listed shows them: ' +
      `${LOGS}/ai-run-1.report.json, ${LOGS}/ai-run-3.report.json, ${LOGS}/ai-run-2.report.json and 1 more.`);
  });

  it('leaves out a file that is no report of its name, and one in a sub folder', async () => {
    const report = (runId: string): string =>
      JSON.stringify({ schemaVersion: 1, runId, taskId: TASK, outcome: 'succeeded', summary: 'done', reportedAt: time('2026-02-26', '09:00:00') });
    await box.write(`${LOGS}/ai-run-x.report.json`, report('ai-run-y'));
    await box.write(`${LOGS}/notes.json`, '{}');
    await box.write(`${LOGS}/2026-02/ai-run-z.report.json`, report('ai-run-z'));

    expect(await stderr()).toBe('');
  });
});
