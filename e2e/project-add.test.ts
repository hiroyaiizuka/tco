import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Sandbox, TCO_TZ } from './tco';

interface ProjectItem {
  path: string;
  name: string;
  status: string;
  goal: { path: string; name: string } | null;
  hasInstructions: boolean;
  taskCount: number;
  linkValue: string;
}

interface AddedBody {
  success: boolean;
  action: string;
  project: ProjectItem;
  template: string | null;
  warnings: unknown[];
  dryRun?: boolean;
  plannedWrites?: Array<{ op: string; path: string; bytes?: number }>;
}

interface ContextBody {
  project: { path: string } | null;
  goal: { path: string; name: string; source: 'task' | 'project' } | null;
  goalPath: Array<{ name: string; notePath: string }>;
}

const SETTINGS = '.obsidian/plugins/taskchute-plus/data.json';
const PARENT = 'TaskChute/Goals/Goal - 講座を出す.md';
const GOAL = 'TaskChute/Goals/Goal - 集客する.md';
const OTHER = 'TaskChute/Goals/Goal - 広告.md';
const INTRO = 'このタスクは、下のゴールに向けたものです。いちばん上のゴールから、このタスクのゴールまで順に並べています。作業中は常に意識し、詳しく知りたいときはゴールのノートを読んでください。';

function today(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TCO_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

describe('tco project add（LEV-471）', () => {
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

  function read(relPath: string): string {
    return readFileSync(sandbox.path(relPath), 'utf8');
  }

  /** Every file under the sandbox (vault and HOME) with its content and mtime. */
  function snapshot(): Record<string, string> {
    return Object.fromEntries((readdirSync(sandbox.root, { recursive: true }) as string[])
      .filter(path => statSync(join(sandbox.root, path)).isFile())
      .map(path => [path, `${statSync(join(sandbox.root, path)).mtimeMs} ${readFileSync(join(sandbox.root, path), 'utf8')}`]));
  }

  /** Goals on: 講座を出す > 集客する, and 広告 beside them. */
  function writeGoals(): void {
    writeVaultFile(SETTINGS, JSON.stringify({ useOrderBasedSort: true, slotKeys: {}, locationMode: 'vaultRoot', goalFeatureEnabled: true, goalsFolder: 'TaskChute/Goals' }, null, 2));
    writeVaultFile(PARENT, '---\nstatus: in-progress\n---\n## 目的\n\n受講者に tco を配る\n');
    writeVaultFile(GOAL, '---\nparent_goal: "[[Goal - 講座を出す]]"\n---\n## 目的\n\n席を埋める\n');
    writeVaultFile(OTHER, '---\nstatus: todo\n---\n');
  }

  function addTask(name: string, ...args: string[]): string {
    const { status, body } = sandbox.json<{ taskId: string }>('add', name, '--date', today(), ...args);
    expect(status).toBe(0);
    return body.taskId;
  }

  it('makes a project under an existing goal; a task linked by linkValue takes the goal into its context and prompt', () => {
    writeGoals();

    const { status, body } = sandbox.json<AddedBody>('project', 'add', '集客 LP', '--goal', '集客する', '--status', 'in-progress');

    expect(status).toBe(0);
    expect(body).toEqual({
      success: true,
      action: 'project-add',
      project: {
        path: 'TaskChute/Projects/Project - 集客 LP.md',
        name: '集客 LP',
        status: 'in-progress',
        goal: { path: GOAL, name: '集客する' },
        hasInstructions: false,
        taskCount: 0,
        linkValue: '[[Project - 集客 LP]]',
      },
      template: null,
      warnings: [],
    });
    expect(read(body.project.path)).toBe(`---\nstatus: in-progress\nstart: ${today()}\ngoal: "[[Goal - 集客する]]"\n---\n`);

    const carried = addTask('LP の文を書く');
    const own = addTask('広告を出す', '--goal', '広告');
    expect(sandbox.json<{ changed: string[] }>('edit', carried, '--project', body.project.linkValue).body.changed).toEqual(['project']);
    expect(sandbox.json<{ changed: string[] }>('edit', own, '--project', body.project.linkValue).body.changed).toEqual(['project']);

    const shown = sandbox.json<{ project: ProjectItem; tasks: Array<{ taskId: string }> }>('project', 'show', body.project.path).body;
    expect(shown.project.taskCount).toBe(2);
    expect(shown.tasks.map(task => task.taskId).sort()).toEqual([carried, own].sort());

    const context = sandbox.json<ContextBody>('context', carried).body;
    expect(context.project?.path).toBe(body.project.path);
    expect(context.goal).toEqual({ path: GOAL, name: '集客する', source: 'project' });
    expect(context.goalPath.map(goal => goal.notePath)).toEqual([PARENT, GOAL]);
    const prompt = sandbox.run('context', carried, '--format', 'prompt');
    expect(prompt.status).toBe(0);
    expect(prompt.stdout).toBe([
      '# ゴールの道筋',
      '',
      INTRO,
      '',
      '## 1. 講座を出す',
      '',
      '目的：受講者に tco を配る',
      '',
      `ノート：${sandbox.path(PARENT)}`,
      '',
      '## 2. 集客する',
      '',
      '目的：席を埋める',
      '',
      `ノート：${sandbox.path(GOAL)}`,
    ].join('\n') + '\n');

    expect(sandbox.json<ContextBody>('context', own).body.goal).toEqual({ path: OTHER, name: '広告', source: 'task' });
  });

  it('tells people where the note went and how to link a task to it', () => {
    const result = sandbox.run('project', 'add', 'Bob\'s launch');

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Created project "Bob\'s launch"');
    expect(result.stdout).toContain('TaskChute/Projects/Project - Bob\'s launch.md');
    expect(result.stdout).toContain('tco edit <taskId> --project \'[[Project - Bob\'\\\'\'s launch]]\'');
  });

  it('numbers a taken name <name> 1, <name> 2, and never touches the note already there', () => {
    writeVaultFile('TaskChute/Projects/Project - Launch.md', '---\nstatus: done\n---\n# kept\n');

    const first = sandbox.json<AddedBody>('project', 'add', 'Launch').body;
    const second = sandbox.json<AddedBody>('project', 'add', 'Launch').body;

    expect([first.project.path, second.project.path]).toEqual([
      'TaskChute/Projects/Project - Launch 1.md',
      'TaskChute/Projects/Project - Launch 2.md',
    ]);
    expect(read('TaskChute/Projects/Project - Launch.md')).toBe('---\nstatus: done\n---\n# kept\n');
  });

  it('puts the note in an old vault\'s Project folder, and a new vault\'s Projects folder', () => {
    writeVaultFile('TaskChute/Project/Project - Old.md', '---\nstatus: todo\n---\n');
    expect(sandbox.json<AddedBody>('project', 'add', 'Next').body.project.path).toBe('TaskChute/Project/Project - Next.md');

    const fresh = new Sandbox();
    try {
      const { body } = fresh.json<AddedBody>('project', 'add', 'Next');
      expect(body.project.path).toBe('TaskChute/Projects/Project - Next.md');
      expect(existsSync(fresh.path('TaskChute/Projects/Project - Next.md'))).toBe(true);
    } finally {
      fresh.dispose();
    }
  });

  it('plans the folder and the note under --dry-run, refuses under TCO_READONLY=1, and leaves the vault and HOME as they were', () => {
    writeGoals();
    const before = snapshot();

    const { status, body } = sandbox.json<AddedBody>('project', 'add', 'Launch', '--goal', '集客する', '--dry-run');
    expect(status).toBe(0);
    expect(body).toMatchObject({ success: true, dryRun: true, project: { path: 'TaskChute/Projects/Project - Launch.md', goal: { path: GOAL } } });
    expect(body.plannedWrites).toEqual([
      { op: 'mkdir', path: sandbox.path('TaskChute/Projects') },
      { op: 'create', path: sandbox.path('TaskChute/Projects/Project - Launch.md'), bytes: expect.any(Number) },
    ]);

    const refused = sandbox.runWithEnv({ TCO_READONLY: '1' }, 'project', 'add', 'Launch', '--json');
    expect(refused.status).toBe(1);
    expect(JSON.parse(refused.stdout)).toMatchObject({ success: false, error: 'TCO_READONLY is set; refusing to write', plannedWrites: [{ op: 'mkdir' }, { op: 'create' }] });

    expect(snapshot()).toEqual(before);
  });

  it('refuses a goal two notes answer to, naming them, and writes nothing', () => {
    writeGoals();
    writeVaultFile('TaskChute/Goals/Other/Goal - 集客する.md', '---\nstatus: todo\n---\n');
    const before = snapshot();

    const { status, body } = sandbox.json<{ success: boolean; candidates: Array<{ path: string }> }>('project', 'add', 'Launch', '--goal', '集客する');

    expect(status).toBe(1);
    expect(body.success).toBe(false);
    expect(body.candidates.map(goal => goal.path).sort()).toEqual([GOAL, 'TaskChute/Goals/Other/Goal - 集客する.md']);
    expect(snapshot()).toEqual(before);
  });
});
