import { basename } from 'node:path';
import { todayCommand } from '../../src/commands/today';
import { AiRunLogService } from '../../src/services/AiRunLogService';
import { VaultService } from '../../src/services/VaultService';
import { ExecutionSandbox, at } from './execution-sandbox';

const DAY = '2026-02-26';
const NOW = at(DAY, '12:00:00');
const LOGS = 'TaskChute/AI/Logs';
const MONTH = `${LOGS}/2026-02`;
const TASK = 'tc-task-digest';
const TASK_PATH = 'TaskChute/Task/digest.md';
const RUN = 'ai-run-1772067600000-1';
const REPORT = `${LOGS}/${RUN}.report.json`;
const LOG = `${MONTH}/20260226-090000-digest.md`;

type Run = Record<string, unknown>;
const NONE = { outcome: null, summary: null, artifacts: [] };
const REPORTED = { outcome: 'succeeded', summary: '3 件を要約した\n2 行目', artifacts: ['a.md', 'https://example.com'] };

const note = (taskId: string, time = '09:00'): string =>
  `---\ntaskId: ${taskId}\ntarget_date: "${DAY}"\nscheduled_time: "${time}"\nai_task: true\n---\n\n#task\n`;

const reportOf = (fields: Run = {}): string => JSON.stringify({
  schemaVersion: 1, runId: RUN, taskId: TASK, ...REPORTED, reportedAt: '2026-02-26T01:00:00.000Z', ...fields,
});

/** The log of a terminal run whose tab was closed once the work was done. */
const logOf = ({ run, path }: { run?: string; path?: string }, name = 'digest'): string => [
  '---', ...(path === undefined ? [] : [`task_path: ${JSON.stringify(path)}`]), `task_name: ${JSON.stringify(name)}`, 'host: claude',
  'status: stopped', 'mode: terminal', ...(run === undefined ? [] : [`run_id: ${JSON.stringify(run)}`]),
  `started_at: "${DAY}T00:00:00.000Z"`, `ended_at: "${DAY}T00:05:00.000Z"`, 'exit_code: 143', '---', '', '## Transcript', ''].join('\n');

describe('the report of a run in tco today (LEV-553)', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
    await box.write(TASK_PATH, note(TASK));
    await box.write(LOG, logOf({ run: RUN, path: TASK_PATH }));
  });
  afterEach(() => box.tearDown());

  const warned = (): string[] => jest.mocked(console.error).mock.calls.map(([line]) => String(line));

  async function today(): Promise<{ exitCode: number | undefined; runs: Record<string, Run | null>; warnings: string[] }> {
    jest.mocked(console.error).mockClear();
    const { exitCode, body } = await box.today(NOW);
    const tasks = body.scheduledAiTasks as Array<{ taskId: string; lastRun: Run | null }>;
    return { exitCode, runs: Object.fromEntries(tasks.map(({ taskId, lastRun }) => [taskId, lastRun])), warnings: warned() };
  }

  async function show(): Promise<{ run: Run; warnings: string[] }> {
    jest.mocked(console.error).mockClear();
    const run = (await box.show(TASK, NOW, DAY)).body.lastAiRun as Run;
    return { run, warnings: warned() };
  }

  it.each<[string, { report?: string; log?: string; twin?: boolean }, Run, string | null]>([
    ['reported, though its log says stopped', { report: reportOf() }, { runId: RUN, ...REPORTED }, null],
    ['without a report', {}, { runId: RUN, ...NONE }, null],
    ['whose report cannot be read', { report: '{"schemaVersion":\n1' }, { runId: RUN, ...NONE }, REPORT],
    ['with the report of another task', { report: reportOf({ taskId: 'tc-task-other' }) }, { runId: RUN, ...NONE }, 'is of tc-task-other ('],
    ['whose log has no run_id', { report: reportOf(), log: logOf({ path: TASK_PATH }) }, { runId: null, ...NONE }, null],
    ['of a name two notes have', { report: reportOf(), log: logOf({ run: RUN }), twin: true }, { runId: RUN, ...NONE }, 'a task tco cannot tell'],
  ])('is that of tco show for a run %s', async (_name, { report, log, twin }, fields, warning) => {
    if (report !== undefined) await box.write(REPORT, report);
    if (log !== undefined) await box.write(LOG, log);
    if (twin) await box.write('TaskChute/Task/sub/digest.md', note('tc-task-twin').replace(/scheduled_time.*\n/, ''));

    const { exitCode, runs, warnings } = await today();

    expect(exitCode).toBeUndefined();
    // The fields the run had before come first, in the order they had.
    expect(Object.entries(runs[TASK] ?? {})).toEqual(Object.entries({
      logPath: LOG, status: 'stopped', mode: 'terminal', startedAt: '2026-02-26T00:00:00.000Z', endedAt: '2026-02-26T00:05:00.000Z',
      exitCode: 143, costUsd: null, numTurns: null, error: null, ...fields,
    }));
    expect(warnings).toEqual(warning === null ? [] : [expect.stringContaining(warning)]);
    expect(warnings.filter(line => !line.startsWith('Warning: left out of their runs 1 AI run report(s): '))).toEqual([]);
    expect(await show()).toEqual({ run: runs[TASK], warnings });
  });

  it('alone is left out, not the run, when the task notes cannot be listed once the log was read', async () => {
    await box.write(REPORT, reportOf());
    const real = AiRunLogService.prototype.taskIdsOf;
    jest.spyOn(AiRunLogService.prototype, 'taskIdsOf').mockImplementationOnce(function (this: AiRunLogService, entries) {
      jest.spyOn(VaultService.prototype, 'listMarkdownFiles').mockRejectedValueOnce(Object.assign(new Error('EACCES'), { code: 'EACCES' }));
      return real.call(this, entries);
    });

    const { exitCode, runs, warnings } = await today();

    expect(exitCode).toBeUndefined();
    expect(runs[TASK]).toMatchObject({ status: 'stopped', runId: RUN, ...NONE });
    expect(warnings).toEqual([expect.stringContaining('a task tco cannot tell')]);
  });

  describe('for several tasks', () => {
    async function add(name: string, time: string, report?: string): Promise<void> {
      const path = `TaskChute/Task/${name}.md`;
      await box.write(path, note(`tc-task-${name}`, time));
      await box.write(`${MONTH}/20260226-090000-${basename(path)}`, logOf({ run: `ai-run-${name}`, path }, name));
      if (report !== undefined) await box.write(`${LOGS}/ai-run-${name}.report.json`, report);
    }

    it('is each one\'s own, beside a task never run and one whose logs cannot be read', async () => {
      await box.write(REPORT, reportOf());
      // Read before the others, so that a task's place is not that of its run among the runs found.
      const list = VaultService.prototype.listMarkdownFiles;
      jest.spyOn(VaultService.prototype, 'listMarkdownFiles').mockImplementation(async function (this: VaultService, ...args) {
        return (await list.apply(this, args)).sort();
      });
      await box.write('TaskChute/Task/a-never.md', note('tc-task-never', '08:00'));
      await add('late', '07:00', reportOf({ runId: 'ai-run-late', taskId: 'tc-task-late', outcome: 'failed', summary: '権限が無い', artifacts: undefined }));
      await add('torn', '10:00');
      const real = AiRunLogService.prototype.latestEntry;
      jest.spyOn(AiRunLogService.prototype, 'latestEntry').mockImplementation(function (this: AiRunLogService, task) {
        return task.name === 'torn' ? Promise.reject(new Error('EIO')) : real.call(this, task);
      });

      const { exitCode, runs, warnings } = await today();

      expect(exitCode).toBeUndefined();
      expect(Object.keys(runs)).toEqual(['tc-task-late', 'tc-task-never', TASK, 'tc-task-torn']);
      expect(runs['tc-task-late']).toMatchObject({ runId: 'ai-run-late', outcome: 'failed', summary: '権限が無い', artifacts: [] });
      expect(runs['tc-task-never']).toBeNull();
      expect(runs[TASK]).toMatchObject({ runId: RUN, ...REPORTED });
      expect(runs['tc-task-torn']).toBeNull();
      expect(warnings).toEqual([`Warning: cannot read the AI run logs in ${LOGS}, so lastRun is null: EIO`]);
    });

    it('is warned of in one line, and the task notes are not listed again for each', async () => {
      const list = jest.spyOn(VaultService.prototype, 'listMarkdownFiles');
      const listings = (): number => list.mock.calls.filter(([folder]) => folder === 'TaskChute/Task').length;
      await today();
      const forOne = listings();
      list.mockClear();
      await box.write(REPORT, '{');
      await add('late', '07:00', '{');
      await add('third', '08:00', '{');

      const { runs, warnings } = await today();

      expect(Object.values(runs).map(run => run?.outcome)).toEqual([null, null, null]);
      expect(warnings).toEqual([expect.stringMatching(/^Warning: left out of their runs 3 AI run report\(s\): [^\n]*$/)]);
      expect(forOne).toBeGreaterThan(0);
      expect(listings()).toBe(forOne);
    });
  });

  it('is under its task in the human output, as tco show has it, and only when there is one', async () => {
    const text = async (): Promise<string[]> => (await box.text(services => todayCommand(services, { json: false }, NOW))).stdout.split('\n');
    const without = await text();
    const row = without.findIndex(line => line.includes('last: stopped at '));
    expect(row).toBeGreaterThan(0);
    expect(without.join('\n')).not.toContain('reported');

    await box.write(REPORT, reportOf({ summary: '赤い\u001b[31m字\n2 行目' }));

    expect(await text()).toEqual([
      ...without.slice(0, row + 1),
      '         reported   succeeded: 赤い[31m字',
      '                    2 行目',
      ...without.slice(row + 1),
    ]);
  });
});
