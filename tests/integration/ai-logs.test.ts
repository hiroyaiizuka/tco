import { aiLogsCommand } from '../../src/commands/aiLogs';
import { ExecutionSandbox, at } from './execution-sandbox';
import { FrontmatterService } from '../../src/services/FrontmatterService';
import { aiLogsInventory } from '../../src/services/AiRunLogService';

const NOW = at('2026-02-26', '10:00:00');
const LOGS = 'TaskChute/AI/Logs';
const AI = 'tc-task-ai-logs';
const AI_PATH = 'TaskChute/Task/ai-digest.md';
const OTHER = 'tc-task-ai-logs-other';
const OTHER_PATH = 'TaskChute/Task/sub/ai-digest.md';
const WEEKLY = 'tc-task-ai-logs-weekly';

interface RunRecord {
  taskPath?: string;
  taskName: string;
  host?: string;
  status: string;
  mode?: 'terminal';
  recipePath?: string;
  recipeVersion?: number;
  recipeContentHash?: string;
  startedAt: Date;
  endedAt?: Date;
  exitCode?: number;
  costUsd?: number;
  numTurns?: number;
  errorMessage?: string;
}

/** The frontmatter as the plugin's AiTaskLogWriter.composeFrontmatter writes it, line for line, and a transcript. */
function runLog(record: RunRecord): string {
  const lines = ['---', ...(record.taskPath === undefined ? [] : [`task_path: ${JSON.stringify(record.taskPath)}`]), `task_name: ${JSON.stringify(record.taskName)}`,
    `host: ${record.host ?? 'claude'}`, `status: ${record.status}`];
  if (record.mode === 'terminal') lines.push('mode: terminal');
  if (record.recipePath) lines.push(`recipe_path: ${JSON.stringify(record.recipePath)}`);
  if (record.recipeVersion !== undefined) lines.push(`recipe_version: ${record.recipeVersion}`);
  if (record.recipeContentHash) lines.push(`recipe_content_hash: ${JSON.stringify(record.recipeContentHash)}`);
  lines.push(`started_at: ${JSON.stringify(record.startedAt.toISOString())}`);
  if (record.endedAt !== undefined) lines.push(`ended_at: ${JSON.stringify(record.endedAt.toISOString())}`);
  if (typeof record.exitCode === 'number') lines.push(`exit_code: ${record.exitCode}`);
  if (record.costUsd !== undefined) lines.push(`cost_usd: ${record.costUsd}`);
  if (record.numTurns !== undefined) lines.push(`num_turns: ${record.numTurns}`);
  if (record.errorMessage) lines.push(`error: ${JSON.stringify(record.errorMessage)}`);
  lines.push('---', '', '## Transcript', '', '```text', 'done', '```');
  return `${lines.join('\n')}\n`;
}

function taskNote(taskId: string): string {
  return ['---', 'target_date: "2026-02-26"', `taskId: "${taskId}"`, 'ai_task: true', '---', '', '# ai-digest', ''].join('\n');
}

type Row = Record<string, unknown>;
interface Body { runs: Row[]; count: number; total: Row; month?: string; date?: string }

describe('tco ai logs (reads only)', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
    await box.write(AI_PATH, taskNote(AI));
    await box.write(OTHER_PATH, taskNote(OTHER));
  });
  afterEach(() => box.tearDown());

  async function logs(options: Parameters<ExecutionSandbox['aiLogs']>[1] = {}): Promise<Body & { exitCode: number | undefined }> {
    const run = await box.aiLogs(NOW, options);
    return { exitCode: run.exitCode, ...(run.body as unknown as Body) };
  }

  const paths = (body: Body): unknown[] => body.runs.map(row => row.logPath);

  async function writeMonth(): Promise<void> {
    await box.write(`${LOGS}/2026-02/20260220-090000-ai-digest.md`, runLog({
      taskPath: AI_PATH, taskName: 'ai-digest', host: 'codex', status: 'failed', mode: 'terminal',
      recipePath: 'TaskChute/Recipes/digest.md', recipeVersion: 2, recipeContentHash: 'abc',
      startedAt: at('2026-02-20', '09:00:00'), endedAt: at('2026-02-20', '09:05:30'), exitCode: 1, costUsd: 0.1, numTurns: 3,
      errorMessage: 'boom',
    }));
    await box.write(`${LOGS}/2026-02/20260225-080000-ai-digest.md`, runLog({
      taskPath: AI_PATH, taskName: 'ai-digest', status: 'succeeded',
      startedAt: at('2026-02-25', '08:00:00'), endedAt: at('2026-02-25', '08:01:00'), exitCode: 0, costUsd: 0.2,
    }));
    await box.write(`${LOGS}/2026-02/20260222-120000-ai-digest.md`, runLog({
      taskPath: OTHER_PATH, taskName: 'ai-digest', status: 'stopped', startedAt: at('2026-02-22', '12:00:00'),
    }));
    await box.write(`${LOGS}/2026-02/20260221-070000-gone.md`, runLog({
      taskPath: 'TaskChute/Task/gone.md', taskName: 'gone', status: 'interrupted',
      startedAt: at('2026-02-21', '07:00:00'), endedAt: at('2026-02-21', '07:10:00'),
    }));
    await box.write(`${LOGS}/2026-01/20260115-090000-ai-digest.md`, runLog({
      taskPath: AI_PATH, taskName: 'ai-digest', status: 'succeeded', startedAt: at('2026-01-15', '09:00:00'), costUsd: 1,
    }));
  }

  it('lists this month by default, newest by started_at first, every field read as the plugin wrote it', async () => {
    await writeMonth();

    const body = await logs();

    expect(body.exitCode).toBeUndefined();
    expect(body.month).toBe('2026-02');
    expect(body.date).toBeUndefined();
    expect(paths(body)).toEqual([
      `${LOGS}/2026-02/20260225-080000-ai-digest.md`,
      `${LOGS}/2026-02/20260222-120000-ai-digest.md`,
      `${LOGS}/2026-02/20260221-070000-gone.md`,
      `${LOGS}/2026-02/20260220-090000-ai-digest.md`,
    ]);
    expect(body.runs[3]).toEqual({
      logPath: `${LOGS}/2026-02/20260220-090000-ai-digest.md`,
      taskPath: AI_PATH,
      taskName: 'ai-digest',
      taskId: AI,
      host: 'codex',
      status: 'failed',
      mode: 'terminal',
      startedAt: at('2026-02-20', '09:00:00').toISOString(),
      endedAt: at('2026-02-20', '09:05:30').toISOString(),
      durationSec: 330,
      exitCode: 1,
      costUsd: 0.1,
      numTurns: 3,
      error: 'boom',
      recipePath: 'TaskChute/Recipes/digest.md',
      runId: null,
      outcome: null,
      summary: null,
      artifacts: [],
    });
    expect(body.runs.map(row => [row.taskId, row.mode, row.durationSec])).toEqual([
      [AI, 'headless', 60], [OTHER, 'headless', null], [null, 'headless', 600], [AI, 'terminal', 330],
    ]);
    expect(body.count).toBe(4);
    expect(body.total).toEqual({
      runs: 4, succeeded: 1, failed: 1, stopped: 1, interrupted: 1, costUsd: 0.3, durationSec: 990,
    });
  });

  it('lists another month with --month', async () => {
    await writeMonth();

    const body = await logs({ month: '2026-01' });

    expect(body.month).toBe('2026-01');
    expect(paths(body)).toEqual([`${LOGS}/2026-01/20260115-090000-ai-digest.md`]);
    expect(body.total).toMatchObject({ runs: 1, succeeded: 1, costUsd: 1, durationSec: null });
  });

  it('keeps with --date only the runs that started on that local day, read from its month', async () => {
    await box.write(`${LOGS}/2026-02/20260220-233000-late.md`, runLog({
      taskPath: AI_PATH, taskName: 'ai-digest', status: 'succeeded', startedAt: at('2026-02-20', '23:30:00'),
    }));
    await box.write(`${LOGS}/2026-02/20260221-003000-early.md`, runLog({
      taskPath: AI_PATH, taskName: 'ai-digest', status: 'succeeded', startedAt: at('2026-02-21', '00:30:00'),
    }));

    const body = await logs({ date: '2026-02-20' });

    expect(body.date).toBe('2026-02-20');
    expect(body.month).toBe('2026-02');
    expect(paths(body)).toEqual([`${LOGS}/2026-02/20260220-233000-late.md`]);
  });

  it('keeps with --task the runs of its note as tco show reads them: task_path is its path, or, in a log without one, task_name is its name', async () => {
    await writeMonth();
    await box.write('TaskChute/Task/weekly.md', taskNote(WEEKLY));
    // No task_path (the plugin writes one; an older or hand-made log may not): matched by name.
    await box.write(`${LOGS}/2026-02/20260223-090000-weekly.md`, runLog({
      taskName: 'weekly', status: 'succeeded', startedAt: at('2026-02-23', '09:00:00'),
    }));
    // Run while the note was at another path: that path is another note's, as in tco show's lastAiRun.
    await box.write(`${LOGS}/2026-02/20260223-100000-weekly.md`, runLog({
      taskPath: 'TaskChute/Task/old/weekly.md', taskName: 'weekly', status: 'succeeded', startedAt: at('2026-02-23', '10:00:00'),
    }));
    // No task_path, and two notes are named ai-digest: it is listed under both; --task gives it the taskId asked for.
    await box.write(`${LOGS}/2026-02/20260224-090000-ai-digest.md`, runLog({
      taskName: 'ai-digest', status: 'succeeded', startedAt: at('2026-02-24', '09:00:00'),
    }));

    const body = await logs({ task: AI });
    expect(paths(body)).toEqual([
      `${LOGS}/2026-02/20260225-080000-ai-digest.md`,
      `${LOGS}/2026-02/20260224-090000-ai-digest.md`,
      `${LOGS}/2026-02/20260220-090000-ai-digest.md`,
    ]);
    expect(body.runs.map(row => row.taskId)).toEqual([AI, AI, AI]);
    // Without --task it is neither note's.
    expect((await logs()).runs.find(row => row.logPath === `${LOGS}/2026-02/20260224-090000-ai-digest.md`)?.taskId).toBeNull();
    expect(paths(await logs({ task: OTHER }))).toEqual([
      `${LOGS}/2026-02/20260224-090000-ai-digest.md`,
      `${LOGS}/2026-02/20260222-120000-ai-digest.md`,
    ]);

    const weekly = await logs({ task: WEEKLY });
    expect(paths(weekly)).toEqual([`${LOGS}/2026-02/20260223-090000-weekly.md`]);
    expect(weekly.runs.map(row => row.taskId)).toEqual([WEEKLY]);
    expect(weekly.total.runs).toBe(1);
    expect((await logs()).runs.map(row => [row.logPath, row.taskId])).toEqual(expect.arrayContaining([
      [`${LOGS}/2026-02/20260223-100000-weekly.md`, null],
    ]));
  });

  it('reads with --task, as tco show does, only the logs named after the note', async () => {
    await box.write(`${LOGS}/2026-02/20260223-090000-renamed.md`, runLog({
      taskPath: AI_PATH, taskName: 'renamed', status: 'succeeded', startedAt: at('2026-02-23', '09:00:00'),
    }));
    await box.write(`${LOGS}/2026-02/20260223-100000-ai-digest-2.md`, runLog({
      taskPath: AI_PATH, taskName: 'ai-digest', status: 'succeeded', startedAt: at('2026-02-23', '10:00:00'),
    }));
    await box.write(`${LOGS}/2026-02/20260224-090000-other-broken.md`, '---\nstatus: [running\n---\n');

    const { stderr } = await box.text(services => aiLogsCommand(services, { json: true, task: AI }, NOW));
    const body = await logs({ task: AI });

    expect(paths(body)).toEqual([`${LOGS}/2026-02/20260223-100000-ai-digest-2.md`]);
    expect(stderr).toBe('');
    // Without --task it is listed, but as no note's run: the same rule gives it no taskId.
    expect((await logs()).runs.find(row => row.logPath === `${LOGS}/2026-02/20260223-090000-renamed.md`)?.taskId).toBeNull();
    expect((await box.show(AI, NOW)).body.lastAiRun).toMatchObject({ logPath: `${LOGS}/2026-02/20260223-100000-ai-digest-2.md` });
  });

  it('reads only the notes right in the month folder, and an empty string as null', async () => {
    await box.write(`${LOGS}/2026-02/archive/20260201-090000-ai-digest.md`, runLog({
      taskPath: AI_PATH, taskName: 'ai-digest', status: 'succeeded', startedAt: at('2026-02-01', '09:00:00'),
    }));
    await box.write(`${LOGS}/2026-02/20260202-090000-task.md`, ['---', 'task_path: ""', 'task_name: ""', 'host: ""', 'status: failed',
      'recipe_path: ""', 'started_at: "2026-02-02T00:00:00.000Z"', '---', ''].join('\n'));

    const body = await logs();

    expect(paths(body)).toEqual([`${LOGS}/2026-02/20260202-090000-task.md`]);
    expect(body.runs[0]).toMatchObject({ taskPath: null, taskName: null, host: null, recipePath: null, taskId: null });
    // tco doctor's ai-logs counts the notes these commands read.
    const services = await box.services();
    expect(await aiLogsInventory(services.vault, LOGS)).toMatchObject({ months: 1, notes: 1 });
  });

  it('names the same run as tco show\'s lastAiRun when runs started at the same time: the plugin\'s latest collision number', async () => {
    for (const name of ['20260223-090000-ai-digest.md', '20260223-090000-ai-digest-2.md', '20260223-090000-ai-digest-3.md', '20260223-090000-ai-digest-10.md']) {
      await box.write(`${LOGS}/2026-02/${name}`, runLog({
        taskPath: AI_PATH, taskName: 'ai-digest', status: 'succeeded', startedAt: at('2026-02-23', '09:00:00'),
      }));
    }
    await box.write(`${LOGS}/2026-02/old/20260224-090000-ai-digest.md`, runLog({
      taskPath: AI_PATH, taskName: 'ai-digest', status: 'failed', startedAt: at('2026-02-24', '09:00:00'),
    }));

    const body = await logs({ task: AI });
    const [first] = body.runs;

    expect(paths(body)).toEqual(['-10', '-3', '-2', ''].map(n => `${LOGS}/2026-02/20260223-090000-ai-digest${n}.md`));
    expect((await box.show(AI, NOW)).body.lastAiRun).toMatchObject({ logPath: first.logPath });
  });

  it('lists a shell session (task_path "") as no task\'s run, even beside a note of its name', async () => {
    const TERMINAL = 'tc-task-ai-logs-terminal';
    await box.write('TaskChute/Task/Terminal.md', taskNote(TERMINAL));
    // As the plugin's AiTaskManager.startShellSession records it, through composeFrontmatter.
    await box.write(`${LOGS}/2026-02/20260223-090000-Terminal.md`, runLog({
      taskPath: '', taskName: 'Terminal', host: 'shell', status: 'stopped', mode: 'terminal', startedAt: at('2026-02-23', '09:00:00'),
    }));

    expect((await logs()).runs).toEqual([expect.objectContaining({ taskPath: null, taskName: 'Terminal', host: 'shell', taskId: null })]);
    expect((await logs({ task: TERMINAL })).count).toBe(0);
    expect((await box.show(TERMINAL, NOW)).body.lastAiRun).toBeNull();
  });

  it('gives a run of a note whose frontmatter is broken no taskId, and no other note of that name', async () => {
    await box.write('TaskChute/Task/broken/weekly.md', '---\ntaskId: [tc-task-x\n---\n');
    await box.write('TaskChute/Task/weekly.md', taskNote(WEEKLY));
    await box.write(`${LOGS}/2026-02/20260223-090000-weekly.md`, runLog({
      taskPath: 'TaskChute/Task/broken/weekly.md', taskName: 'weekly', status: 'succeeded', startedAt: at('2026-02-23', '09:00:00'),
    }));

    expect((await logs({ task: WEEKLY })).count).toBe(0);
    expect((await logs()).runs.map(row => row.taskId)).toEqual([null]);
  });

  it('reads --date today and yesterday from the clock it was given', async () => {
    await box.write(`${LOGS}/2026-02/20260225-090000-ai-digest.md`, runLog({
      taskPath: AI_PATH, taskName: 'ai-digest', status: 'succeeded', startedAt: at('2026-02-25', '09:00:00'),
    }));

    expect(await logs({ date: 'yesterday' })).toMatchObject({ date: '2026-02-25', count: 1 });
    expect(await logs({ date: 'today' })).toMatchObject({ date: '2026-02-26', count: 0 });
  });

  it('returns at most --limit runs (50 by default) and totals every run that matched', async () => {
    for (let day = 1; day <= 25; day += 1) {
      for (const hour of ['08', '09', '10']) {
        const dd = String(day).padStart(2, '0');
        await box.write(`${LOGS}/2026-02/202602${dd}-${hour}0000-ai-digest.md`, runLog({
          taskPath: AI_PATH, taskName: 'ai-digest', status: 'succeeded', startedAt: at(`2026-02-${dd}`, `${hour}:00:00`),
        }));
      }
    }

    const all = await logs();
    expect(all.count).toBe(50);
    expect(all.total.runs).toBe(75);
    expect(all.runs[0].logPath).toBe(`${LOGS}/2026-02/20260225-100000-ai-digest.md`);

    const two = await logs({ limit: '2' });
    expect(paths(two)).toEqual([`${LOGS}/2026-02/20260225-100000-ai-digest.md`, `${LOGS}/2026-02/20260225-090000-ai-digest.md`]);
    expect(two.count).toBe(2);
    expect(two.total.runs).toBe(75);
  });

  it('sums cost and duration over the runs that have them, and has null when none has', async () => {
    await box.write(`${LOGS}/2026-02/20260201-090000-a.md`, runLog({
      taskPath: AI_PATH, taskName: 'a', status: 'running', startedAt: at('2026-02-01', '09:00:00'),
    }));
    expect((await logs()).total).toEqual({
      runs: 1, succeeded: 0, failed: 0, stopped: 0, interrupted: 0, costUsd: null, durationSec: null,
    });

    await box.write(`${LOGS}/2026-02/20260202-090000-b.md`, runLog({
      taskPath: AI_PATH, taskName: 'b', status: 'succeeded', startedAt: at('2026-02-02', '09:00:00'),
      endedAt: at('2026-02-02', '09:00:45'), costUsd: 0.1,
    }));
    await box.write(`${LOGS}/2026-02/20260203-090000-c.md`, runLog({
      taskPath: AI_PATH, taskName: 'c', status: 'failed', startedAt: at('2026-02-03', '09:00:00'), costUsd: 0.00004,
    }));
    expect((await logs()).total).toMatchObject({ runs: 3, costUsd: 0.10004, durationSec: 45 });
    // The running run is "other" in the human total, so the parts add up; the cost is rounded as the JSON is.
    expect((await box.text(services => aiLogsCommand(services, { json: false }, NOW))).stdout.split('\n').at(-1))
      .toBe('Total: 3 runs (1 succeeded, 1 failed, 0 stopped, 0 interrupted, 1 other), 1m, $0.10004');
  });

  it('skips a log whose frontmatter is broken or has no started_at, with one line on stderr, and exits 0', async () => {
    await writeMonth();
    await box.write(`${LOGS}/2026-02/20260224-090000-broken.md`, '---\ntask_path: "x"\nstatus: [running\n---\n');
    await box.write(`${LOGS}/2026-02/20260224-100000-bare.md`, 'no frontmatter at all\n');
    await box.write(`${LOGS}/2026-02/20260224-110000-nodate.md`, '---\nstatus: failed\nstarted_at: "yesterday"\n---\n');

    const body = await logs();
    const { stderr } = await box.text(services => aiLogsCommand(services, { json: true }, NOW));

    expect(body.exitCode).toBeUndefined();
    expect(body.count).toBe(4);
    expect(stderr.split('\n')).toEqual([
      'Warning: skipped 3 AI run logs whose frontmatter cannot be read or has no started_at date: ' +
      `${LOGS}/2026-02/20260224-090000-broken.md, ${LOGS}/2026-02/20260224-100000-bare.md, ${LOGS}/2026-02/20260224-110000-nodate.md`,
    ]);
  });

  it('returns no runs and exits 0 when the month folder or the log folder is missing', async () => {
    const body = await logs();

    expect(body).toEqual({
      exitCode: undefined,
      success: true,
      month: '2026-02',
      runs: [],
      count: 0,
      total: { runs: 0, succeeded: 0, failed: 0, stopped: 0, interrupted: 0, costUsd: null, durationSec: null },
    });
    await writeMonth();
    expect((await logs({ month: '2025-12' })).count).toBe(0);
  });

  it.each([
    [{ date: '2026-02-20', month: '2026-02' }, 'Give either --date or --month, not both.', 'invalid_argument'],
    [{ month: '2026-2' }, 'Invalid month format: "2026-2". Use YYYY-MM.', 'invalid_argument'],
    [{ date: '2026-02-30' }, expect.stringContaining('Invalid date format: "2026-02-30"'), 'invalid_argument'],
    [{ date: '' }, 'Invalid date format: "". Use YYYY-MM-DD, "today", "tomorrow", or "yesterday".', 'invalid_argument'],
    [{ limit: '0' }, 'Invalid --limit: "0". Use a whole number of 1 or more.', 'invalid_argument'],
    [{ limit: '1.5' }, 'Invalid --limit: "1.5". Use a whole number of 1 or more.', 'invalid_argument'],
    [{ task: 'nope' }, 'Invalid taskId format: "nope". Expected "tc-task-<id>", "running", or "title:<name>".', 'invalid_argument'],
    [{ task: 'tc-task-missing' }, 'Task not found: tc-task-missing', 'not_found'],
  ])('exits 1 for %j', async (options, error, code) => {
    const run = await box.aiLogs(NOW, options);

    expect(run).toEqual({ exitCode: 1, body: { success: false, error, code } });
  });

  it('writes nothing to the vault, the logs or HOME', async () => {
    await writeMonth();
    await box.write(`${LOGS}/2026-02/20260224-090000-broken.md`, '---\nstatus: [running\n---\n');
    const before = await box.files();

    await logs();
    await logs({ task: AI, limit: '1' });
    await logs({ date: '2026-02-20' });
    await logs({ month: '2025-12' });
    await box.text(services => aiLogsCommand(services, { json: false }, NOW));

    expect(await box.files()).toEqual(before);
  });

  it('reads the frontmatter of no task note but those its listed runs name', async () => {
    const parse = jest.spyOn(FrontmatterService.prototype, 'parseFrontmatter');

    await logs();
    expect(parse).not.toHaveBeenCalled();

    await writeMonth();
    await logs({ limit: '1' });
    expect(parse.mock.calls.map(([path]) => path)).toEqual([AI_PATH]);
  });

  it('widens a column to its widest cell, and puts the task name last', async () => {
    await box.write(`${LOGS}/2026-02/20260201-090000-long.md`, runLog({
      taskPath: AI_PATH, taskName: '朝のメールを要約する', host: 'cursor', status: 'succeeded',
      startedAt: at('2026-02-01', '09:00:00'), endedAt: at('2026-02-02', '02:00:00'), costUsd: 12.3456,
    }));

    const { stdout } = await box.text(services => aiLogsCommand(services, { json: false }, NOW));

    expect(stdout.split('\n').slice(2, 5)).toEqual([
      'Started           Status     Host    Min   Cost      Task',
      '-------           ------     ----    ---   ----      ----',
      '2026-02-01 09:00  succeeded  cursor  1020  $12.3456  朝のメールを要約する',
    ]);
  });

  it('prints a table, newest first, and the total in one line', async () => {
    await writeMonth();

    const { stdout } = await box.text(services => aiLogsCommand(services, { json: false, limit: '3' }, NOW));

    expect(stdout).toBe([
      'AI runs in 2026-02 (3 of 4, newest first):',
      '',
      'Started           Status       Host    Min  Cost  Task',
      '-------           ------       ----    ---  ----  ----',
      '2026-02-25 08:00  succeeded    claude  1    $0.2  ai-digest',
      '2026-02-22 12:00  stopped      claude  -    -     ai-digest',
      '2026-02-21 07:00  interrupted  claude  10   -     gone',
      '',
      'Total: 4 runs (1 succeeded, 1 failed, 1 stopped, 1 interrupted), 17m, $0.3',
    ].join('\n'));
    expect((await box.text(services => aiLogsCommand(services, { json: false, date: '2026-02-26' }, NOW))).stdout)
      .toBe('No AI runs on 2026-02-26.');
    expect((await box.text(services => aiLogsCommand(services, { json: false, task: OTHER, month: '2026-01' }, NOW))).stdout)
      .toBe('No AI runs of ai-digest in 2026-01.');
    expect((await box.text(services => aiLogsCommand(services, { json: false, task: AI }, NOW))).stdout)
      .toMatch(/^AI runs of ai-digest in 2026-02 \(2, newest first\):/);
  });
});
