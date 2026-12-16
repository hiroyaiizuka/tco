import { mkdir, rename } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { aiLogsCommand } from '../../src/commands/aiLogs';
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
const OTHER = 'tc-task-other';
const OLDER = 'ai-run-older';
const NEWEST = 'ai-run-newest';
const OLDER_LOG = `${MONTH}/20260226-090000-digest.md`;
const NEWEST_LOG = `${MONTH}/20260226-100000-digest.md`;
const REPORTED = { outcome: 'succeeded', summary: '3 件を要約した', artifacts: ['a.md'] };
const NONE = { outcome: null, summary: null, artifacts: [] };
const DONE = { outcome: 'succeeded', summary: '3 件を要約した' };

type Run = Record<string, unknown>;

const note = (taskId: string, time = '09:00'): string =>
  `---\ntaskId: ${taskId}\ntarget_date: "${DAY}"\nscheduled_time: "${time}"\nai_task: true\n---\n\n#task\n`;

const reportOf = (runId: string, taskId = TASK): string =>
  JSON.stringify({ schemaVersion: 1, runId, taskId, ...REPORTED, reportedAt: '2026-02-26T02:00:00.000Z' });

interface LogFields {
  /** The `task_id` line's value as YAML; no line without it. */
  id?: string;
  path?: string;
  run?: string;
  start?: string | null;
  cost?: number;
}

/** A run log as the plugin's AiTaskLogWriter.composeFrontmatter writes it. */
const logOf = ({ id, path = TASK_PATH, run, start = '00:00:00', cost }: LogFields): string => [
  '---', `task_path: ${JSON.stringify(path)}`, `task_name: ${JSON.stringify(basename(path, '.md'))}`, ...(id === undefined ? [] : [`task_id: ${id}`]),
  ...(run === undefined ? [] : [`run_id: ${JSON.stringify(run)}`]), 'host: claude', 'status: succeeded',
  ...(start === null ? [] : [`started_at: "${DAY}T${start}.000Z"`]), ...(cost === undefined ? [] : [`cost_usd: ${cost}`]), '---', '', '## Transcript', ''].join('\n');

describe('a run log with a task_id (LEV-564)', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

  async function move(from: string, to: string): Promise<void> {
    await mkdir(dirname(box.path(to)), { recursive: true });
    await rename(box.path(from), box.path(to));
  }

  const logs = async (options: Parameters<ExecutionSandbox['aiLogs']>[1] = {}) =>
    (await box.aiLogs(NOW, options)).body as { runs: Run[]; count: number; total: Run };
  const logPaths = async (task?: string): Promise<unknown[]> => (await logs({ task })).runs.map(run => run.logPath);
  const lastAiRun = async (taskId: string): Promise<Run | null> => (await box.show(taskId, NOW, DAY)).body.lastAiRun as Run | null;
  const lastRun = async (taskId: string): Promise<Run | null | undefined> =>
    ((await box.today(NOW)).body.scheduledAiTasks as Array<{ taskId: string; lastRun: Run | null }>).find(task => task.taskId === taskId)?.lastRun;
  const report = async (taskId: string, run: string): Promise<Run> => (await box.aiReport(taskId, NOW, { run, ...DONE }, {})).body;
  async function stderrOf(task?: string): Promise<string> {
    return (await box.text(services => aiLogsCommand(services, { json: true, task }, NOW))).stderr;
  }

  describe.each<[string, () => Promise<void>]>([
    ['was renamed', () => move(TASK_PATH, 'TaskChute/Task/renamed.md')],
    ['was moved to another folder', () => move(TASK_PATH, 'TaskChute/Task/deep/digest.md')],
    ['was renamed, and another task has its old path', async () => {
      await move(TASK_PATH, 'TaskChute/Task/renamed.md');
      await box.write(TASK_PATH, note(OTHER, '10:00'));
    }],
  ])('whose note %s', (_name, change) => {
    beforeEach(async () => {
      await box.write(TASK_PATH, note(TASK));
      await box.write(OLDER_LOG, logOf({ id: TASK, run: OLDER }));
      await box.write(NEWEST_LOG, logOf({ id: TASK, run: NEWEST, start: '01:00:00' }));
      await box.write(`${LOGS}/${NEWEST}.report.json`, reportOf(NEWEST));
      await change();
    });

    it('is still its task\'s, with its report, in ai logs, show and today', async () => {
      const { runs, total } = await logs({ task: TASK });

      expect(runs).toEqual([
        expect.objectContaining({ logPath: NEWEST_LOG, taskPath: TASK_PATH, taskName: 'digest', taskId: TASK, runId: NEWEST, ...REPORTED }),
        expect.objectContaining({ logPath: OLDER_LOG, taskId: TASK, runId: OLDER, ...NONE }),
      ]);
      expect(total.runs).toBe(2);
      expect((await logs()).runs).toEqual(runs);
      expect(await lastAiRun(TASK)).toMatchObject({ logPath: NEWEST_LOG, runId: NEWEST, ...REPORTED });
      expect(await lastRun(TASK)).toMatchObject({ logPath: NEWEST_LOG, runId: NEWEST, ...REPORTED });
    });

    it('still makes an older run stale, and is the newest for certain, in ai report', async () => {
      expect(await report(TASK, OLDER)).toMatchObject({ code: 'conflict', reason: 'stale_run', currentRunId: NEWEST });

      const again = await report(TASK, NEWEST);
      expect(again).toMatchObject({ success: false, reason: 'report_conflict' });
      await box.write(OLDER_LOG, logOf({ id: TASK, run: OLDER, start: '02:00:00' }));
      const taken = await report(TASK, OLDER);
      expect(taken).toMatchObject({ success: true, changed: true });
      expect(taken).not.toHaveProperty('warning');
    });
  });

  it('is not the run of another task whose note took the old path', async () => {
    await box.write('TaskChute/Task/renamed.md', note(TASK));
    await box.write(TASK_PATH, note(OTHER, '10:00'));
    await box.write(OLDER_LOG, logOf({ id: TASK, run: OLDER }));

    expect(await logs({ task: OTHER })).toMatchObject({ count: 0, total: { runs: 0 } });
    expect(await lastAiRun(OTHER)).toBeNull();
    expect(await lastRun(OTHER)).toBeNull();
    expect(await report(OTHER, OLDER)).toMatchObject({ code: 'conflict', reason: 'run_task_mismatch' });
  });

  it('is of the task of its task_id where its path, name and file name all say another, which is there', async () => {
    await box.write(TASK_PATH, note(TASK));
    await box.write('TaskChute/Task/other.md', note(OTHER, '10:00'));
    await box.write(OLDER_LOG, logOf({ id: OTHER, run: OLDER }));

    expect([await logPaths(TASK), await logPaths(OTHER)]).toEqual([[], [OLDER_LOG]]);
    expect((await logs()).runs.map(run => run.taskId)).toEqual([OTHER]);
    expect([await lastAiRun(TASK), (await lastAiRun(OTHER))?.logPath]).toEqual([null, OLDER_LOG]);
    expect([await lastRun(TASK), (await lastRun(OTHER))?.logPath]).toEqual([null, OLDER_LOG]);
    expect(await report(TASK, OLDER)).toMatchObject({ reason: 'run_task_mismatch' });
    expect(await report(OTHER, OLDER)).toMatchObject({ success: true });
  });

  it('is another task\'s for certain, and keeps its taskId, when no note has that any more', async () => {
    await box.write(TASK_PATH, note(TASK));
    await box.write(OLDER_LOG, logOf({ id: TASK, run: OLDER }));
    await box.write(`${MONTH}/20260226-110000-gone.md`, logOf({ id: 'tc-task-gone', path: 'TaskChute/Task/gone.md', run: 'ai-run-gone', start: '02:00:00' }));
    await box.write(`${LOGS}/ai-run-gone.report.json`, reportOf('ai-run-gone', 'tc-task-gone'));

    expect((await logs()).runs[0]).toMatchObject({ runId: 'ai-run-gone', taskId: 'tc-task-gone', ...REPORTED });
    expect(await report(TASK, 'ai-run-gone')).toMatchObject({ reason: 'run_task_mismatch' });
    // No doubt over it either: it started later, and is not a newer run of this task.
    const taken = await report(TASK, OLDER);
    expect(taken).toMatchObject({ success: true });
    expect(taken).not.toHaveProperty('warning');
  });

  it.each(['""', '"  "', '12', 'null', 'true', '[tc-task-other]', '{ a: tc-task-other }'])('reads a task_id of %s as none: the path and the names tell', async id => {
    await box.write(TASK_PATH, note(TASK));
    await box.write(OLDER_LOG, logOf({ id, run: OLDER }));
    await box.write(`${MONTH}/20260226-100000-renamed.md`, logOf({ id, run: NEWEST, start: '01:00:00' }));

    expect((await logs()).runs.map(run => run.taskId)).toEqual([null, TASK]);
    expect(await logPaths(TASK)).toEqual([OLDER_LOG]);
    expect((await lastAiRun(TASK))?.logPath).toBe(OLDER_LOG);
    expect((await lastRun(TASK))?.logPath).toBe(OLDER_LOG);
    expect(await report(TASK, OLDER)).toMatchObject({ reason: 'stale_run', currentRunId: NEWEST });
  });

  it('takes any other text as a task\'s id, also one that has not the form of a taskId', async () => {
    await box.write(TASK_PATH, note(TASK));
    await box.write(OLDER_LOG, logOf({ id: '"digest"', run: OLDER }));

    expect((await logs()).runs.map(run => run.taskId)).toEqual(['digest']);
    expect(await logPaths(TASK)).toEqual([]);
    expect(await lastAiRun(TASK)).toBeNull();
    expect(await report(TASK, OLDER)).toMatchObject({ reason: 'run_task_mismatch' });
  });

  it('is its task\'s with an empty task_path too, which alone makes it a shell session\'s', async () => {
    await box.write(TASK_PATH, note(TASK));
    await box.write(OLDER_LOG, logOf({ path: '', run: OLDER }));
    await box.write(NEWEST_LOG, logOf({ id: TASK, path: '', run: NEWEST, start: '01:00:00' }));

    expect((await logs()).runs.map(run => [run.runId, run.taskId])).toEqual([[NEWEST, TASK], [OLDER, null]]);
    expect(await logPaths(TASK)).toEqual([NEWEST_LOG]);
  });

  it('is counted with the logs of the task that have none, newest first, before --limit', async () => {
    await box.write(TASK_PATH, note(TASK));
    // Run before the plugin wrote task_id, and after; under an old name, and under this one.
    await box.write(`${MONTH}/20260226-090000-old-name.md`, logOf({ id: TASK, path: 'TaskChute/Task/old-name.md', run: 'ai-run-1', cost: 1 }));
    await box.write(`${MONTH}/20260226-100000-digest.md`, logOf({ run: 'ai-run-2', start: '01:00:00', cost: 2 }));
    await box.write(`${MONTH}/20260226-110000-digest.md`, logOf({ id: TASK, run: 'ai-run-3', start: '02:00:00', cost: 4 }));
    await box.write(`${MONTH}/20260226-120000-digest.md`, logOf({ run: 'ai-run-4', start: '03:00:00', cost: 8 }));

    const all = await logs({ task: TASK });
    expect(all.runs.map(run => run.runId)).toEqual(['ai-run-4', 'ai-run-3', 'ai-run-2', 'ai-run-1']);
    const two = await logs({ task: TASK, limit: '2' });
    expect(two.runs.map(run => run.runId)).toEqual(['ai-run-4', 'ai-run-3']);
    expect([all.total, two.total]).toEqual(Array(2).fill(expect.objectContaining({ runs: 4, costUsd: 15 })));
    expect((await lastAiRun(TASK))?.runId).toBe('ai-run-4');
    expect(await report(TASK, 'ai-run-3')).toMatchObject({ reason: 'stale_run', currentRunId: 'ai-run-4' });
  });

  it('is looked for past the months that have only other tasks\' runs', async () => {
    await box.write(TASK_PATH, note(TASK));
    await box.write(OLDER_LOG, logOf({ id: OTHER }));
    await box.write(`${LOGS}/2026-01/20260126-090000-old-name.md`, logOf({ id: TASK, path: 'TaskChute/Task/old-name.md', run: OLDER }));

    expect((await lastAiRun(TASK))?.runId).toBe(OLDER);
    expect((await lastRun(TASK))?.runId).toBe(OLDER);
  });

  it('is warned of under --task without a start when it is the task\'s; a log no one can tell the task of, only when named after the note', async () => {
    await box.write(TASK_PATH, note(TASK));
    const undated = `${MONTH}/20260226-090000-old-name.md`;
    await box.write(undated, logOf({ id: TASK, start: null }));
    await box.write(`${MONTH}/20260226-091000-digest.md`, logOf({ id: OTHER, start: null }));
    await box.write(`${MONTH}/20260226-092000-old-name.md`, logOf({ start: null }));
    await box.write(`${MONTH}/20260226-093000-old-name.md`, '---\ntask_id: [tc-task-digest\n---\n');
    expect(await stderrOf(TASK)).toBe(`Warning: skipped 1 AI run log whose frontmatter cannot be read or has no started_at date: ${undated}`);

    const broken = `${MONTH}/20260226-094000-digest.md`;
    await box.write(broken, '---\ntask_id: [tc-task-digest\n---\n');
    expect(await stderrOf(TASK)).toBe(`Warning: skipped 2 AI run logs whose frontmatter cannot be read or has no started_at date: ${undated}, ${broken}`);
    expect(await stderrOf()).toContain('Warning: skipped 5 AI run logs ');
  });

  it('keeps its report, beside a log without one that loses its, when the task notes cannot be listed once the logs were read', async () => {
    await box.write(TASK_PATH, note(TASK));
    await box.write(OLDER_LOG, logOf({ run: OLDER }));
    await box.write(NEWEST_LOG, logOf({ id: TASK, run: NEWEST, start: '01:00:00' }));
    for (const run of [OLDER, NEWEST]) await box.write(`${LOGS}/${run}.report.json`, reportOf(run));
    const real = AiRunLogService.prototype.taskIdsOf;
    jest.spyOn(AiRunLogService.prototype, 'taskIdsOf').mockImplementationOnce(function (this: AiRunLogService, entries) {
      jest.spyOn(VaultService.prototype, 'listMarkdownFiles').mockRejectedValueOnce(Object.assign(new Error('EACCES'), { code: 'EACCES' }));
      return real.call(this, entries);
    });

    expect((await logs({ task: TASK })).runs).toEqual([
      expect.objectContaining({ runId: NEWEST, taskId: TASK, ...REPORTED }), expect.objectContaining({ runId: OLDER, taskId: TASK, ...NONE }),
    ]);
  });

  it('is the run of both notes that have its taskId', async () => {
    await box.write(TASK_PATH, note(TASK));
    await box.write('TaskChute/Task/copy.md', note(TASK));
    await box.write(OLDER_LOG, logOf({ id: TASK, run: OLDER }));
    const entryOf = async (filePath: string) =>
      (await (await box.services()).aiRunLogService.latestEntry({ taskId: TASK, filePath, name: basename(filePath, '.md') }))?.runId;

    expect([await entryOf(TASK_PATH), await entryOf('TaskChute/Task/copy.md')]).toEqual([OLDER, OLDER]);
    expect(await logPaths(TASK)).toEqual([OLDER_LOG]);
  });

  it.each([
    ['blanks around its taskId', `taskId: " ${TASK} "`, true],
    ['only the key the plugin had before taskId', `taskchuteId: ${TASK}`, true],
    ['another taskId beside that key', `taskId: ${OTHER}\ntaskchuteId: ${TASK}`, false],
    ['no taskId', 'title: digest', false],
  ])('is looked for in tco today, with its report, by the taskId as the plugin logs it, for a note with %s', async (_name, keys, found) => {
    await box.write(TASK_PATH, note(TASK).replace(`taskId: ${TASK}`, keys));
    await box.write(OLDER_LOG, logOf({ id: TASK, run: OLDER }));
    await box.write(`${LOGS}/${OLDER}.report.json`, reportOf(OLDER));

    const [task] = (await box.today(NOW)).body.scheduledAiTasks as Array<{ lastRun: Run | null }>;
    expect(task.lastRun).toEqual(found ? expect.objectContaining({ runId: OLDER, ...REPORTED }) : null);
  });

  it('is opened once in a tco today, however many AI tasks look for theirs', async () => {
    for (const name of ['a', 'b', 'c']) await box.write(`TaskChute/Task/${name}.md`, note(`tc-task-${name}`));
    const months = ['2026-01', '2026-02'];
    for (const month of months) await box.write(`${LOGS}/${month}/20260126-090000-digest.md`, logOf({ id: TASK }));
    const read = jest.spyOn(VaultService.prototype, 'readFrontmatterText');

    expect([await lastRun('tc-task-a'), await lastRun('tc-task-missing')]).toEqual([null, undefined]);

    // Two runs of tco today.
    expect(read.mock.calls.map(([path]) => path)).toEqual([...months].reverse().concat([...months].reverse()).map(month => `${LOGS}/${month}/20260126-090000-digest.md`));
  });

  it.each([
    ['once', 1, ['ai-run-a', null, 'ai-run-c']],
    ['every time', Infinity, ['ai-run-a', null, null]],
  ])('is looked for again in tco today by the tasks after one whose month could not be listed, which fails %s', async (_name, times, found) => {
    const months = { a: '2026-02', b: '2026-01', c: '2025-12' };
    for (const [i, [name, month]] of Object.entries(months).entries()) {
      const path = `TaskChute/Task/${name}.md`;
      await box.write(path, note(`tc-task-${name}`, `0${i + 1}:00`));
      await box.write(`${LOGS}/${month}/${month.replace('-', '')}26-090000-${name}.md`, logOf({ id: `tc-task-${name}`, path, run: `ai-run-${name}` }));
    }
    const real = VaultService.prototype.listMarkdownFiles;
    let failures = 0;
    jest.spyOn(VaultService.prototype, 'listMarkdownFiles').mockImplementation(async function (this: VaultService, ...args) {
      if (args[0] === `${LOGS}/2026-01` && failures < times) {
        failures += 1;
        throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
      }
      return real.apply(this, args);
    });

    const { stdout, stderr } = await box.text(services => todayCommand(services, { json: true }, NOW));

    const tasks = (JSON.parse(stdout) as { scheduledAiTasks: Array<{ taskId: string; lastRun: Run | null }> }).scheduledAiTasks;
    expect(tasks.map(({ taskId, lastRun: run }) => [taskId, run?.runId ?? null])).toEqual(Object.keys(months).map((name, i) => [`tc-task-${name}`, found[i]]));
    expect(stderr).toBe(`Warning: cannot read the AI run logs in ${LOGS}, so lastRun is null: EIO: i/o error`);
  });
});
