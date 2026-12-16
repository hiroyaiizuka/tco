import { todayCommand } from '../../src/commands/today';
import { listCommand } from '../../src/commands/list';
import type { TodayOverview } from '../../src/services/TodayService';
import { ExecutionSandbox, at } from './execution-sandbox';

interface TodayBody extends TodayOverview {
  success: boolean;
}

const TODAY = '2026-12-10';
const YESTERDAY = '2026-12-09';
const NOW = at(TODAY, '10:00');

describe('tco today (LEV-473)', () => {
  const sandbox = new ExecutionSandbox();

  beforeEach(async () => {
    await sandbox.setUp();
  });

  afterEach(async () => {
    await sandbox.tearDown();
  });

  async function runTodayJson(now: Date = NOW): Promise<{ exitCode: number | undefined; body: TodayBody }> {
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);
    log.mockClear();
    exit.mockClear();
    await todayCommand(await sandbox.services(), { json: true }, now);
    const printed = log.mock.calls.at(-1)?.[0] as string | undefined;
    return {
      exitCode: (exit.mock.calls[0] as [number] | undefined)?.[0],
      body: printed ? JSON.parse(printed) as TodayBody : {} as TodayBody,
    };
  }

  async function runTodayText(now: Date = NOW): Promise<{ stdout: string; stderr: string }> {
    return sandbox.text(services => todayCommand(services, { json: false }, now));
  }

  async function listTasks(dateKey: string): Promise<Array<Record<string, unknown>>> {
    const log = jest.mocked(console.log);
    log.mockClear();
    await listCommand(await sandbox.services(), dateKey, { json: true });
    const printed = log.mock.calls.at(-1)?.[0] as string;
    return (JSON.parse(printed) as { tasks: Array<Record<string, unknown>> }).tasks;
  }

  async function enableGoals(): Promise<void> {
    await sandbox.writeJson('.obsidian/plugins/taskchute-plus/data.json', {
      useOrderBasedSort: true,
      slotKeys: {},
      locationMode: 'vaultRoot',
      goalFeatureEnabled: true,
      goalsFolder: 'TaskChute/Goals',
    });
  }

  async function setupFullVault(): Promise<void> {
    await enableGoals();

    const longSuccess = 'あ'.repeat(175);
    await sandbox.write('TaskChute/Goals/Goal - 二番目のゴール.md', [
      '---',
      'status: in-progress',
      'due: 2026-12-31',
      'order: 2',
      '---',
      '## 目的',
      '',
      '売上を伸ばす',
      '',
      '## 達成ライン',
      '',
      longSuccess,
      '',
    ].join('\n'));

    await sandbox.write('TaskChute/Goals/Goal - 一番目のゴール.md', [
      '---',
      'status: todo',
      'due: 2026-12-20',
      'order: 1',
      '---',
      '## 目的',
      '',
      'リリースを完了する',
      '',
      '## 達成ライン',
      '',
      'v1.0 を公開して 10 人が使う',
      '',
    ].join('\n'));

    await sandbox.write('TaskChute/Projects/Project - Beta.md', [
      '---',
      'title: Beta プロジェクト',
      'status: in-progress',
      'goal: "[[Goal - 一番目のゴール]]"',
      '---',
      '',
    ].join('\n'));

    await sandbox.write('TaskChute/Projects/Project - Alpha.md', [
      '---',
      'title: Alpha プロジェクト',
      'status: todo',
      'goal: "[[Goal - 一番目のゴール]]"',
      '---',
      '',
    ].join('\n'));

    await sandbox.write('TaskChute/Projects/Project - NoGoalProj.md', [
      '---',
      'title: 単独プロジェクト',
      'status: in-progress',
      '---',
      '',
    ].join('\n'));

    // Project instructions note must never be treated as a project.
    await sandbox.write('TaskChute/Projects/Project - InstructionsNote.md', [
      '---',
      'taskchute_kind: project-instructions',
      '---',
      '指示本文',
      '',
    ].join('\n'));

    // Goal 1 (inherited from Alpha) - two tasks to check list order preservation
    await sandbox.write('TaskChute/Task/Alpha遅め.md', [
      '---',
      'taskId: tc-task-alpha-2',
      'title: Alpha 遅め',
      `target_date: ${TODAY}`,
      'scheduled_time: "11:00"',
      'project: "[[Project - Alpha]]"',
      'tags:',
      '  - task',
      '---',
      '',
    ].join('\n'));

    await sandbox.write('TaskChute/Task/Alpha早め.md', [
      '---',
      'taskId: tc-task-alpha-1',
      'title: Alpha 早め',
      `target_date: ${TODAY}`,
      'scheduled_time: "09:00"',
      'project: "[[Project - Alpha]]"',
      'tags:',
      '  - task',
      '---',
      '',
    ].join('\n'));

    // Goal 1 (inherited from Beta) - scheduled earlier than Alpha so project name sort is strictly exercised
    await sandbox.write('TaskChute/Task/Beta作業.md', [
      '---',
      'taskId: tc-task-beta-1',
      'title: Beta 作業',
      `target_date: ${TODAY}`,
      'scheduled_time: "08:45"',
      'project: "[[Project - Beta]]"',
      'tags:',
      '  - task',
      '---',
      '',
    ].join('\n'));

    // Goal 1 (direct goal, no project)
    await sandbox.write('TaskChute/Task/Goal1直付け.md', [
      '---',
      'taskId: tc-task-g1-direct',
      'title: Goal1 直付け',
      `target_date: ${TODAY}`,
      'scheduled_time: "10:00"',
      'goal: "[[Goal - 一番目のゴール]]"',
      'tags:',
      '  - task',
      '---',
      '',
    ].join('\n'));

    // Goal 2 (direct task goal overrides project's goal!)
    await sandbox.write('TaskChute/Task/Goal2上書き.md', [
      '---',
      'taskId: tc-task-g2-override',
      'title: Goal2 上書き',
      `target_date: ${TODAY}`,
      'scheduled_time: "13:00"',
      'goal: "[[Goal - 二番目のゴール]]"',
      'project: "[[Project - Alpha]]"',
      'tags:',
      '  - task',
      '---',
      '',
    ].join('\n'));

    // No goal, with project
    await sandbox.write('TaskChute/Task/ゴールなしプロジェクトあり.md', [
      '---',
      'taskId: tc-task-nogoal-proj',
      'title: ゴールなしPあり',
      `target_date: ${TODAY}`,
      'scheduled_time: "14:00"',
      'project: "[[Project - NoGoalProj]]"',
      'tags:',
      '  - task',
      '---',
      '',
    ].join('\n'));

    // No goal, linked to instructions note (must be treated as project: null)
    await sandbox.write('TaskChute/Task/指示ノート参照.md', [
      '---',
      'taskId: tc-task-inst-ref',
      'title: 指示ノート参照タスク',
      `target_date: ${TODAY}`,
      'scheduled_time: "15:00"',
      'project: "[[Project - InstructionsNote]]"',
      'tags:',
      '  - task',
      '---',
      '',
    ].join('\n'));

    // Scheduled AI task 1 (has multiple logs -> latest chosen; idle today)
    await sandbox.write('TaskChute/Task/AI巡回.md', [
      '---',
      'taskId: tc-task-ai-1',
      'title: AI 巡回レポート',
      `target_date: ${TODAY}`,
      'scheduled_time: "16:00"',
      'ai_task: true',
      'ai_task_host: codex',
      'tags:',
      '  - task',
      '---',
      '',
    ].join('\n'));

    await sandbox.write('TaskChute/AI/Logs/2026-12/20261208-090000-AI巡回.md', [
      '---',
      'task_path: TaskChute/Task/AI巡回.md',
      'task_name: AI巡回',
      'host: codex',
      'status: failed',
      'started_at: 2026-12-08T00:00:00.000Z',
      'ended_at: 2026-12-08T00:01:00.000Z',
      'exit_code: 1',
      'error: older error',
      '---',
      '',
    ].join('\n'));

    await sandbox.write('TaskChute/AI/Logs/2026-12/20261210-080000-AI巡回.md', [
      '---',
      'task_path: TaskChute/Task/AI巡回.md',
      'task_name: AI巡回',
      'host: codex',
      'status: succeeded',
      'started_at: 2026-12-09T23:00:00.000Z',
      'ended_at: 2026-12-09T23:02:00.000Z',
      'exit_code: 0',
      'cost_usd: 0.12',
      'num_turns: 4',
      '---',
      '',
    ].join('\n'));

    // Scheduled AI task 2 (no logs -> lastRun: null; earlier time 08:30; already done today)
    await sandbox.write('TaskChute/Task/AI朝チェック.md', [
      '---',
      'taskId: tc-task-ai-2',
      'title: AI 朝チェック',
      `target_date: ${TODAY}`,
      'scheduled_time: "08:30"',
      'ai_task: true',
      'ai_task_host: claude',
      'tags:',
      '  - task',
      '---',
      '',
    ].join('\n'));

    // Excluded AI task: linked via obsidian_sync
    await sandbox.write('TaskChute/Task/AI連動タスク.md', [
      '---',
      'taskId: tc-task-ai-linked',
      'title: AI 連動タスク',
      `target_date: ${TODAY}`,
      'scheduled_time: "09:15"',
      'ai_task: true',
      'ai_task_host: claude',
      'obsidian_sync:',
      '  enabled: true',
      '  taskTitle: Alpha 早め',
      '  matchType: exact',
      'tags:',
      '  - task',
      '---',
      '',
    ].join('\n'));

    // Excluded AI task: no scheduled_time
    await sandbox.write('TaskChute/Task/AI時刻なし.md', [
      '---',
      'taskId: tc-task-ai-notime',
      'title: AI 時刻なし',
      `target_date: ${TODAY}`,
      'ai_task: true',
      'tags:',
      '  - task',
      '---',
      '',
    ].join('\n'));

    // Excluded AI task: disabled routine
    await sandbox.write('TaskChute/Task/AI無効ルーチン.md', [
      '---',
      'taskId: tc-task-ai-disabled-routine',
      'title: AI 無効ルーチン',
      `target_date: ${TODAY}`,
      'isRoutine: true',
      'routine_type: daily',
      'routine_enabled: false',
      'scheduled_time: "11:30"',
      'ai_task: true',
      'tags:',
      '  - task',
      '---',
      '',
    ].join('\n'));

    // Yesterday unfinished candidate (no time -> sorted after timed)
    await sandbox.write('TaskChute/Task/昨日やり残し時刻なし.md', [
      '---',
      'taskId: tc-task-y-notime',
      'title: 昨日やり残し（時刻なし）',
      `target_date: ${YESTERDAY}`,
      'estimatedMinutes: 25',
      'project: "[[Project - Alpha]]"',
      'tags:',
      '  - task',
      '---',
      '',
    ].join('\n'));

    // Yesterday unfinished candidate (timed -> sorted first)
    await sandbox.write('TaskChute/Task/昨日やり残し朝.md', [
      '---',
      'taskId: tc-task-y-timed',
      'title: 昨日やり残し（朝）',
      `target_date: ${YESTERDAY}`,
      'scheduled_time: "09:00"',
      'tags:',
      '  - task',
      '---',
      '',
    ].join('\n'));

    // Yesterday completed task -> must NOT appear in yesterdayUnfinished
    await sandbox.write('TaskChute/Task/昨日完了.md', [
      '---',
      'taskId: tc-task-y-done',
      'title: 昨日完了タスク',
      `target_date: ${YESTERDAY}`,
      'scheduled_time: "10:00"',
      'tags:',
      '  - task',
      '---',
      '',
    ].join('\n'));

    // Yesterday temporarily deleted task -> must NOT appear in yesterdayUnfinished
    await sandbox.write('TaskChute/Task/昨日削除済み.md', [
      '---',
      'taskId: tc-task-y-deleted',
      'title: 昨日削除済みタスク',
      `target_date: ${YESTERDAY}`,
      'scheduled_time: "11:00"',
      'tags:',
      '  - task',
      '---',
      '',
    ].join('\n'));

    // Yesterday task still running across midnight -> in runningTasks, NOT in yesterdayUnfinished
    await sandbox.write('TaskChute/Task/昨日から継続実行中.md', [
      '---',
      'taskId: tc-task-y-running',
      'title: 昨日から継続中',
      `target_date: ${YESTERDAY}`,
      'scheduled_time: "23:30"',
      'tags:',
      '  - task',
      '---',
      '',
    ].join('\n'));

    // Execution logs: AI朝チェック done today, 昨日完了 done yesterday
    await sandbox.writeJson('TaskChute/Log/2026-12-tasks.json', {
      taskExecutions: {
        [TODAY]: [
          {
            instanceId: `tc-task-ai-2::${TODAY}`,
            taskId: 'tc-task-ai-2',
            taskTitle: 'AI 朝チェック',
            taskPath: 'TaskChute/Task/AI朝チェック.md',
            startTime: '08:30:00',
            stopTime: '08:35:00',
            durationSec: 300,
            isCompleted: true,
          },
        ],
        [YESTERDAY]: [
          {
            instanceId: `tc-task-y-done::${YESTERDAY}`,
            taskId: 'tc-task-y-done',
            taskTitle: '昨日完了タスク',
            taskPath: 'TaskChute/Task/昨日完了.md',
            startTime: '10:00:00',
            stopTime: '10:20:00',
            durationSec: 1200,
            isCompleted: true,
          },
        ],
      },
    });

    // Running tasks: Beta作業 running today + 昨日から継続中 running since yesterday
    await sandbox.writeJson('TaskChute/Log/running-task.json', [
      {
        date: TODAY,
        taskTitle: 'Beta 作業',
        taskPath: 'TaskChute/Task/Beta作業.md',
        startTime: '2026-12-10T00:35:00.000Z',
        slotKey: '8:00-12:00',
        instanceId: `tc-task-beta-1::${TODAY}`,
        taskId: 'tc-task-beta-1',
      },
      {
        date: YESTERDAY,
        taskTitle: '昨日から継続中',
        taskPath: 'TaskChute/Task/昨日から継続実行中.md',
        startTime: '2026-12-09T14:30:00.000Z',
        slotKey: '16:00-0:00',
        instanceId: `tc-task-y-running::${YESTERDAY}`,
        taskId: 'tc-task-y-running',
      },
    ]);

    // Temporarily delete 昨日削除済み on yesterday, and add a day comment on today
    const del = await sandbox.delete('tc-task-y-deleted', YESTERDAY);
    expect(del.body.success).toBe(true);
    const dayCmt = await sandbox.dayComment('午前は集中する', NOW, TODAY);
    expect(dayCmt.body.success).toBe(true);
  }

  it('aggregates goals, projects, task rows matching tco list, running tasks, scheduled AI tasks, and yesterday unfinished without writing anything', async () => {
    await setupFullVault();
    const beforeFiles = await sandbox.files();

    const { exitCode, body } = await runTodayJson(NOW);
    const listRows = await listTasks(TODAY);

    expect(exitCode).toBeUndefined();
    expect(body.success).toBe(true);
    expect(body.date).toBe(TODAY);
    expect(body.yesterdayDate).toBe(YESTERDAY);
    expect(body.goalFeature).toBe('on');
    expect(body.taskCount).toBe(listRows.length);
    expect(body.dayComments).toEqual([
      expect.objectContaining({ text: '午前は集中する' }),
    ]);

    // Groups: Goal 1 (order 1) -> Goal 2 (order 2) -> null (no goal)
    expect(body.groups.map(g => g.goal?.name ?? null)).toEqual([
      '一番目のゴール',
      '二番目のゴール',
      null,
    ]);

    // Goal 1 summary & project grouping: Alpha -> Beta -> null
    const g1 = body.groups[0];
    expect(g1.goal).toEqual({
      path: 'TaskChute/Goals/Goal - 一番目のゴール.md',
      name: '一番目のゴール',
      status: 'todo',
      due: '2026-12-20',
      purpose: 'リリースを完了する',
      successLine: 'v1.0 を公開して 10 人が使う',
    });
    expect(g1.projects.map(p => p.project?.name ?? null)).toEqual([
      'Alpha プロジェクト',
      'Beta プロジェクト',
      null,
    ]);
    // Order inside Alpha project matches tco list order (09:00 before 11:00)
    expect(g1.projects[0].tasks.map(t => t.taskId)).toEqual(['tc-task-alpha-1', 'tc-task-alpha-2']);
    expect(g1.projects[1].tasks.map(t => t.taskId)).toEqual(['tc-task-beta-1']);
    expect(g1.projects[2].tasks.map(t => t.taskId)).toEqual(['tc-task-g1-direct']);

    // Goal 2 summary: >160 chars successLine shortened to 160 chars + ellipsis; direct goal overrode Alpha project's goal
    const g2 = body.groups[1];
    expect(g2.goal).toEqual({
      path: 'TaskChute/Goals/Goal - 二番目のゴール.md',
      name: '二番目のゴール',
      status: 'in-progress',
      due: '2026-12-31',
      purpose: '売上を伸ばす',
      successLine: `${'あ'.repeat(160)}…`,
    });
    expect(g2.projects).toHaveLength(1);
    expect(g2.projects[0].project?.name).toBe('Alpha プロジェクト');
    expect(g2.projects[0].tasks.map(t => t.taskId)).toEqual(['tc-task-g2-override']);

    // No-goal group: 単独プロジェクト first, then null (including instructions-note ref & fixture routine)
    const noGoal = body.groups[2];
    expect(noGoal.goal).toBeNull();
    expect(noGoal.projects.map(p => p.project?.name ?? null)).toEqual([
      '単独プロジェクト',
      null,
    ]);
    expect(noGoal.projects[0].tasks.map(t => t.taskId)).toEqual(['tc-task-nogoal-proj']);
    expect(noGoal.projects[1].tasks.map(t => t.taskId)).toContain('tc-task-inst-ref');

    // Every grouped task row is identical field-for-field to tco list --json, and relative order per project group matches tco list
    const listByInstance = new Map(listRows.map((row, idx) => [row.instanceId as string, { row, idx }]));
    const seenInstances: string[] = [];
    for (const group of body.groups) {
      for (const projGroup of group.projects) {
        let prevIdx = -1;
        for (const row of projGroup.tasks) {
          const matched = listByInstance.get(row.instanceId);
          expect(matched).toBeDefined();
          expect(row).toEqual(matched!.row);
          expect(matched!.idx).toBeGreaterThan(prevIdx);
          prevIdx = matched!.idx;
          seenInstances.push(row.instanceId);
        }
      }
    }
    expect(seenInstances).toHaveLength(listRows.length);

    // Running tasks
    expect(body.runningTasks).toEqual([
      {
        taskId: 'tc-task-beta-1',
        title: 'Beta 作業',
        taskTitle: 'Beta 作業',
        taskPath: 'TaskChute/Task/Beta作業.md',
        date: TODAY,
        startTime: '2026-12-10T00:35:00.000Z',
        instanceId: `tc-task-beta-1::${TODAY}`,
        slotKey: '8:00-12:00',
        isAiTask: false,
      },
      {
        taskId: 'tc-task-y-running',
        title: '昨日から継続中',
        taskTitle: '昨日から継続中',
        taskPath: 'TaskChute/Task/昨日から継続実行中.md',
        date: YESTERDAY,
        startTime: '2026-12-09T14:30:00.000Z',
        instanceId: `tc-task-y-running::${YESTERDAY}`,
        slotKey: '16:00-0:00',
        isAiTask: false,
      },
    ]);

    // Scheduled AI tasks: sorted by scheduledTime (08:30 then 16:00); linked, untimed, and disabled routine excluded
    expect(body.scheduledAiTasks).toEqual([
      {
        taskId: 'tc-task-ai-2',
        name: 'AI朝チェック',
        title: 'AI 朝チェック',
        filePath: 'TaskChute/Task/AI朝チェック.md',
        scheduledTime: '08:30',
        aiHost: 'claude',
        state: 'done',
        lastRun: null,
      },
      {
        taskId: 'tc-task-ai-1',
        name: 'AI巡回',
        title: 'AI 巡回レポート',
        filePath: 'TaskChute/Task/AI巡回.md',
        scheduledTime: '16:00',
        aiHost: 'codex',
        state: 'idle',
        lastRun: {
          logPath: 'TaskChute/AI/Logs/2026-12/20261210-080000-AI巡回.md',
          status: 'succeeded',
          mode: 'headless',
          startedAt: '2026-12-09T23:00:00.000Z',
          endedAt: '2026-12-09T23:02:00.000Z',
          exitCode: 0,
          costUsd: 0.12,
          numTurns: 4,
          error: null,
          runId: null,
          outcome: null,
          summary: null,
          artifacts: [],
        },
      },
    ]);

    // Yesterday unfinished: timed first, then untimed; excludes done, deleted, daily routine, and currently running
    expect(body.yesterdayUnfinished).toEqual([
      {
        taskId: 'tc-task-y-timed',
        name: '昨日やり残し朝',
        title: '昨日やり残し（朝）',
        filePath: 'TaskChute/Task/昨日やり残し朝.md',
        targetDate: YESTERDAY,
        scheduledTime: '09:00',
        estimatedMinutes: null,
        project: null,
        isAiTask: false,
      },
      {
        taskId: 'tc-task-y-notime',
        name: '昨日やり残し時刻なし',
        title: '昨日やり残し（時刻なし）',
        filePath: 'TaskChute/Task/昨日やり残し時刻なし.md',
        targetDate: YESTERDAY,
        scheduledTime: null,
        estimatedMinutes: 25,
        project: '[[Project - Alpha]]',
        isAiTask: false,
      },
    ]);

    expect(body.warnings).toEqual([]);
    // Wrote nothing to vault or HOME
    expect(await sandbox.files()).toEqual(beforeFiles);
  });

  it('prints human-readable summary with goals, success line, projects, running tasks, scheduled AI, and yesterday unfinished', async () => {
    await setupFullVault();

    const { stdout, stderr } = await runTodayText(NOW);

    expect(stderr).toBe('');
    expect(stdout).toContain(`Today: ${TODAY}`);
    expect(stdout).toContain('Running (2):');
    expect(stdout).toContain('Beta 作業');
    expect(stdout).toContain(`[from ${YESTERDAY}]`);
    expect(stdout).toContain('Goal: 一番目のゴール [due 2026-12-20] (todo)');
    expect(stdout).toContain('Success line: v1.0 を公開して 10 人が使う');
    expect(stdout).toContain('Project: Alpha プロジェクト (todo)');
    expect(stdout).toContain('Goal: (no goal)');
    expect(stdout).toContain('Scheduled AI tasks (2):');
    expect(stdout).toContain('AI 朝チェック');
    expect(stdout).toContain('no runs yet');
    expect(stdout).toContain('AI 巡回レポート');
    expect(stdout).toContain('succeeded at');
    expect(stdout).toContain(`Yesterday unfinished (2, ${YESTERDAY}):`);
    expect(stdout).toContain('昨日やり残し（朝）');
  });

  it('works cleanly when goalFeatureEnabled is off: exit 0, goalFeature off, grouped by project without Goal headings', async () => {
    await sandbox.writeJson('.obsidian/plugins/taskchute-plus/data.json', {
      useOrderBasedSort: true,
      slotKeys: {},
      locationMode: 'vaultRoot',
      goalFeatureEnabled: false,
    });
    await sandbox.write('TaskChute/Projects/Project - Ops.md', '---\ntitle: 運用\nstatus: in-progress\n---\n');
    await sandbox.write('TaskChute/Task/運用確認.md', [
      '---',
      'taskId: tc-task-ops-1',
      'title: 運用確認',
      `target_date: ${TODAY}`,
      'scheduled_time: "09:30"',
      'project: "[[Project - Ops]]"',
      'tags:',
      '  - task',
      '---',
      '',
    ].join('\n'));

    const beforeFiles = await sandbox.files();
    const { exitCode, body } = await runTodayJson(NOW);

    expect(exitCode).toBeUndefined();
    expect(body.success).toBe(true);
    expect(body.goalFeature).toBe('off');
    expect(body.groups).toHaveLength(1);
    expect(body.groups[0].goal).toBeNull();
    expect(body.groups[0].projects.map(p => p.project?.name ?? null)).toEqual(['運用', null]);
    expect(body.groups[0].projects[0].tasks.map(t => t.taskId)).toEqual(['tc-task-ops-1']);

    const { stdout } = await runTodayText(NOW);
    expect(stdout).not.toContain('Goal:');
    expect(stdout).toContain('Project: 運用 (in-progress)');
    expect(stdout).toContain('Project: (no project)');
    expect(await sandbox.files()).toEqual(beforeFiles);
  });

  it('returns exit 0 with goals-folder-missing warning when goal feature is on but goalsFolder does not exist', async () => {
    await sandbox.writeJson('.obsidian/plugins/taskchute-plus/data.json', {
      useOrderBasedSort: true,
      slotKeys: {},
      locationMode: 'vaultRoot',
      goalFeatureEnabled: true,
      goalsFolder: 'TaskChute/MissingGoals',
    });

    const { exitCode, body } = await runTodayJson(NOW);

    expect(exitCode).toBeUndefined();
    expect(body.success).toBe(true);
    expect(body.goalFeature).toBe('on');
    expect(body.warnings).toEqual([
      expect.objectContaining({ code: 'goals-folder-missing', path: 'TaskChute/MissingGoals' }),
    ]);
  });

  it('warns in one line on stderr and sets the lastRun of each task to null when the AI logs path cannot be read as a folder', async () => {
    await enableGoals();
    for (const [name, taskId] of [['AI巡回', 'tc-task-ai-perm'], ['AI点検', 'tc-task-ai-perm-2']]) {
      await sandbox.write(`TaskChute/Task/${name}.md`, [
        '---',
        `taskId: ${taskId}`,
        `title: ${name}`,
        `target_date: ${TODAY}`,
        'scheduled_time: "10:00"',
        'ai_task: true',
        'tags:',
        '  - task',
        '---',
        '',
      ].join('\n'));
    }
    // A regular file where TaskChute/AI/Logs folder should be triggers ENOTDIR in AiRunLogService.latestEntry
    await sandbox.write('TaskChute/AI/Logs', 'not a folder');
    const errorSpy = jest.mocked(console.error);
    errorSpy.mockClear();
    const { exitCode, body } = await runTodayJson(NOW);

    expect(exitCode).toBeUndefined();
    expect(body.success).toBe(true);
    expect(body.scheduledAiTasks.map((task: { lastRun: unknown }) => task.lastRun)).toEqual([null, null]);
    expect(errorSpy.mock.calls).toEqual([[expect.stringMatching(/^Warning: cannot read the AI run logs in [^\n]*$/)]]);
  });

  it('deduplicates scheduled AI tasks that share the same taskId across duplicate note files', async () => {
    await enableGoals();
    await sandbox.write('TaskChute/Task/AI重複A.md', [
      '---',
      'taskId: tc-task-ai-dup-1',
      'title: AI 重複タスク A',
      `target_date: ${TODAY}`,
      'scheduled_time: "10:00"',
      'ai_task: true',
      'tags:',
      '  - task',
      '---',
      '',
    ].join('\n'));
    await sandbox.write('TaskChute/Task/AI重複B.md', [
      '---',
      'taskId: tc-task-ai-dup-1',
      'title: AI 重複タスク B',
      `target_date: ${TODAY}`,
      'scheduled_time: "10:00"',
      'ai_task: true',
      'tags:',
      '  - task',
      '---',
      '',
    ].join('\n'));

    const { exitCode, body } = await runTodayJson(NOW);

    expect(exitCode).toBeUndefined();
    expect(body.success).toBe(true);
    expect(body.scheduledAiTasks).toHaveLength(1);
    expect(body.scheduledAiTasks[0].taskId).toBe('tc-task-ai-dup-1');
  });
});
