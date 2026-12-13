import fs from 'node:fs';
import { dirname, join } from 'node:path';
import { createProgram, runCli } from '../../src/cli';
import { ExecutionSandbox } from './execution-sandbox';
import { itWithPosixPermissions } from '../permissions';

interface TalkJsonBody {
  success: boolean;
  prompt?: string;
  target?: { kind: 'goal' | 'project'; path: string; name: string };
  mode?: 'brainstorm' | 'advance';
  warnings?: Array<{ code: string; path: string; message: string }>;
  error?: string;
  code?: string;
  candidates?: Array<{ path: string; name: string }>;
}

describe('tco goal talk / project talk (LEV-472)', () => {
  const sandbox = new ExecutionSandbox();

  beforeEach(async () => {
    await sandbox.setUp();
    await sandbox.writeJson('.obsidian/plugins/taskchute-plus/data.json', {
      locationMode: 'vaultRoot',
      goalFeatureEnabled: true,
      goalsFolder: 'TaskChute/Goals',
    });
  });

  afterEach(async () => {
    delete process.env.TCO_READONLY;
    await sandbox.tearDown();
  });

  async function runJson(...args: string[]): Promise<{ exitCode: number | undefined; body: TalkJsonBody }> {
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);
    log.mockClear();
    exit.mockClear();
    await runCli(['node', 'tco', ...args, '--vault', sandbox.vault, '--json']);
    const printed = log.mock.calls.at(-1)?.[0] as string | undefined;
    return {
      exitCode: (exit.mock.calls[0] as [number] | undefined)?.[0],
      body: printed ? JSON.parse(printed) as TalkJsonBody : { success: false },
    };
  }

  async function runHuman(...args: string[]): Promise<{
    exitCode: number | undefined;
    stdout: string;
    stderr: string;
  }> {
    const log = jest.mocked(console.log);
    const err = jest.mocked(console.error);
    const exit = jest.mocked(process.exit);
    log.mockClear();
    err.mockClear();
    exit.mockClear();
    await runCli(['node', 'tco', ...args, '--vault', sandbox.vault]);
    return {
      exitCode: (exit.mock.calls[0] as [number] | undefined)?.[0],
      stdout: log.mock.calls.map(c => String(c[0])).join('\n'),
      stderr: err.mock.calls.map(c => String(c[0])).join('\n'),
    };
  }

  async function writeNote(relPath: string, content: string): Promise<void> {
    const abs = sandbox.path(relPath);
    fs.mkdirSync(dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }

  async function seedHierarchy(): Promise<void> {
    await writeNote('TaskChute/Goals/Goal - 最上位.md', '---\nstatus: in-progress\n---\n## 目的\n最上位の目的\n');
    await writeNote('TaskChute/Goals/Goal - 事業を育てる.md', '---\nparent_goal: "[[Goal - 最上位]]"\nstatus: in-progress\n---\n## 目的\n続ける\n\n## 達成ライン\n月 10 件\n');
    await writeNote('TaskChute/Goals/Goal - 講座を出す.md', '---\nparent_goal: "[[Goal - 事業を育てる]]"\nstatus: in-progress\n---\n## 目的\n教える\n\n## 達成ライン\n12 月に公開\n');
    await writeNote('TaskChute/Goals/Goal - 集客する.md', '---\nparent_goal: "[[Goal - 講座を出す]]"\nstatus: todo\n---\n## 目的\n申込を集める\n\n## 達成ライン\n30 人\n');

    await writeNote('TaskChute/Projects/Project - 告知と集客.md', [
      '---',
      'title: 告知と集客（表示名）',
      'status: in-progress',
      'goal: "[[Goal - 集客する]]"',
      'ai_instructions: "[[TaskChute/AI/Projects/Project - 告知と集客/AGENTS]]"',
      '---',
      '',
    ].join('\n'));
    // Empty AGENTS.md must still produce instructionsPath (plugin ProjectInstructionsStore.findNote parity).
    await writeNote('TaskChute/AI/Projects/Project - 告知と集客/AGENTS.md', '');

    await writeNote('TaskChute/Task/LP 見出し.md', '---\ntaskId: tc-task-t1\nproject: "[[Project - 告知と集客]]"\ngoal_order: 1\ntags:\n  - task\n---\n');
    await writeNote('TaskChute/Task/子タスク.md', '---\ntaskId: tc-task-t2\ntitle: サブタスク表示名\nproject: "[[Project - 告知と集客]]"\nparent_task: "[[LP 見出し]]"\ngoal_order: 2\ntags:\n  - task\n---\n');
    await writeNote('TaskChute/Task/メール作成.md', '---\ntaskId: tc-task-t3\nproject_path: TaskChute/Projects/Project - 告知と集客.md\ntags:\n  - task\n---\n');
  }

  describe('tco goal talk', () => {
    it('defaults to brainstorm, builds 3-level subject=goal path, uses basename in prompt and display name in target', async () => {
      await seedHierarchy();

      const res = await runJson('goal', 'talk', '集客する');

      expect(res.exitCode).toBeUndefined();
      expect(res.body.success).toBe(true);
      expect(res.body.mode).toBe('brainstorm');
      expect(res.body.target).toEqual({
        kind: 'goal',
        path: 'TaskChute/Goals/Goal - 集客する.md',
        name: '集客する',
      });
      expect(res.body.warnings).toEqual([]);
      expect(res.body.prompt).toContain('取り組むゴールは下のいちばん最後のものです。');
      expect(res.body.prompt).not.toContain('## 1. 最上位');
      expect(res.body.prompt).toContain('## 1. 事業を育てる');
      expect(res.body.prompt).toContain('## 2. 講座を出す');
      expect(res.body.prompt).toContain('## 3. 集客する');
      expect(res.body.prompt).toContain('TaskChute のゴール「Goal - 集客する」について壁打ちしてください。');
      expect(res.body.prompt).toContain(`ノート：${sandbox.path('TaskChute/Goals/Goal - 集客する.md')}`);
    });

    it('supports --mode advance and lookup by path or note name', async () => {
      await seedHierarchy();

      const byPath = await runJson('goal', 'talk', 'TaskChute/Goals/Goal - 講座を出す.md', '--mode', 'advance');
      const byNote = await runJson('goal', 'talk', 'Goal - 講座を出す', '--mode', 'advance');

      expect(byPath.exitCode).toBeUndefined();
      expect(byPath.body.mode).toBe('advance');
      expect(byPath.body.prompt).toContain('TaskChute のゴール「Goal - 講座を出す」を進めてください。');
      expect(byNote.body).toEqual(byPath.body);
    });

    it('prints only prompt to stdout in human mode and warning count to stderr when warnings exist', async () => {
      await writeNote('TaskChute/Goals/Goal - 迷子.md', '---\nparent_goal: "[[Goal - 存在しない]]"\n---\n');

      const jsonRes = await runJson('goal', 'talk', '迷子');
      const human = await runHuman('goal', 'talk', '迷子');

      expect(human.exitCode).toBeUndefined();
      expect(human.stdout).toBe(jsonRes.body.prompt);
      expect(human.stderr).toContain('1 warning(s)');
      expect(jsonRes.body.warnings?.map(w => w.code)).toEqual(['parent-not-found']);
    });

    it('rejects invalid --mode, empty query, goal feature off, missing goal, and ambiguous goals', async () => {
      await writeNote('TaskChute/Goals/Goal - 同名.md', '---\nstatus: todo\n---\n');
      await writeNote('TaskChute/Goals/Sub/Goal - 同名.md', '---\nstatus: todo\n---\n');

      const badMode = await runJson('goal', 'talk', '同名', '--mode', 'invalid');
      expect(badMode.exitCode).toBe(1);
      expect(badMode.body.code).toBe('invalid_argument');

      const emptyQuery = await runJson('goal', 'talk', '   ');
      expect(emptyQuery.exitCode).toBe(1);
      expect(emptyQuery.body.code).toBe('invalid_argument');

      const missing = await runJson('goal', 'talk', '存在しないゴール');
      expect(missing.exitCode).toBe(1);
      expect(missing.body.code).toBe('not_found');

      const ambiguous = await runJson('goal', 'talk', '同名');
      expect(ambiguous.exitCode).toBe(1);
      expect(ambiguous.body.code).toBe('ambiguous');
      expect(ambiguous.body.candidates).toHaveLength(2);

      await sandbox.writeJson('.obsidian/plugins/taskchute-plus/data.json', {
        locationMode: 'vaultRoot',
        goalFeatureEnabled: false,
      });
      const off = await runJson('goal', 'talk', '同名');
      expect(off.exitCode).toBe(1);
      expect(off.body.code).toBe('goal_feature_off');
    });

    it('ignores YAML 1.1 merge keys and malformed --- delimiters when resolving parent_goal', async () => {
      await writeNote('TaskChute/Goals/Goal - 偽親.md', '---\nstatus: todo\n---\n');
      await writeNote('TaskChute/Goals/Goal - マージ.md', [
        '---',
        'base: &base',
        '  parent_goal: "[[Goal - 偽親]]"',
        '<<: *base',
        'status: todo',
        '---',
        '## 目的',
        '検証',
      ].join('\n'));
      await writeNote('TaskChute/Goals/Goal - 不正区切り.md', '---\nparent_goal: "[[Goal - 偽親]]"\n--- \n## 目的\n検証\n');

      const merged = await runJson('goal', 'talk', 'マージ');
      expect(merged.exitCode).toBeUndefined();
      expect(merged.body.prompt).not.toContain('偽親');
      expect(merged.body.warnings).toEqual([]);

      const badDelim = await runJson('goal', 'talk', '不正区切り');
      expect(badDelim.exitCode).toBeUndefined();
      expect(badDelim.body.prompt).not.toContain('偽親');
      expect(badDelim.body.warnings).toEqual([]);
    });

    it('adds unresolvable link note when goal filename has #', async () => {
      await writeNote('TaskChute/Goals/Goal - C# 学習.md', '---\nstatus: todo\n---\n');

      const res = await runJson('goal', 'talk', 'C# 学習');
      expect(res.exitCode).toBeUndefined();
      expect(res.body.prompt).toContain('※ このゴール名は [[リンク]] で参照できない文字を含むため');
    });

    itWithPosixPermissions('resolves goals inside a symlinked goalsFolder', async () => {
      await writeNote('SharedGoals/Goal - 親.md', '---\nstatus: todo\n---\n## 目的\n共有親\n');
      await writeNote('SharedGoals/Goal - 子.md', '---\nparent_goal: "[[Goal - 親]]"\n---\n## 目的\n共有子\n');
      fs.mkdirSync(sandbox.path('TaskChute'), { recursive: true });
      fs.symlinkSync(sandbox.path('SharedGoals'), sandbox.path('TaskChute/Goals'));

      const res = await runJson('goal', 'talk', '子');
      expect(res.exitCode).toBeUndefined();
      expect(res.body.prompt).toContain('## 1. 親');
      expect(res.body.prompt).toContain('## 2. 子');
    });
  });

  describe('tco project talk', () => {
    it('includes empty AGENTS.md path, goal path, basename in prompt, display name in target, and sorted existing tasks including subtasks', async () => {
      await seedHierarchy();

      const brainstorm = await runJson('project', 'talk', '告知と集客（表示名）');
      expect(brainstorm.exitCode).toBeUndefined();
      expect(brainstorm.body.mode).toBe('brainstorm');
      expect(brainstorm.body.target).toEqual({
        kind: 'project',
        path: 'TaskChute/Projects/Project - 告知と集客.md',
        name: '告知と集客（表示名）',
      });
      expect(brainstorm.body.warnings).toEqual([]);
      expect(brainstorm.body.prompt).toContain('取り組むゴールは下のいちばん最後のものです。');
      expect(brainstorm.body.prompt).toContain('TaskChute のプロジェクト「Project - 告知と集客」について壁打ちしてください。');
      expect(brainstorm.body.prompt).toContain(`このプロジェクトの AI への指示：${sandbox.path('TaskChute/AI/Projects/Project - 告知と集客/AGENTS.md')}`);
      expect(brainstorm.body.prompt).toContain('ゴール：Goal - 集客する（道筋は上にあります）');
      expect(brainstorm.body.prompt).toContain([
        'このプロジェクトにある今のタスク：',
        '  - LP 見出し',
        '  - サブタスク表示名',
        '  - メール作成',
      ].join('\n'));

      const advance = await runJson('project', 'talk', 'Project - 告知と集客', '--mode', 'advance');
      expect(advance.exitCode).toBeUndefined();
      expect(advance.body.mode).toBe('advance');
      expect(advance.body.prompt).toContain('TaskChute のプロジェクト「Project - 告知と集客」を進めてください。');
      expect(advance.body.prompt).not.toContain('tco project edit');
    });

    it('succeeds when goal feature is off or project has no goal, omitting goal path and goal line', async () => {
      await sandbox.writeJson('.obsidian/plugins/taskchute-plus/data.json', {
        locationMode: 'vaultRoot',
        goalFeatureEnabled: false,
      });
      await writeNote('TaskChute/Projects/Project - 単独.md', '---\nstatus: todo\ngoal: "[[Goal - 講座を出す]]"\n---\n');
      await writeNote('TaskChute/Task/単独タスク.md', '---\ntaskId: tc-task-solo\nproject: "[[Project - 単独]]"\ntags:\n  - task\n---\n');

      const res = await runJson('project', 'talk', '単独', '--mode', 'advance');
      expect(res.exitCode).toBeUndefined();
      expect(res.body.success).toBe(true);
      expect(res.body.warnings).toEqual([]);
      expect(res.body.prompt).not.toContain('# ゴールの道筋');
      expect(res.body.prompt).not.toContain('ゴール：');
      expect(res.body.prompt).toContain('  - 単独タスク');
    });

    it('rejects invalid --mode, empty query, missing project, and ambiguous projects', async () => {
      await writeNote('TaskChute/Projects/Project - 重複.md', '---\nstatus: todo\n---\n');
      await writeNote('TaskChute/Projects/Sub/Project - 重複.md', '---\nstatus: todo\n---\n');

      expect((await runJson('project', 'talk', '重複', '--mode', 'nope')).body.code).toBe('invalid_argument');
      expect((await runJson('project', 'talk', '  ')).body.code).toBe('invalid_argument');
      expect((await runJson('project', 'talk', '不明')).body.code).toBe('not_found');

      const amb = await runJson('project', 'talk', '重複');
      expect(amb.exitCode).toBe(1);
      expect(amb.body.code).toBe('ambiguous');
      expect(amb.body.candidates).toHaveLength(2);
    });

    it('ignores YAML 1.1 merge keys and malformed --- delimiters in project and task notes', async () => {
      await seedHierarchy();
      await writeNote('TaskChute/Projects/Project - 偽リンク.md', [
        '---',
        'base: &base',
        '  goal: "[[Goal - 集客する]]"',
        '  ai_instructions: "[[TaskChute/AI/Projects/Project - 告知と集客/AGENTS]]"',
        '<<: *base',
        'status: todo',
        '---',
      ].join('\n'));
      await writeNote('TaskChute/Task/偽マージタスク.md', [
        '---',
        'base: &base',
        '  project: "[[Project - 偽リンク]]"',
        '<<: *base',
        'taskId: tc-task-fake-1',
        '---',
      ].join('\n'));
      await writeNote('TaskChute/Task/偽区切りタスク.md', '---\nproject: "[[Project - 偽リンク]]"\ntaskId: tc-task-fake-2\n--- \n');

      const res = await runJson('project', 'talk', '偽リンク');
      expect(res.exitCode).toBeUndefined();
      expect(res.body.prompt).not.toContain('# ゴールの道筋');
      expect(res.body.prompt).not.toContain('このプロジェクトの AI への指示：');
      expect(res.body.prompt).not.toContain('このプロジェクトにある今のタスク：');
    });

    itWithPosixPermissions('resolves projects and tasks inside symlinked folders', async () => {
      await writeNote('ExternalProjects/Project - Sym.md', '---\nstatus: todo\n---\n');
      await writeNote('ExternalTasks/SymTask.md', '---\ntaskId: tc-task-sym\nproject: "[[Project - Sym]]"\ntags:\n  - task\n---\n');
      await sandbox.writeJson('.obsidian/plugins/taskchute-plus/data.json', {
        locationMode: 'vaultRoot',
        goalFeatureEnabled: false,
        projectsFolder: 'LinkedProjects',
      });
      fs.symlinkSync(sandbox.path('ExternalProjects'), sandbox.path('LinkedProjects'));
      fs.rmSync(sandbox.path('TaskChute/Task'), { recursive: true, force: true });
      fs.symlinkSync(sandbox.path('ExternalTasks'), sandbox.path('TaskChute/Task'));

      const res = await runJson('project', 'talk', 'Sym');
      expect(res.exitCode).toBeUndefined();
      expect(res.body.prompt).toContain('  - SymTask');
    });
  });

  describe('Commander instance reuse (--mode does not leak across parseAsync calls)', () => {
    it('resets --mode back to brainstorm on a reused createProgram() instance for both goal talk and project talk', async () => {
      await seedHierarchy();
      const program = createProgram();
      const log = jest.mocked(console.log);

      const parse = async (args: string[]): Promise<TalkJsonBody> => {
        log.mockClear();
        await program.parseAsync(['node', 'tco', ...args, '--vault', sandbox.vault, '--json']);
        return JSON.parse(log.mock.calls.at(-1)?.[0] as string) as TalkJsonBody;
      };

      expect((await parse(['goal', 'talk', '集客する', '--mode', 'advance'])).mode).toBe('advance');
      expect((await parse(['goal', 'talk', '集客する'])).mode).toBe('brainstorm');

      expect((await parse(['project', 'talk', 'Project - 告知と集客', '--mode', 'advance'])).mode).toBe('advance');
      expect((await parse(['project', 'talk', 'Project - 告知と集客'])).mode).toBe('brainstorm');
    });
  });

  it('ignores --dry-run and runs under TCO_READONLY=1 without touching disk', async () => {
    await seedHierarchy();
    const plainGoal = await runJson('goal', 'talk', '集客する');
    const dryGoal = await runJson('goal', 'talk', '集客する', '--dry-run');
    const plainProject = await runJson('project', 'talk', 'Project - 告知と集客');
    const dryProject = await runJson('project', 'talk', 'Project - 告知と集客', '--dry-run');
    process.env.TCO_READONLY = '1';
    const roGoal = await runJson('goal', 'talk', '集客する');
    const roProject = await runJson('project', 'talk', 'Project - 告知と集客');

    expect(dryGoal.body).toEqual(plainGoal.body);
    expect(roGoal.body).toEqual(plainGoal.body);
    expect(dryProject.body).toEqual(plainProject.body);
    expect(roProject.body).toEqual(plainProject.body);
    expect(fs.existsSync(join(sandbox.home, '.tcorc'))).toBe(false);
  });
});
