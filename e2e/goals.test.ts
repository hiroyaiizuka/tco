import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Sandbox } from './tco';

interface GoalItem {
  path: string;
  name: string;
  parent: { path: string; name: string } | null;
  status: string;
  due: string | null;
  order: number | null;
  projectCount: number;
  taskCount: number;
}

interface GoalTreeNode extends GoalItem {
  children: GoalTreeNode[];
}

interface GoalWarning {
  code: string;
  path: string;
  message: string;
}

interface GoalListBody {
  success: boolean;
  goalFeature: 'on' | 'off';
  goalsFolder: string | null;
  goals: GoalItem[];
  warnings: GoalWarning[];
}

interface GoalTreeBody {
  success: boolean;
  goalFeature: 'on' | 'off';
  goalsFolder: string | null;
  goals: GoalTreeNode[];
  warnings: GoalWarning[];
}

describe('tco goal list / tree（LEV-464）', () => {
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

  function setPluginSettings(settings: Record<string, unknown>): void {
    writeVaultFile('.obsidian/plugins/taskchute-plus/data.json', JSON.stringify(settings, null, 2));
  }

  it('ゴール機能がオフのとき空の一覧と goalFeature: "off" で exit 0、Vault にも HOME にも書かない', () => {
    const list = sandbox.json<GoalListBody>('goal', 'list');
    expect(list.status).toBe(0);
    expect(list.body).toEqual({
      success: true,
      goalFeature: 'off',
      goalsFolder: null,
      goals: [],
      warnings: [],
    });

    const tree = sandbox.json<GoalTreeBody>('goal', 'tree');
    expect(tree.status).toBe(0);
    expect(tree.body).toEqual({
      success: true,
      goalFeature: 'off',
      goalsFolder: null,
      goals: [],
      warnings: [],
    });

    const human = sandbox.run('goal', 'list');
    expect(human.status).toBe(0);
    expect(human.stdout).toContain('Goal feature is off');
    expect(existsSync(join(sandbox.home, '.tcorc'))).toBe(false);
  });

  it('ゴール機能がオンでも goalsFolder が空のとき空の一覧と warnings で exit 0', () => {
    setPluginSettings({ goalFeatureEnabled: true, goalsFolder: null });

    const list = sandbox.json<GoalListBody>('goal', 'list');
    expect(list.status).toBe(0);
    expect(list.body.goalFeature).toBe('on');
    expect(list.body.goalsFolder).toBeNull();
    expect(list.body.goals).toEqual([]);
    expect(list.body.warnings).toEqual([
      expect.objectContaining({ code: 'goals-folder-unset' }),
    ]);
  });

  it('一覧・木・並び順（compareGoals）・期限・状態・プロジェクト数・効くゴールによるタスク数を返す', () => {
    setPluginSettings({
      locationMode: 'vaultRoot',
      goalFeatureEnabled: true,
      goalsFolder: 'TaskChute/Goals',
      goalTitlePrefix: 'Goal - ',
      projectsFolder: 'Projects',
    });

    // Goals (including subfolder, order, Japanese name ordering, completed->done, invalid 2/31 due)
    writeVaultFile('TaskChute/Goals/Goal - 事業成長.md', '---\nstatus: in-progress\ndue: 2026-12-31\norder: 1\n---\n');
    writeVaultFile('TaskChute/Goals/Goal - 開発基盤.md', '---\nstatus: completed\ndue: 2026-02-31\norder: 2\n---\n');
    writeVaultFile('TaskChute/Goals/Sub/Goal - 新機能公開.md', '---\nparent_goal: "[[Goal - 事業成長]]"\nstatus: todo\norder: 1\n---\n');
    writeVaultFile('TaskChute/Goals/Sub/Goal - 顧客ヒアリング.md', '---\nparent_goal: "[[Goal - 事業成長]]"\nstatus: todo\n---\n');
    writeVaultFile('TaskChute/Goals/Goal - わかば.md', '---\nstatus: todo\ngoal_order: 0\n---\n');
    writeVaultFile('TaskChute/Goals/Goal - あさひ.md', '---\nstatus: todo\n---\n');

    // Projects (including project-instructions which must be ignored)
    writeVaultFile('Projects/Project - Web刷新.md', '---\ngoal: "[[Goal - 事業成長]]"\n---\n');
    writeVaultFile('Projects/Project - Web刷新 の指示.md', '---\ntaskchute_kind: project-instructions\ngoal: "[[Goal - 事業成長]]"\n---\n');
    writeVaultFile('Projects/Project - CI高速化.md', '---\ngoal: "[[Goal - 開発基盤]]"\n---\n');

    // Tasks in TaskChute/Task (fixture vault's task folder)
    writeVaultFile('TaskChute/Task/t-direct.md', '---\ntaskId: tc-task-g1\ngoal: "[[Goal - 新機能公開]]"\n---\n');
    writeVaultFile('TaskChute/Task/t-inherited.md', '---\ntaskId: tc-task-g2\nproject: "[[Project - Web刷新]]"\n---\n');
    writeVaultFile('TaskChute/Task/t-override.md', '---\ntaskId: tc-task-g3\ngoal: "[[Goal - 開発基盤]]"\nproject: "[[Project - Web刷新]]"\n---\n');
    writeVaultFile('TaskChute/Task/t-fallback.md', '---\ntaskId: tc-task-g4\ngoal: "[[Does Not Exist]]"\nproject_path: "Projects/Project - CI高速化.md"\n---\n');

    // goal list --json
    const list = sandbox.json<GoalListBody>('goal', 'list');
    expect(list.status).toBe(0);
    expect(list.body.success).toBe(true);
    expect(list.body.goalFeature).toBe('on');
    expect(list.body.goalsFolder).toBe('TaskChute/Goals');
    expect(list.body.warnings).toEqual([]);
    expect(list.body.goals).toEqual([
      {
        path: 'TaskChute/Goals/Goal - 事業成長.md',
        name: '事業成長',
        parent: null,
        status: 'in-progress',
        due: '2026-12-31',
        order: 1,
        projectCount: 1,
        taskCount: 1,
      },
      {
        path: 'TaskChute/Goals/Sub/Goal - 新機能公開.md',
        name: '新機能公開',
        parent: { path: 'TaskChute/Goals/Goal - 事業成長.md', name: '事業成長' },
        status: 'todo',
        due: null,
        order: 1,
        projectCount: 0,
        taskCount: 1,
      },
      {
        path: 'TaskChute/Goals/Goal - 開発基盤.md',
        name: '開発基盤',
        parent: null,
        status: 'done',
        due: null,
        order: 2,
        projectCount: 1,
        taskCount: 2,
      },
      {
        path: 'TaskChute/Goals/Goal - あさひ.md',
        name: 'あさひ',
        parent: null,
        status: 'todo',
        due: null,
        order: null,
        projectCount: 0,
        taskCount: 0,
      },
      {
        path: 'TaskChute/Goals/Goal - わかば.md',
        name: 'わかば',
        parent: null,
        status: 'todo',
        due: null,
        order: null,
        projectCount: 0,
        taskCount: 0,
      },
      {
        path: 'TaskChute/Goals/Sub/Goal - 顧客ヒアリング.md',
        name: '顧客ヒアリング',
        parent: { path: 'TaskChute/Goals/Goal - 事業成長.md', name: '事業成長' },
        status: 'todo',
        due: null,
        order: null,
        projectCount: 0,
        taskCount: 0,
      },
    ]);

    // goal tree --json
    const tree = sandbox.json<GoalTreeBody>('goal', 'tree');
    expect(tree.status).toBe(0);
    expect(tree.body.goals.map(g => g.name)).toEqual(['事業成長', '開発基盤', 'あさひ', 'わかば']);
    expect(tree.body.goals[0].children.map(c => c.name)).toEqual(['新機能公開', '顧客ヒアリング']);

    // goal tree human output: indented tree
    const humanTree = sandbox.run('goal', 'tree');
    expect(humanTree.status).toBe(0);
    expect(humanTree.stdout).toContain('事業成長 [in-progress, due 2026-12-31, 1 project, 1 task]');
    expect(humanTree.stdout).toContain('\n  新機能公開 [todo, 0 projects, 1 task]');
    expect(humanTree.stdout).toContain('\n  顧客ヒアリング [todo, 0 projects, 0 tasks]');

    // TCO_READONLY=1 works for read-only goal commands and leaves HOME untouched
    const readonlyTree = sandbox.runWithEnv({ TCO_READONLY: '1' }, 'goal', 'tree', '--json');
    expect(readonlyTree.status).toBe(0);
    expect(readdirSync(sandbox.home)).toEqual([]);

    // doctor includes goals check
    const doctor = sandbox.json<{ checks: Array<{ id: string; ok: boolean; message: string }> }>('doctor');
    expect(doctor.status).toBe(0);
    expect(doctor.body.checks.find(c => c.id === 'goals')).toEqual({
      id: 'goals',
      ok: true,
      message: 'goalFeatureEnabled is on; TaskChute/Goals found: 6 goal(s), 0 missing/invalid parent(s)',
    });
  });

  it('親が見つからない・フォルダ外・自己参照・循環を木の根に置き warnings と doctor に出す', () => {
    setPluginSettings({ goalFeatureEnabled: true, goalsFolder: 'Goals' });
    writeVaultFile('Notes/Outside.md', '# Outside\n');
    writeVaultFile('Goals/Goal - Missing.md', '---\nparent_goal: "[[Ghost]]"\n---\n');
    writeVaultFile('Goals/Goal - Outside.md', '---\nparent_goal: "[[Outside]]"\n---\n');
    writeVaultFile('Goals/Goal - Self.md', '---\nparent_goal: "[[Goal - Self]]"\n---\n');
    writeVaultFile('Goals/Goal - Cycle1.md', '---\nparent_goal: "[[Goal - Cycle2]]"\norder: 1\n---\n');
    writeVaultFile('Goals/Goal - Cycle2.md', '---\nparent_goal: "[[Goal - Cycle1]]"\norder: 2\n---\n');

    const tree = sandbox.json<GoalTreeBody>('goal', 'tree');
    expect(tree.status).toBe(0);
    expect(tree.body.goals.map(g => g.name)).toEqual(['Cycle1', 'Cycle2', 'Missing', 'Outside', 'Self']);
    expect(tree.body.warnings.map(w => w.code)).toEqual(expect.arrayContaining([
      'parent-not-found',
      'parent-outside-goals-folder',
      'parent-self',
      'parent-cycle',
    ]));

    const doctor = sandbox.json<{ checks: Array<{ id: string; ok: boolean; message: string }> }>('doctor');
    expect(doctor.status).toBe(0);
    expect(doctor.body.checks.find(c => c.id === 'goals')).toMatchObject({
      id: 'goals',
      ok: false,
      message: expect.stringContaining('5 goal(s), 5 missing/invalid parent(s)'),
    });
  });

  it('サブコマンド無しの tco goal --json は exit 1 で JSON エラーを返す', () => {
    const res = sandbox.json<{ success: boolean; error: string }>('goal');
    expect(res.status).toBe(1);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toContain('list');
    expect(res.body.error).toContain('tree');
  });
});
