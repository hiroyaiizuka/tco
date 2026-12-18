import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { VaultService } from '../../src/services/VaultService';
import { runLedgerFile } from '../../src/utils/security';
import { composeLedger, ledgerRun, placeLedger } from '../runLedger';
import { ExecutionSandbox, at, type CommandRun } from './execution-sandbox';

const NOW = at('2026-02-26', '10:00:00');
const LOGS = 'TaskChute/AI/Logs';
const MONTH = `${LOGS}/2026-02`;
const TASK = 'tc-task-digest';
const TASK_PATH = 'TaskChute/Task/digest.md';
const OTHER = 'tc-task-other';
const RUN = 'ai-run-1772067600000-1-0000000a';
const NEWER = 'ai-run-1772071200000-2-0000000b';
const REPORT = `${LOGS}/${RUN}.report.json`;
const DONE = { outcome: 'succeeded', summary: '3 件を要約した' };
const UNTOLD = `tco took this report without being able to tell whether ${RUN} is the newest run of digest: `;
// The plugin writes it every 30 s while a run is at work: a minute before NOW.
const UPDATED = new Date(NOW.getTime() - 60_000).toISOString();
const time = (clock: string): string => `2026-02-26T${clock}.000Z`;

const note = (taskId: string): string => `---\ntaskId: ${taskId}\ntarget_date: "2026-02-26"\nai_task: true\n---\n\n#task\n`;

describe('tco ai report with the run ledger (LEV-565)', () => {
  const box = new ExecutionSandbox();
  let ledgerPath = '';

  beforeEach(async () => {
    await box.setUp();
    await box.write(TASK_PATH, note(TASK));
    await box.write('TaskChute/Task/other.md', note(OTHER));
    ledgerPath = runLedgerFile(box.vault);
  });
  afterEach(() => box.tearDown());

  const report = (options: Record<string, unknown> = {}): Promise<CommandRun> => box.aiReport(TASK, NOW, { run: RUN, ...DONE, ...options });
  const ledger = (...runs: Parameters<typeof composeLedger>[1]): void => {
    placeLedger(box.vault, composeLedger(UPDATED, runs));
  };

  async function log(file: string, run: string, status: string, start: string): Promise<void> {
    await box.write(`${MONTH}/${file}.md`, ['---', `task_id: ${TASK}`, `task_path: ${JSON.stringify(TASK_PATH)}`, 'task_name: "digest"', 'host: claude',
      `status: ${status}`, `run_id: ${JSON.stringify(run)}`, ...(start === '' ? [] : [`started_at: "${time(start)}"`]), '---', ''].join('\n'));
  }

  async function nothingWritten(run: () => Promise<CommandRun>): Promise<Record<string, unknown>> {
    const before = await box.files();
    const result = await run();
    expect(result.exitCode).toBe(1);
    expect(await box.files()).toEqual(before);
    return result.body;
  }

  const stale = (body: Record<string, unknown>) => ({ code: body.code, reason: body.reason, currentRunId: body.currentRunId });

  describe('a run the ledger lists as the newest of its task', () => {
    it('is taken without the warning that no log has its run_id yet', async () => {
      ledger(ledgerRun(RUN, TASK, time('01:00:00')));

      const { body } = await report();

      expect(body).toMatchObject({ success: true, changed: true, runId: RUN });
      expect(body).not.toHaveProperty('warning');
    });

    it('is taken once it ended and its log is being saved, still without that warning', async () => {
      ledger(ledgerRun(RUN, TASK, time('01:00:00'), { status: 'succeeded', at: time('01:05:00'), log: 'saving' }));

      expect((await report()).body).not.toHaveProperty('warning');
    });

    it('is taken when a run it lists after it started before it, as a window adds the runs it kept last', async () => {
      ledger(ledgerRun(RUN, TASK, time('01:05:00')), ledgerRun('ai-run-kept', TASK, time('01:00:00'), { status: 'succeeded', at: time('01:02:00'), log: 'saved' }));
      await log('kept', 'ai-run-kept', 'succeeded', '01:00:00');

      const { body } = await report();

      expect(body).toMatchObject({ success: true, changed: true, runId: RUN });
      expect(body).not.toHaveProperty('warning');
    });

    it('keeps the warning that no log has its run_id when it lists no start of it', async () => {
      ledger(ledgerRun(RUN, TASK, null));
      await log('newer', NEWER, 'succeeded', '02:00:00');

      expect((await report()).body.warning).toBe(`${UNTOLD}no AI run log has run_id ${RUN}.`);
    });

    it('names a run only in it that started at the same time, by its runId', async () => {
      ledger(ledgerRun(RUN, TASK, time('01:00:00')), ledgerRun('ai-run-tied', TASK, time('01:00:00')));

      expect((await report()).body.warning).toBe(`${UNTOLD}ai-run-tied in the run ledger ${ledgerPath} started at the same time.`);
    });

    it('keeps the doubt of a log of the run without a start beside one with it', async () => {
      await log('own', RUN, 'succeeded', '01:00:00');
      await log('copy', RUN, 'succeeded', '');
      ledger(ledgerRun(RUN, TASK, time('01:00:00'), { status: 'succeeded', at: time('01:05:00'), log: 'saved' }));

      expect((await report()).body.warning).toBe(`${UNTOLD}its log ${MONTH}/copy.md has no valid started_at time.`);
    });

    it('tells whose run it is when its log cannot, without a warning', async () => {
      await box.write(`${MONTH}/moved.md`, ['---', 'task_path: "TaskChute/Task/gone.md"', 'task_name: "gone"', 'host: claude', 'status: succeeded',
        `run_id: "${RUN}"`, `started_at: "${time('01:00:00')}"`, '---', ''].join('\n'));
      ledger(ledgerRun(RUN, TASK, time('01:00:00'), { status: 'succeeded', at: time('01:05:00'), log: 'saved' }));

      const { body } = await report();

      expect(body).toMatchObject({ success: true, changed: true, runId: RUN });
      expect(body).not.toHaveProperty('warning');
    });

    it('keeps the warning that no log has its run_id when the plugin stopped writing the ledger', async () => {
      placeLedger(box.vault, composeLedger(new Date(NOW.getTime() - 181_000).toISOString(), [ledgerRun(RUN, TASK, time('01:00:00'))]));

      expect((await report()).body.warning).toBe(`${UNTOLD}no AI run log has run_id ${RUN}.`);
    });

    it('keeps the warning that no log has its run_id once it says the run ended and its log was saved', async () => {
      ledger(ledgerRun(RUN, TASK, time('01:00:00'), { status: 'succeeded', at: time('01:05:00'), log: 'saved' }));

      expect((await report()).body.warning).toBe(`${UNTOLD}no AI run log has run_id ${RUN}.`);
    });

    it('takes a ledger written just after the report began, but not one from much later, as of a clock set back', async () => {
      placeLedger(box.vault, composeLedger(new Date(NOW.getTime() + 60_000).toISOString(), [ledgerRun(RUN, TASK, time('01:00:00'))]));
      expect((await report()).body).not.toHaveProperty('warning');

      placeLedger(box.vault, composeLedger(new Date(NOW.getTime() + 181_000).toISOString(), [ledgerRun(NEWER, TASK, time('02:00:00'))]));
      expect((await report({ run: NEWER })).body.warning).toBe(`${UNTOLD.replace(RUN, NEWER)}no AI run log has run_id ${NEWER}.`);
    });

    it('keeps the doubt of a log without a start of another run of the task, which it lists', async () => {
      ledger(ledgerRun('ai-run-before', TASK, time('00:30:00'), { status: 'succeeded', at: time('00:40:00'), log: 'saved' }), ledgerRun(RUN, TASK, time('01:00:00')));
      await log('before', 'ai-run-before', 'succeeded', '00:30:00');
      await log('before-copy', 'ai-run-before', 'succeeded', '');

      expect((await report()).body.warning).toBe(`${UNTOLD}no valid started_at time is in ${MONTH}/before-copy.md.`);
    });

    it('keeps the logs\' other doubts in the warning', async () => {
      ledger(ledgerRun(RUN, TASK, time('01:00:00')));
      await log('undated', 'ai-run-undated', 'succeeded', '');

      expect((await report()).body.warning).toBe(`${UNTOLD}no valid started_at time is in ${MONTH}/undated.md.`);
    });
  });

  describe('a run the ledger says is over', () => {
    it.each(['stopped', 'interrupted'])('is refused when the ledger says %s, though no log has it', async status => {
      ledger(ledgerRun(RUN, TASK, time('01:00:00'), { status, at: time('01:05:00'), log: status === 'stopped' ? 'saved' : 'none' }));

      const body = await nothingWritten(() => report());

      expect(stale(body)).toEqual({ code: 'conflict', reason: 'stale_run', currentRunId: null });
      expect(body.error).toBe(`${RUN} is not the current run of digest: the run ledger ${ledgerPath} says ${status}. Nothing was written.`);
    });

    it('is refused though its log says it ended otherwise: a follow-up takes a run_id of its own', async () => {
      ledger(ledgerRun(RUN, TASK, time('01:00:00'), { status: 'stopped', at: time('01:05:00'), log: 'saved' }));
      await log('own', RUN, 'succeeded', '01:00:00');

      const body = await nothingWritten(() => report());

      expect(stale(body)).toEqual({ code: 'conflict', reason: 'stale_run', currentRunId: null });
      expect(body.error).toBe(`${RUN} is not the current run of digest: the run ledger ${ledgerPath} says stopped. Nothing was written.`);
    });

    it('is refused when a newer run of the task started after it, and names the last that did', async () => {
      ledger(
        ledgerRun(RUN, TASK, time('01:00:00')),
        ledgerRun('ai-run-of-other', OTHER, time('01:10:00')),
        ledgerRun('ai-run-between', TASK, time('01:20:00'), { status: 'succeeded', at: time('01:30:00'), log: 'saved' }),
        ledgerRun(NEWER, TASK, time('02:00:00')),
        ledgerRun('ai-run-queued', TASK, null),
        ledgerRun('ai-run-of-no-task', null, time('02:10:00')),
      );

      const body = await nothingWritten(() => report());

      expect(stale(body)).toEqual({ code: 'conflict', reason: 'stale_run', currentRunId: NEWER });
      expect(body.error).toBe(`${RUN} is not the current run of digest: a newer run of the task, ${NEWER}, is in the run ledger ${ledgerPath}. Nothing was written.`);
    });

    it('is refused when a run it lists before it started after it, as a window adds the runs it kept last', async () => {
      ledger(ledgerRun(NEWER, TASK, time('02:00:00'), { status: 'succeeded', at: time('02:05:00'), log: 'saved' }), ledgerRun(RUN, TASK, time('01:00:00')));
      await log('newer', NEWER, 'succeeded', '02:00:00');

      const body = await nothingWritten(() => report());

      expect(stale(body)).toEqual({ code: 'conflict', reason: 'stale_run', currentRunId: NEWER });
    });

    it('is refused by the start of a run only in it that it lists before it, with no log of either', async () => {
      ledger(ledgerRun(NEWER, TASK, time('02:00:00'), { status: 'succeeded', at: time('02:05:00'), log: 'saved' }), ledgerRun(RUN, TASK, time('01:00:00')));

      const body = await nothingWritten(() => report());

      expect(stale(body)).toEqual({ code: 'conflict', reason: 'stale_run', currentRunId: NEWER });
    });

    it('is not refused for a run after it that has not started, nor one of another task or of none', async () => {
      ledger(
        ledgerRun(RUN, TASK, time('01:00:00')),
        ledgerRun('ai-run-of-other', OTHER, time('01:10:00')),
        ledgerRun('ai-run-queued', TASK, null),
        ledgerRun('ai-run-of-no-task', null, time('02:10:00')),
      );

      const { body } = await report();
      expect(body).toMatchObject({ success: true, changed: true });
      expect(body).not.toHaveProperty('warning');
    });

    it('names as the current run one another computer logged after the ledger\'s newest, by the time each started', async () => {
      await log('own', RUN, 'stopped', '01:00:00');
      await log('elsewhere', 'ai-run-elsewhere', 'succeeded', '03:00:00');
      ledger(ledgerRun(RUN, TASK, time('01:00:00'), { status: 'stopped', at: time('01:05:00'), log: 'saved' }), ledgerRun(NEWER, TASK, time('02:00:00')));

      expect(stale(await nothingWritten(() => report()))).toEqual({ code: 'conflict', reason: 'stale_run', currentRunId: 'ai-run-elsewhere' });

      await log('elsewhere', 'ai-run-elsewhere', 'succeeded', '01:30:00');
      expect(stale(await nothingWritten(() => report()))).toEqual({ code: 'conflict', reason: 'stale_run', currentRunId: NEWER });
    });

    it('names no current run when a log of the task cannot be read', async () => {
      await box.write(`${MONTH}/broken.md`, '---\nstatus: [\n---\n');
      ledger(ledgerRun(RUN, TASK, time('01:00:00')), ledgerRun(NEWER, TASK, time('02:00:00')));

      expect(stale(await nothingWritten(() => report()))).toEqual({ code: 'conflict', reason: 'stale_run', currentRunId: null });
    });

    it('refuses a run it does not list, still going, when it lists a run of the task that started after its log\'s start', async () => {
      await log('own', RUN, 'succeeded', '01:00:00');
      ledger(ledgerRun(NEWER, TASK, time('02:00:00')));

      const body = await nothingWritten(() => report());

      expect(stale(body)).toEqual({ code: 'conflict', reason: 'stale_run', currentRunId: NEWER });
      expect(body.error).toBe(`${RUN} is not the current run of digest: a newer run of the task, ${NEWER}, is in the run ledger ${ledgerPath}. Nothing was written.`);
    });

    it('refuses a run it does not list when it lists as of the task a newer run whose log tco cannot tell the task of', async () => {
      await log('own', RUN, 'succeeded', '01:00:00');
      await box.write(`${MONTH}/moved.md`, ['---', 'task_path: "TaskChute/Task/gone.md"', 'task_name: "gone"', 'host: claude', 'status: succeeded',
        `run_id: "${NEWER}"`, `started_at: "${time('02:00:00')}"`, '---', ''].join('\n'));
      ledger(ledgerRun(NEWER, TASK, time('02:00:00'), { status: 'succeeded', at: time('02:05:00'), log: 'saved' }));

      const body = await nothingWritten(() => report());

      expect(stale(body)).toEqual({ code: 'conflict', reason: 'stale_run', currentRunId: NEWER });
    });

    it('does not count a run it lists as of the task whose log is another task\'s, as the log says whose run it is', async () => {
      await log('own', RUN, 'succeeded', '01:00:00');
      await box.write(`${MONTH}/theirs.md`, ['---', `task_id: ${OTHER}`, 'task_path: "TaskChute/Task/other.md"', 'task_name: "other"', 'host: claude',
        'status: succeeded', `run_id: "${NEWER}"`, `started_at: "${time('02:00:00')}"`, '---', ''].join('\n'));
      ledger(ledgerRun(NEWER, TASK, time('02:00:00'), { status: 'succeeded', at: time('02:05:00'), log: 'saved' }));

      const { body } = await report();

      expect(body).toMatchObject({ success: true, changed: true, runId: RUN });
      expect(body).not.toHaveProperty('warning');
    });

    it('refuses a run whose log has no start by the start it lists, when a run of the task started after it', async () => {
      await log('own', RUN, 'succeeded', '');
      ledger(ledgerRun(RUN, TASK, time('01:00:00'), { status: 'succeeded', at: time('01:05:00'), log: 'saved' }), ledgerRun(NEWER, TASK, time('02:00:00')));

      const body = await nothingWritten(() => report());

      expect(stale(body)).toEqual({ code: 'conflict', reason: 'stale_run', currentRunId: NEWER });
    });

    it('leaves to the logs a run it lists as of the task when one of its logs is another task\'s, beside a copy of none', async () => {
      await log('own', RUN, 'succeeded', '01:00:00');
      const theirs = (file: string, owner: string[]): Promise<void> => box.write(`${MONTH}/${file}.md`, ['---', ...owner, 'host: claude', 'status: succeeded',
        `run_id: "${NEWER}"`, `started_at: "${time('02:00:00')}"`, '---', ''].join('\n'));
      await theirs('theirs', [`task_id: ${OTHER}`, 'task_path: "TaskChute/Task/other.md"', 'task_name: "other"']);
      await theirs('theirs-copy', ['task_path: "TaskChute/Task/gone.md"', 'task_name: "gone"']);
      ledger(ledgerRun(NEWER, TASK, time('02:00:00'), { status: 'succeeded', at: time('02:05:00'), log: 'saved' }));

      const { body } = await report();

      expect(body).toMatchObject({ success: true, changed: true, runId: RUN });
      expect(body.warning).toBe(`${UNTOLD}${MONTH}/theirs-copy.md did not start before it, and tco cannot tell whose run that is.`);
    });

    it('refuses a run it lists as at work when another computer logged a run of the task that started after it', async () => {
      await log('elsewhere', 'ai-run-elsewhere', 'succeeded', '02:00:00');
      ledger(ledgerRun(RUN, TASK, time('01:00:00')));

      const body = await nothingWritten(() => report());

      expect(stale(body)).toEqual({ code: 'conflict', reason: 'stale_run', currentRunId: 'ai-run-elsewhere' });
      expect(body.error).toBe(`${RUN} is not the current run of digest: a newer run of the task is logged in ${MONTH}/elsewhere.md. Nothing was written.`);
    });

    it('names the ledger\'s newest when the logs name it too', async () => {
      await log('own', RUN, 'stopped', '01:00:00');
      await log('newer', NEWER, 'succeeded', '02:00:00');
      ledger(
        ledgerRun(RUN, TASK, time('01:00:00'), { status: 'stopped', at: time('01:05:00'), log: 'saved' }),
        ledgerRun(NEWER, TASK, time('02:00:00'), { status: 'succeeded', at: time('02:05:00'), log: 'saved' }),
      );

      expect(stale(await nothingWritten(() => report()))).toEqual({ code: 'conflict', reason: 'stale_run', currentRunId: NEWER });
    });
  });

  describe('a run whose CLI ended, still running in the ledger until its tab is closed (LEV-607)', () => {
    const cliEnded = { ...ledgerRun(RUN, TASK, time('01:00:00')), cliEndedAt: time('01:30:00') };

    it('is refused once a new run of the task is at work, which is named as the current run', async () => {
      ledger(cliEnded, ledgerRun(NEWER, TASK, time('02:00:00')));

      const body = await nothingWritten(() => report());

      expect(stale(body)).toEqual({ code: 'conflict', reason: 'stale_run', currentRunId: NEWER });
      expect(body.error).toBe(`${RUN} is not the current run of digest: a newer run of the task, ${NEWER}, is in the run ledger ${ledgerPath}. Nothing was written.`);
    });

    it('leaves the new run at work to be taken as the newest, without a warning', async () => {
      ledger(cliEnded, ledgerRun(NEWER, TASK, time('02:00:00')));

      const { body } = await report({ run: NEWER });

      expect(body).toMatchObject({ success: true, changed: true, runId: NEWER });
      expect(body).not.toHaveProperty('warning');
    });

    it('is taken while no new run of the task began, without a warning', async () => {
      ledger(cliEnded);

      const { body } = await report();

      expect(body).toMatchObject({ success: true, changed: true, runId: RUN });
      expect(body).not.toHaveProperty('warning');
    });
  });

  describe('the order of the answers, as before the ledger', () => {
    const stopped = () => ledger(ledgerRun(RUN, TASK, time('01:00:00'), { status: 'stopped', at: time('01:05:00'), log: 'saved' }));
    const reported = (outcome: string) => box.write(REPORT, JSON.stringify({ schemaVersion: 1, runId: RUN, taskId: TASK, outcome, summary: DONE.summary, reportedAt: time('01:02:00') }));

    it('answers a report already there before the ledger says the run is over', async () => {
      await reported('succeeded');
      stopped();
      expect((await report()).body).toMatchObject({ success: true, changed: false, reportedAt: time('01:02:00') });

      await reported('failed');
      expect((await nothingWritten(() => report())).reason).toBe('report_conflict');
    });

    it('lets the log of the run tell whose run it is, as for every other run, when the ledger says another task', async () => {
      ledger(ledgerRun(RUN, OTHER, time('01:00:00')));
      await log('own', RUN, 'succeeded', '01:00:00');

      const { body } = await report();

      expect(body).toMatchObject({ success: true, changed: true, runId: RUN });
      expect(body).not.toHaveProperty('warning');
    });

    it('refuses a run the ledger lists as another task\'s when its log cannot tell whose run it is', async () => {
      await box.write(`${MONTH}/moved.md`, ['---', 'task_path: "TaskChute/Task/gone.md"', 'task_name: "gone"', 'host: claude', 'status: succeeded',
        `run_id: "${RUN}"`, `started_at: "${time('01:00:00')}"`, '---', ''].join('\n'));
      ledger(ledgerRun(RUN, OTHER, time('01:00:00'), { status: 'succeeded', at: time('01:05:00'), log: 'saved' }));

      expect(await nothingWritten(() => report())).toMatchObject({ code: 'conflict', reason: 'run_task_mismatch' });
    });

    it('refuses a run the ledger lists as another task\'s first, also when its report is there', async () => {
      ledger(ledgerRun(RUN, OTHER, time('01:00:00')));
      await reported('succeeded');

      expect(await nothingWritten(() => report())).toEqual({
        success: false, code: 'conflict', reason: 'run_task_mismatch',
        error: `${RUN} is not a run of digest (${TASK}): the run ledger ${ledgerPath} lists it as a run of ${OTHER}. Nothing was written.`,
      });
    });
  });

  describe('a ledger tco cannot use', () => {
    const asWithout = { success: true, changed: true, warning: `${UNTOLD}no AI run log has run_id ${RUN}.` };
    const at1 = time('01:00:00');

    it.each([
      ['there is none', () => undefined],
      ['it is not JSON', () => placeLedger(box.vault, '{"schemaVersion":1,')],
      ['it is of a later version', () => placeLedger(box.vault, `${JSON.stringify({ schemaVersion: 2, updatedAt: UPDATED, runs: [ledgerRun(RUN, TASK, at1, { status: 'stopped', at: at1, log: 'saved' })] })}\n`)],
      ['it has no version', () => placeLedger(box.vault, `${JSON.stringify({ updatedAt: UPDATED, runs: [ledgerRun(RUN, TASK, at1, { status: 'stopped', at: at1, log: 'saved' })] })}\n`)],
      ['a folder is in its place', () => mkdirSync(ledgerPath, { recursive: true })],
      ['the run is not of the form', () => ledger({ ...ledgerRun(RUN, TASK, at1, { status: 'stopped', at: at1, log: 'saved' }), endedAt: 'yesterday' })],
      ['the run has no task', () => ledger(ledgerRun(RUN, null, at1, { status: 'stopped', at: at1, log: 'saved' }))],
      ['the run is not in it', () => ledger(ledgerRun('ai-run-another', TASK, at1, { status: 'stopped', at: at1, log: 'saved' }))],
    ])('answers as without one when %s', async (_name, place) => {
      place();

      expect((await report()).body).toMatchObject(asWithout);
    });

    it('answers as without one by the logs, which still refuse a run they know is over', async () => {
      await log('own', RUN, 'stopped', '01:00:00');
      placeLedger(box.vault, 'not a ledger');

      expect(stale(await nothingWritten(() => report()))).toEqual({ code: 'conflict', reason: 'stale_run', currentRunId: null });
    });
  });

  it('looks at the ledger again once it has the lock: a run stopped meanwhile is refused', async () => {
    ledger(ledgerRun(RUN, TASK, time('01:00:00')));
    const real = VaultService.prototype.withLockIn;
    jest.spyOn(VaultService.prototype, 'withLockIn').mockImplementationOnce(async function (this: VaultService, ...args) {
      ledger(ledgerRun(RUN, TASK, time('01:00:00'), { status: 'stopped', at: time('01:05:00'), log: 'saving' }));
      return real.apply(this, args);
    });

    expect(stale((await report()).body)).toEqual({ code: 'conflict', reason: 'stale_run', currentRunId: null });
    expect(box.exists(REPORT)).toBe(false);
  });

  it('reads the ledger and writes nothing in its folder: not the ledger, its lock or its draft', async () => {
    ledger(ledgerRun(RUN, TASK, time('01:00:00')));
    writeFileSync(`${ledgerPath.slice(0, -'.json'.length)}.lock`, '{"token":"plugin"}');
    writeFileSync(`${ledgerPath}.tmp`, 'draft');
    const ledgerName = ledgerPath.slice(dirname(ledgerPath).length + 1);
    const before = await box.files();
    const outside = [...before].filter(([path]) => !path.startsWith('vault/'));

    expect((await report()).body).toMatchObject({ success: true, changed: true });

    const after = [...(await box.files())].filter(([path]) => !path.startsWith('vault/'));
    expect(after).toEqual(outside);
    expect(outside.map(([path]) => path).sort()).toEqual([
      `home/.taskchute/runtime/${ledgerName}`, `home/.taskchute/runtime/${ledgerName}.tmp`, `home/.taskchute/runtime/${ledgerName.slice(0, -'.json'.length)}.lock`,
    ].sort());
    expect(dirname(ledgerPath)).toBe(join(box.home, '.taskchute', 'runtime'));
  });
});
