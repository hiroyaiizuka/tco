import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { Sandbox } from './tco';

type Run = Record<string, unknown>;

const LOGS = 'TaskChute/AI/Logs';
const TASK = 'tc-task-e2e-digest';
const OTHER = 'tc-task-e2e-other';
const TASK_PATH = 'TaskChute/Task/digest.md';
const OLDER = 'ai-run-1772067600000-1';
const NEWEST = 'ai-run-1772071200000-2';
const NEWEST_LOG = `${LOGS}/2026-02/20260226-100000-digest.md`;

/** A routine due every day, so that tco today has the task whatever day the test runs on. */
const note = (taskId: string): string => ['---', `taskId: ${taskId}`, 'isRoutine: true', 'routine_type: daily', 'routine_interval: 1',
  'routine_start: "2026-01-01"', 'scheduled_time: "09:00"', 'ai_task: true', 'tags:', '  - task', '---', ''].join('\n');

/** As the plugin writes it (AiTaskLogWriter.composeFrontmatter) while the note was at TASK_PATH. */
const log = (runId: string, startedAt: string): string => ['---', `task_path: "${TASK_PATH}"`, 'task_name: "digest"', `task_id: "${TASK}"`,
  `run_id: "${runId}"`, 'host: claude', 'status: succeeded', 'mode: terminal', `started_at: "${startedAt}"`, 'exit_code: 0', '---', '', '## Transcript', ''].join('\n');

describe('実行ログの task_id（ビルド済み CLI、LEV-564）', () => {
  let sandbox: Sandbox;

  beforeEach(() => {
    sandbox = new Sandbox();
    put(TASK_PATH, note(TASK));
    put(`${LOGS}/2026-02/20260226-090000-digest.md`, log(OLDER, '2026-02-26T00:00:00.000Z'));
    put(NEWEST_LOG, log(NEWEST, '2026-02-26T01:00:00.000Z'));
  });
  afterEach(() => sandbox.dispose());

  function put(path: string, content: string): void {
    mkdirSync(dirname(sandbox.path(path)), { recursive: true });
    writeFileSync(sandbox.path(path), content);
  }

  function move(to: string): void {
    mkdirSync(dirname(sandbox.path(to)), { recursive: true });
    renameSync(sandbox.path(TASK_PATH), sandbox.path(to));
  }

  /** The task's runs in tco ai logs --task, and its last one in tco show and tco today. */
  function runsOf(taskId: string): { logs: Run[]; show: Run | null; today: Run | null | undefined } {
    return {
      logs: sandbox.json<{ runs: Run[] }>('ai', 'logs', '--task', taskId, '--month', '2026-02').body.runs,
      show: sandbox.json<{ lastAiRun: Run | null }>('show', taskId).body.lastAiRun,
      today: sandbox.json<{ scheduledAiTasks: Array<{ taskId: string; lastRun: Run | null }> }>('today').body.scheduledAiTasks
        .find(task => task.taskId === taskId)?.lastRun,
    };
  }

  const report = (taskId: string, runId: string) =>
    sandbox.json('ai', 'report', taskId, '--run', runId, '--outcome', 'succeeded', '--summary', '3 件を要約した', '--artifact', 'out/a.md');

  it.each([
    ['名前を変えた', () => move('TaskChute/Task/renamed.md')],
    ['別のフォルダへ動かした', () => move('TaskChute/Task/deep/digest.md')],
    ['名前を変え、前のパスに別のタスクができた', () => {
      move('TaskChute/Task/renamed.md');
      put(TASK_PATH, note(OTHER));
    }],
  ])('報告の後にノートの%s後も、実行と報告がそのタスクに出る', (_name, change) => {
    const first = report(TASK, NEWEST);
    expect([first.status, first.body.warning]).toEqual([0, undefined]);
    change();

    const latest = { logPath: NEWEST_LOG, runId: NEWEST, status: 'succeeded', outcome: 'succeeded', summary: '3 件を要約した', artifacts: ['out/a.md'] };
    const { logs, show, today } = runsOf(TASK);
    expect(logs).toEqual([
      expect.objectContaining({ ...latest, taskId: TASK, taskPath: TASK_PATH }),
      expect.objectContaining({ runId: OLDER, taskId: TASK, outcome: null }),
    ]);
    expect([show, today]).toEqual([expect.objectContaining(latest), expect.objectContaining(latest)]);
    expect(report(TASK, OLDER)).toMatchObject({ status: 1, body: { reason: 'stale_run' } });
  });

  it('前のパスに来た別のタスクには、その実行を出さず、その報告も受けない', () => {
    move('TaskChute/Task/renamed.md');
    put(TASK_PATH, note(OTHER));

    expect(runsOf(OTHER)).toEqual({ logs: [], show: null, today: null });
    expect(report(OTHER, NEWEST)).toMatchObject({ status: 1, body: { code: 'conflict', reason: 'run_task_mismatch' } });
    expect(runsOf(TASK).show).toMatchObject({ runId: NEWEST, outcome: null });
  });
});
