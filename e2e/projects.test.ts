import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Sandbox } from './tco';

interface GoalRef {
  path: string;
  name: string;
}

interface ProjectItem {
  path: string;
  name: string;
  status: string;
  goal: GoalRef | null;
  hasInstructions: boolean;
  taskCount: number;
  linkValue: string;
}

interface Warning {
  code: string;
  path: string;
  message: string;
}

interface ProjectListBody {
  success: boolean;
  projectsFolder: string;
  projects: ProjectItem[];
  warnings: Warning[];
}

interface ProjectShowBody {
  success: boolean;
  project: ProjectItem & { frontmatter: Record<string, unknown> };
  body: string;
  goal: GoalRef | null;
  ancestors: GoalRef[];
  tasks: Array<{ taskId: string | null; path: string; name: string }>;
  instructions: { path: string; body: string } | null;
  memory: { path: string; body: string } | null;
  warnings: Warning[];
}

describe('tco project list / show（LEV-466）', () => {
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

  /** Every file under the sandbox (vault and HOME) with its content and mtime. */
  function snapshot(): Record<string, string> {
    return Object.fromEntries((readdirSync(sandbox.root, { recursive: true }) as string[])
      .filter(path => statSync(join(sandbox.root, path)).isFile())
      .map(path => [path, `${statSync(join(sandbox.root, path)).mtimeMs} ${readFileSync(join(sandbox.root, path), 'utf8')}`]));
  }

  /**
   * The fixture vault (older singular Task/Log folders, no projectsFolder) plus
   * projects in the default TaskChute/Projects: an AI room, a legacy
   * instructions note, none, and a room that was deleted.
   */
  function writeProjects(): void {
    writeVaultFile('.obsidian/plugins/taskchute-plus/data.json', JSON.stringify({
      useOrderBasedSort: true,
      slotKeys: {},
      locationMode: 'vaultRoot',
      goalFeatureEnabled: true,
      goalsFolder: 'TaskChute/Goals',
    }, null, 2));
    writeVaultFile('TaskChute/Goals/Goal - 講座で見せる.md', '---\nstatus: in-progress\n---\n## 目的\n');
    writeVaultFile('TaskChute/Goals/Goal - tco を配る.md', '---\nparent_goal: "[[Goal - 講座で見せる]]"\n---\n');

    writeVaultFile('TaskChute/Projects/Project - 配布.md', [
      '---',
      'status: in-progress',
      'goal: "[[Goal - tco を配る]]"',
      'ai_instructions: "[[TaskChute/AI/Projects/Project - 配布/AGENTS]]"',
      '---',
      '# 配布',
      '',
      '## ログ',
      '',
    ].join('\n'));
    writeVaultFile('TaskChute/AI/Projects/Project - 配布/AGENTS.md', '日本語で答える。\n\nnpm に出す前に必ず聞く。\n');
    writeVaultFile('TaskChute/AI/Projects/Project - 配布/CLAUDE.md', '@AGENTS.md\n');
    writeVaultFile('TaskChute/AI/Projects/Project - 配布/MEMORY.md', '- 配る前に README を読み直す\n');

    writeVaultFile('TaskChute/Projects/Sub/Project - 旧形.md', '---\ntitle: 古い形の指示\nai_instructions: "[[Project - 旧形 の指示]]"\n---\n');
    writeVaultFile(
      'TaskChute/Projects/Sub/Project - 旧形 の指示.md',
      '---\ntaskchute_kind: project-instructions\nproject: "[[Project - 旧形]]"\n---\n\n古い指示の本文\n',
    );

    writeVaultFile('TaskChute/Projects/Project - 指示なし.md', '---\nstatus: done\n---\n');
    writeVaultFile('TaskChute/Projects/Project - 部屋が消えた.md', '---\nai_instructions: "[[TaskChute/AI/Projects/Project - 部屋が消えた/AGENTS]]"\n---\n');

    writeVaultFile('TaskChute/Task/配布の準備.md', '---\ntaskId: tc-task-e2e-p1\nproject: "[[Project - 配布]]"\ntags:\n  - task\n---\n');
    writeVaultFile('TaskChute/Task/README を書く.md', [
      '---',
      'taskId: tc-task-e2e-p2',
      'title: README を直す',
      'project_path: TaskChute/Projects/Project - 配布.md',
      'goal_order: 1',
      'tags:',
      '  - task',
      '---',
      '',
    ].join('\n'));
  }

  it('list：既定のフォルダのプロジェクトを、状態・ゴール・指示の有無・タスク数・リンクの値つきで返す（読むだけ）', () => {
    writeProjects();
    const before = snapshot();

    const list = sandbox.json<ProjectListBody>('project', 'list');
    expect(list.status).toBe(0);
    expect(list.body).toEqual({
      success: true,
      projectsFolder: 'TaskChute/Projects',
      projects: [
        {
          path: 'TaskChute/Projects/Sub/Project - 旧形.md',
          name: '古い形の指示',
          status: 'todo',
          goal: null,
          hasInstructions: true,
          taskCount: 0,
          linkValue: '[[Project - 旧形]]',
        },
        {
          path: 'TaskChute/Projects/Project - 指示なし.md',
          name: '指示なし',
          status: 'done',
          goal: null,
          hasInstructions: false,
          taskCount: 0,
          linkValue: '[[Project - 指示なし]]',
        },
        {
          path: 'TaskChute/Projects/Project - 配布.md',
          name: '配布',
          status: 'in-progress',
          goal: { path: 'TaskChute/Goals/Goal - tco を配る.md', name: 'tco を配る' },
          hasInstructions: true,
          taskCount: 2,
          linkValue: '[[Project - 配布]]',
        },
        {
          path: 'TaskChute/Projects/Project - 部屋が消えた.md',
          name: '部屋が消えた',
          status: 'todo',
          goal: null,
          hasInstructions: false,
          taskCount: 0,
          linkValue: '[[Project - 部屋が消えた]]',
        },
      ],
      warnings: [{
        code: 'instructions-not-found',
        path: 'TaskChute/Projects/Project - 部屋が消えた.md',
        message: 'ai_instructions "TaskChute/AI/Projects/Project - 部屋が消えた/AGENTS" was not found; the project has no AI instructions',
      }],
    });

    const done = sandbox.json<ProjectListBody>('project', 'list', '--status', 'done');
    expect(done.status).toBe(0);
    expect(done.body.projects.map(p => p.name)).toEqual(['指示なし']);
    expect(done.body.warnings).toEqual([]);

    const human = sandbox.run('project', 'list');
    expect(human.status).toBe(0);
    expect(human.stdout).toContain('Projects in TaskChute/Projects (4 projects):');
    expect(human.stdout).toContain('配布  [[Project - 配布]]');
    expect(human.stdout).toContain('[instructions-not-found] TaskChute/Projects/Project - 部屋が消えた.md');

    const readonly = sandbox.runWithEnv({ TCO_READONLY: '1' }, 'project', 'list', '--json');
    expect(readonly.status).toBe(0);
    expect(snapshot()).toEqual(before);
    expect(readdirSync(sandbox.home)).toEqual([]);
  });

  it('show：frontmatter・本文・ゴールと上の道筋・つながるタスク・AI への指示を返す（パス・ノート名・表示名・リンクのどれでも）', () => {
    writeProjects();
    const before = snapshot();

    const show = sandbox.json<ProjectShowBody>('project', 'show', '配布');
    expect(show.status).toBe(0);
    expect(show.body).toEqual({
      success: true,
      project: {
        path: 'TaskChute/Projects/Project - 配布.md',
        name: '配布',
        status: 'in-progress',
        goal: { path: 'TaskChute/Goals/Goal - tco を配る.md', name: 'tco を配る' },
        hasInstructions: true,
        taskCount: 2,
        linkValue: '[[Project - 配布]]',
        frontmatter: {
          status: 'in-progress',
          goal: '[[Goal - tco を配る]]',
          ai_instructions: '[[TaskChute/AI/Projects/Project - 配布/AGENTS]]',
        },
      },
      body: '# 配布\n\n## ログ\n',
      goal: { path: 'TaskChute/Goals/Goal - tco を配る.md', name: 'tco を配る' },
      ancestors: [{ path: 'TaskChute/Goals/Goal - 講座で見せる.md', name: '講座で見せる' }],
      tasks: [
        { taskId: 'tc-task-e2e-p2', path: 'TaskChute/Task/README を書く.md', name: 'README を直す' },
        { taskId: 'tc-task-e2e-p1', path: 'TaskChute/Task/配布の準備.md', name: '配布の準備' },
      ],
      instructions: {
        path: 'TaskChute/AI/Projects/Project - 配布/AGENTS.md',
        body: '日本語で答える。\n\nnpm に出す前に必ず聞く。',
      },
      memory: { path: 'TaskChute/AI/Projects/Project - 配布/MEMORY.md', body: '- 配る前に README を読み直す' },
      warnings: [],
    });

    for (const query of ['TaskChute/Projects/Project - 配布.md', 'TaskChute/Projects/Project - 配布', 'Project - 配布', 'project - 配布']) {
      const again = sandbox.json<ProjectShowBody>('project', 'show', query);
      expect(again.status).toBe(0);
      expect(again.body.project.path).toBe('TaskChute/Projects/Project - 配布.md');
    }

    const legacy = sandbox.json<ProjectShowBody>('project', 'show', '古い形の指示');
    expect(legacy.status).toBe(0);
    expect(legacy.body.instructions).toEqual({ path: 'TaskChute/Projects/Sub/Project - 旧形 の指示.md', body: '古い指示の本文' });
    expect(legacy.body.memory).toBeNull();

    const none = sandbox.json<ProjectShowBody>('project', 'show', '指示なし');
    expect(none.status).toBe(0);
    expect(none.body.instructions).toBeNull();
    expect(none.body.memory).toBeNull();
    expect(none.body.goal).toBeNull();
    expect(none.body.ancestors).toEqual([]);

    const gone = sandbox.json<ProjectShowBody>('project', 'show', '部屋が消えた');
    expect(gone.status).toBe(0);
    expect(gone.body.instructions).toBeNull();
    expect(gone.body.memory).toBeNull();
    expect(gone.body.warnings.map(w => w.code)).toEqual(['instructions-not-found']);

    const human = sandbox.run('project', 'show', '配布');
    expect(human.status).toBe(0);
    expect(human.stdout).toContain('  goal    講座で見せる > tco を配る (TaskChute/Goals/Goal - tco を配る.md)');
    expect(human.stdout).toContain('  - README を直す  tc-task-e2e-p2');
    expect(human.stdout).toContain('AI instructions (TaskChute/AI/Projects/Project - 配布/AGENTS.md):\n  日本語で答える。');
    expect(human.stdout).toContain('\n\nMemory (TaskChute/AI/Projects/Project - 配布/MEMORY.md):\n  - 配る前に README を読み直す\n\nBody:\n');
    expect(sandbox.run('project', 'show', '指示なし').stdout).toContain('\n\nMemory: none\n\nBody:\n');

    expect(snapshot()).toEqual(before);
    expect(readdirSync(sandbox.home)).toEqual([]);
  });

  it('show：2 件以上合うときは exit 1 で候補を出し、無いときも exit 1', () => {
    writeProjects();
    writeVaultFile('TaskChute/Projects/別件/配布.md', '---\nstatus: todo\n---\n');

    const ambiguous = sandbox.json<{ success: boolean; error: string; candidates: GoalRef[] }>('project', 'show', '配布');
    expect(ambiguous.status).toBe(1);
    expect(ambiguous.body).toEqual({
      success: false,
      error: '"配布" matches 2 projects; pass one of their paths: TaskChute/Projects/Project - 配布.md, TaskChute/Projects/別件/配布.md',
      code: 'ambiguous',
      candidates: [
        { path: 'TaskChute/Projects/Project - 配布.md', name: '配布' },
        { path: 'TaskChute/Projects/別件/配布.md', name: '配布' },
      ],
    });

    const byPath = sandbox.json<ProjectShowBody>('project', 'show', 'TaskChute/Projects/別件/配布');
    expect(byPath.status).toBe(0);
    expect(byPath.body.project.linkValue).toBe('[[配布]]');

    writeVaultFile('Notes/配布.md', '# 同じ名前の別のノート\n');
    const sameName = sandbox.json<ProjectShowBody>('project', 'show', 'TaskChute/Projects/別件/配布');
    expect(sameName.body.project.linkValue).toBe('[[TaskChute/Projects/別件/配布]]');

    const missing = sandbox.json<{ success: boolean; error: string }>('project', 'show', '無いプロジェクト');
    expect(missing.status).toBe(1);
    expect(missing.body).toEqual({ success: false, error: 'Project not found: "無いプロジェクト"', code: 'not_found' });

    const human = sandbox.run('project', 'show', '配布');
    expect(human.status).toBe(1);
    expect(human.stderr).toContain('Error: "配布" matches 2 projects');
  });

  it('プロジェクトのフォルダが無い Vault では空の一覧と warnings で exit 0', () => {
    const list = sandbox.json<ProjectListBody>('project', 'list');
    expect(list.status).toBe(0);
    expect(list.body).toEqual({
      success: true,
      projectsFolder: 'TaskChute/Projects',
      projects: [],
      warnings: [{
        code: 'projects-folder-missing',
        path: 'TaskChute/Projects',
        message: 'Projects folder "TaskChute/Projects" does not exist',
      }],
    });

    const res = sandbox.json<{ success: boolean; error: string }>('project');
    expect(res.status).toBe(1);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toContain('list');
    expect(res.body.error).toContain('show');
  });
});
