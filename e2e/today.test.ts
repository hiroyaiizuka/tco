import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Sandbox, TCO_TZ } from './tco';

interface TodayE2eBody {
  success: boolean;
  date: string;
  yesterdayDate: string;
  goalFeature: 'on' | 'off';
  taskCount: number;
  dayComments: Array<{ id: string; at: number; text: string }>;
  groups: Array<{
    goal: { path: string; name: string; status: string; due: string | null; purpose: string; successLine: string } | null;
    projects: Array<{
      project: { path: string; name: string; status: string } | null;
      tasks: Array<{ taskId: string | null; title: string; state: string; isAiTask: boolean }>;
    }>;
  }>;
  runningTasks: Array<{ taskId: string | null; title: string; date: string; startTime: string }>;
  scheduledAiTasks: Array<{ taskId: string | null; title: string; scheduledTime: string; aiHost: string; state: string; lastRun: { status: string | null } | null }>;
  yesterdayUnfinished: Array<{ taskId: string | null; title: string; targetDate: string }>;
  warnings: Array<{ code: string; path: string; message: string }>;
}

describe('tco today E2E (LEV-473)', () => {
  let sandbox: Sandbox;

  beforeEach(() => {
    sandbox = new Sandbox();
  });

  afterEach(() => {
    sandbox.dispose();
    expect(existsSync(sandbox.root)).toBe(false);
  });

  function writeVaultFile(relPath: string, content: string): void {
    const abs = sandbox.path(relPath);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }

  function snapshot(): Record<string, string> {
    return Object.fromEntries((readdirSync(sandbox.root, { recursive: true }) as string[])
      .filter(path => statSync(join(sandbox.root, path)).isFile())
      .map(path => [path, `${statSync(join(sandbox.root, path)).mtimeMs} ${readFileSync(join(sandbox.root, path), 'utf8')}`]));
  }

  function todayAndYesterday(): { today: string; yesterday: string; month: string } {
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: TCO_TZ,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    const y = new Date(`${today}T00:00:00Z`);
    y.setUTCDate(y.getUTCDate() - 1);
    const yesterday = y.toISOString().slice(0, 10);
    return { today, yesterday, month: today.slice(0, 7) };
  }

  it('outputs grouped goals, projects, running task, scheduled AI task, and yesterday unfinished in JSON and human format without writing', () => {
    const { today, yesterday, month } = todayAndYesterday();

    writeVaultFile('.obsidian/plugins/taskchute-plus/data.json', JSON.stringify({
      useOrderBasedSort: true,
      slotKeys: {},
      locationMode: 'vaultRoot',
      goalFeatureEnabled: true,
      goalsFolder: 'TaskChute/Goals',
    }, null, 2));

    writeVaultFile('TaskChute/Goals/Goal - 公開する.md', [
      '---',
      'status: in-progress',
      'due: 2026-12-31',
      'order: 1',
      '---',
      '## 目的',
      '',
      '新コマンドを届ける',
      '',
      '## 達成ライン',
      '',
      'E2E まで全部通る',
      '',
    ].join('\n'));

    writeVaultFile('TaskChute/Projects/Project - CLI.md', [
      '---',
      'title: CLI 整備',
      'status: in-progress',
      'goal: "[[Goal - 公開する]]"',
      '---',
      '',
    ].join('\n'));

    writeVaultFile('TaskChute/Task/今日の作業.md', [
      '---',
      'taskId: tc-task-e2e-today-1',
      'title: 今日の作業',
      `target_date: ${today}`,
      'scheduled_time: "09:00"',
      'project: "[[Project - CLI]]"',
      'tags:',
      '  - task',
      '---',
      '',
    ].join('\n'));

    writeVaultFile('TaskChute/Task/AI定時チェック.md', [
      '---',
      'taskId: tc-task-e2e-today-ai',
      'title: AI 定時チェック',
      `target_date: ${today}`,
      'scheduled_time: "18:00"',
      'ai_task: true',
      'ai_task_host: claude',
      'tags:',
      '  - task',
      '---',
      '',
    ].join('\n'));

    writeVaultFile(`TaskChute/AI/Logs/${month}/20261201-090000-AI定時チェック.md`, [
      '---',
      'task_path: TaskChute/Task/AI定時チェック.md',
      'task_name: AI定時チェック',
      'host: claude',
      'status: succeeded',
      'started_at: 2026-12-01T00:00:00.000Z',
      '---',
      '',
    ].join('\n'));

    writeVaultFile('TaskChute/Task/昨日の残り.md', [
      '---',
      'taskId: tc-task-e2e-yesterday-1',
      'title: 昨日の残り',
      `target_date: ${yesterday}`,
      'scheduled_time: "15:00"',
      'tags:',
      '  - task',
      '---',
      '',
    ].join('\n'));

    writeVaultFile('TaskChute/Task/昨日作った予定日なし.md', [
      '---',
      'taskId: tc-task-e2e-yesterday-undated',
      'title: 昨日作った予定日なし',
      `createdMillis: ${Date.parse(`${yesterday}T12:00:00+09:00`)}`,
      'tags:',
      '  - task',
      '---',
      '',
    ].join('\n'));

    writeVaultFile('TaskChute/Log/running-task.json', JSON.stringify([
      {
        date: today,
        taskTitle: '今日の作業',
        taskPath: 'TaskChute/Task/今日の作業.md',
        startTime: new Date().toISOString(),
        slotKey: '8:00-12:00',
        instanceId: `tc-task-e2e-today-1::${today}`,
        taskId: 'tc-task-e2e-today-1',
      },
    ], null, 2));

    const before = snapshot();

    const jsonRes = sandbox.json<TodayE2eBody>('today');
    expect(jsonRes.status).toBe(0);
    expect(jsonRes.body.success).toBe(true);
    expect(jsonRes.body.date).toBe(today);
    expect(jsonRes.body.yesterdayDate).toBe(yesterday);
    expect(jsonRes.body.goalFeature).toBe('on');
    expect(jsonRes.body.groups[0].goal?.name).toBe('公開する');
    expect(jsonRes.body.groups[0].goal?.successLine).toBe('E2E まで全部通る');
    expect(jsonRes.body.groups[0].projects[0].project?.name).toBe('CLI 整備');
    expect(jsonRes.body.groups[0].projects[0].tasks.map(t => t.taskId)).toEqual(['tc-task-e2e-today-1']);
    expect(jsonRes.body.runningTasks).toHaveLength(1);
    expect(jsonRes.body.runningTasks[0].taskId).toBe('tc-task-e2e-today-1');
    expect(jsonRes.body.scheduledAiTasks).toHaveLength(1);
    expect(jsonRes.body.scheduledAiTasks[0].taskId).toBe('tc-task-e2e-today-ai');
    expect(jsonRes.body.scheduledAiTasks[0].lastRun?.status).toBe('succeeded');
    expect(jsonRes.body.yesterdayUnfinished.map(t => [t.taskId, t.targetDate])).toEqual([
      ['tc-task-e2e-yesterday-1', yesterday],
      ['tc-task-e2e-yesterday-undated', yesterday],
    ]);
    const listed = sandbox.json<{ tasks: Array<{ taskId: string; state: string; isRoutine: boolean }> }>('list', yesterday);
    expect(listed.body.tasks.filter(t => !t.isRoutine).map(t => [t.taskId, t.state])).toEqual([
      ['tc-task-e2e-yesterday-1', 'idle'],
      ['tc-task-e2e-yesterday-undated', 'idle'],
    ]);

    // Human-readable output
    const humanRes = sandbox.run('today');
    expect(humanRes.status).toBe(0);
    expect(humanRes.stdout).toContain(`Today: ${today}`);
    expect(humanRes.stdout).toContain('Goal: 公開する');
    expect(humanRes.stdout).toContain('Success line: E2E まで全部通る');
    expect(humanRes.stdout).toContain('Project: CLI 整備');
    expect(humanRes.stdout).toContain('Scheduled AI tasks (1):');
    expect(humanRes.stdout).toContain(`Yesterday unfinished (2, ${yesterday}):`);

    // --dry-run and TCO_READONLY=1 work identically
    const readonlyRes = sandbox.runWithEnv({ TCO_READONLY: '1' }, 'today', '--json');
    expect(readonlyRes.status).toBe(0);
    expect(JSON.parse(readonlyRes.stdout)).toEqual(jsonRes.body);

    expect(snapshot()).toEqual(before);
    expect(existsSync(join(sandbox.home, '.tcorc'))).toBe(false);
  });

  it('succeeds with exit 0 and groups by project when goalFeatureEnabled is false', () => {
    const { today } = todayAndYesterday();
    writeVaultFile('.obsidian/plugins/taskchute-plus/data.json', JSON.stringify({
      useOrderBasedSort: true,
      slotKeys: {},
      locationMode: 'vaultRoot',
      goalFeatureEnabled: false,
    }, null, 2));
    writeVaultFile('TaskChute/Projects/Project - Solo.md', '---\ntitle: Solo\nstatus: todo\n---\n');
    writeVaultFile('TaskChute/Task/単独作業.md', [
      '---',
      'taskId: tc-task-e2e-off-1',
      'title: 単独作業',
      `target_date: ${today}`,
      'project: "[[Project - Solo]]"',
      'tags:',
      '  - task',
      '---',
      '',
    ].join('\n'));

    const res = sandbox.json<TodayE2eBody>('today');
    expect(res.status).toBe(0);
    expect(res.body.success).toBe(true);
    expect(res.body.goalFeature).toBe('off');
    expect(res.body.groups).toHaveLength(1);
    expect(res.body.groups[0].goal).toBeNull();
    expect(res.body.groups[0].projects.map(p => p.project?.name ?? null)).toEqual(['Solo', null]);

    const human = sandbox.run('today');
    expect(human.status).toBe(0);
    expect(human.stdout).not.toContain('Goal:');
    expect(human.stdout).toContain('Project: Solo (todo)');
  });

  it('gives what the AI reported beside a log that says stopped, as tco show does, and only warns of a report it cannot read (LEV-553)', () => {
    const { today, month } = todayAndYesterday();
    const taskId = 'tc-task-e2e-reported';
    const runId = 'ai-run-1772067600000-1';
    const logPath = `TaskChute/AI/Logs/${month}/${today.replaceAll('-', '')}-090000-digest.md`;
    const reportPath = `TaskChute/AI/Logs/${runId}.report.json`;
    writeVaultFile('TaskChute/Task/digest.md',
      ['---', `taskId: ${taskId}`, `target_date: ${today}`, 'scheduled_time: "18:00"', 'ai_task: true', 'tags:', '  - task', '---', ''].join('\n'));

    const read = () => {
      const [todayRun, showRun] = [sandbox.run('today', '--json'), sandbox.run('show', taskId, '--json')];
      expect([todayRun.status, showRun.status]).toEqual([0, 0]);
      const { scheduledAiTasks: [{ lastRun }] } = JSON.parse(todayRun.stdout) as { scheduledAiTasks: Array<{ lastRun: unknown }> };
      expect(lastRun).toEqual((JSON.parse(showRun.stdout) as { lastAiRun: unknown }).lastAiRun);
      expect(todayRun.stderr).toBe(showRun.stderr);
      return { lastRun, stderr: todayRun.stderr };
    };

    // The AI reports while it runs; the plugin writes the log once the tab is closed.
    expect(sandbox.run('ai', 'report', taskId, '--run', runId, '--outcome', 'succeeded', '--summary', '3 件を要約した', '--artifact', 'out/a.md').status).toBe(0);
    writeVaultFile(logPath, ['---', 'task_path: TaskChute/Task/digest.md', 'task_name: digest', 'host: claude', 'status: stopped', 'mode: terminal',
      `run_id: ${runId}`, `started_at: "${today}T00:00:00.000Z"`, 'exit_code: 143', '---', ''].join('\n'));

    const log = { logPath, status: 'stopped', mode: 'terminal', startedAt: `${today}T00:00:00.000Z`, endedAt: null, exitCode: 143, costUsd: null, numTurns: null, error: null };
    expect(read()).toEqual({ lastRun: { ...log, runId, outcome: 'succeeded', summary: '3 件を要約した', artifacts: ['out/a.md'] }, stderr: '' });
    expect(sandbox.run('today').stdout).toMatch(/ {2}last: stopped at [^\n]*\n {9}reported {3}succeeded: 3 件を要約した\n/);

    writeVaultFile(reportPath, '{');
    const torn = read();
    expect(torn.lastRun).toEqual({ ...log, runId, outcome: null, summary: null, artifacts: [] });
    expect(torn.stderr).toMatch(/^Warning: left out of their runs 1 AI run report\(s\): [^\n]*\n$/);
    expect(torn.stderr).toContain(reportPath);
    expect(sandbox.run('today').stdout).not.toContain('reported ');
  });
});
