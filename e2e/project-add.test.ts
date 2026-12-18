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
  room: { path: string; agents: string; claude: string; memory: string; sources: string };
  warnings: unknown[];
  dryRun?: boolean;
  plannedWrites?: Array<{ op: string; path: string; bytes?: number }>;
}

interface ContextBody {
  project: { path: string } | null;
  goal: { path: string; name: string; source: 'task' | 'project' } | null;
  goalPath: Array<{ name: string; notePath: string }>;
  instructions: { path: string; body: string } | null;
}

interface ShownBody {
  project: ProjectItem;
  tasks: Array<{ taskId: string }>;
  instructions: { path: string; body: string } | null;
  warnings: unknown[];
}

const SETTINGS = '.obsidian/plugins/taskchute-plus/data.json';
const PARENT = 'TaskChute/Goals/Goal - 講座を出す.md';
const GOAL = 'TaskChute/Goals/Goal - 集客する.md';
const OTHER = 'TaskChute/Goals/Goal - 広告.md';
const ROOMS = 'TaskChute/AI/Projects';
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

  it('makes a project and its AI room under an existing goal; a linked task takes the goal, and the instructions once written', () => {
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
      room: {
        path: `${ROOMS}/Project - 集客 LP`,
        agents: `${ROOMS}/Project - 集客 LP/AGENTS.md`,
        claude: `${ROOMS}/Project - 集客 LP/CLAUDE.md`,
        memory: `${ROOMS}/Project - 集客 LP/MEMORY.md`,
        sources: `${ROOMS}/Project - 集客 LP/sources`,
      },
      warnings: [],
    });
    expect(read(body.project.path)).toBe(`---\nstatus: in-progress\nstart: ${today()}\ngoal: "[[Goal - 集客する]]"\n` +
      `ai_instructions: "[[${ROOMS}/Project - 集客 LP/AGENTS]]"\n---\n`);
    expect([read(body.room.agents), read(body.room.claude), read(body.room.memory)]).toEqual(['', '@AGENTS.md\n', '']);
    expect(readdirSync(sandbox.path(body.room.sources))).toEqual([]);

    const carried = addTask('LP の文を書く');
    const own = addTask('広告を出す', '--goal', '広告');
    expect(sandbox.json<{ changed: string[] }>('edit', carried, '--project', body.project.linkValue).body.changed).toEqual(['project']);
    expect(sandbox.json<{ changed: string[] }>('edit', own, '--project', body.project.linkValue).body.changed).toEqual(['project']);

    const shown = sandbox.json<ShownBody>('project', 'show', body.project.path).body;
    expect(shown).toMatchObject({ instructions: null, warnings: [] });
    expect(shown.project.taskCount).toBe(2);
    expect(shown.tasks.map(task => task.taskId).sort()).toEqual([carried, own].sort());

    const context = sandbox.json<ContextBody>('context', carried).body;
    expect(context.project?.path).toBe(body.project.path);
    expect(context.goal).toEqual({ path: GOAL, name: '集客する', source: 'project' });
    expect(context.goalPath.map(goal => goal.notePath)).toEqual([PARENT, GOAL]);
    expect(context.instructions).toBeNull();
    const goalBlock = [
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
    ].join('\n');
    const prompt = sandbox.run('context', carried, '--format', 'prompt');
    expect(prompt.status).toBe(0);
    expect(prompt.stdout).toBe(`${goalBlock}\n`);
    expect(sandbox.json<ContextBody>('context', own).body.goal).toEqual({ path: OTHER, name: '広告', source: 'task' });

    // Instructions written in the room's AGENTS.md reach project show and the prompt.
    writeVaultFile(body.room.agents, '日本語で答える。\n');
    expect(sandbox.json<ShownBody>('project', 'show', body.project.path).body).toMatchObject({
      project: { hasInstructions: true },
      instructions: { path: body.room.agents, body: '日本語で答える。' },
      warnings: [],
    });
    expect(sandbox.run('context', carried, '--format', 'prompt').stdout).toBe([
      goalBlock,
      '', '---', '',
      '# Project instructions',
      '',
      'Standing instructions for the project "集客 LP". Follow them throughout this task.',
      '',
      '日本語で答える。',
    ].join('\n') + '\n');
  });

  it('tells people where the note and the room went, where instructions go, and how to link a task to it', () => {
    const result = sandbox.run('project', 'add', 'Bob\'s launch');

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Created project "Bob\'s launch"');
    expect(result.stdout).toContain('TaskChute/Projects/Project - Bob\'s launch.md');
    expect(result.stdout).toContain(`AI instructions for its tasks go in ${ROOMS}/Project - Bob's launch/AGENTS.md`);
    expect(result.stdout).toContain('tco edit <taskId> --project \'[[Project - Bob\'\\\'\'s launch]]\'');
  });

  it('numbers a taken note name from 1 and a room another note links to from 2, and never touches what is there', () => {
    const kept = `---\nstatus: done\nai_instructions: "[[${ROOMS}/Project - Launch 1/AGENTS]]"\n---\n# kept\n`;
    writeVaultFile('TaskChute/Projects/Project - Launch.md', kept);
    writeVaultFile(`${ROOMS}/Project - Launch 1/AGENTS.md`, '残った部屋\n');

    const first = sandbox.json<AddedBody>('project', 'add', 'Launch').body;
    const second = sandbox.json<AddedBody>('project', 'add', 'Launch').body;

    expect([first.project.path, second.project.path]).toEqual([
      'TaskChute/Projects/Project - Launch 1.md',
      'TaskChute/Projects/Project - Launch 2.md',
    ]);
    expect([first.room.path, second.room.path]).toEqual([`${ROOMS}/Project - Launch 1 2`, `${ROOMS}/Project - Launch 2`]);
    expect(read('TaskChute/Projects/Project - Launch.md')).toBe(kept);
    expect(read(`${ROOMS}/Project - Launch 1/AGENTS.md`)).toBe('残った部屋\n');
    expect(sandbox.json<ShownBody>('project', 'show', first.project.path).body.instructions).toBeNull();
  });

  it('uses a room folder of its name that no note links to, adding only what it lacks (LEV-581)', () => {
    writeVaultFile(`${ROOMS}/Project - Solo/AGENTS.md`, '既存の指示\n');
    writeVaultFile(`${ROOMS}/Project - Solo/MEMORY.md`, '覚えたこと\n');

    const added = sandbox.json<AddedBody>('project', 'add', 'Solo').body;

    expect(added.room.path).toBe(`${ROOMS}/Project - Solo`);
    expect([read(`${ROOMS}/Project - Solo/AGENTS.md`), read(`${ROOMS}/Project - Solo/MEMORY.md`), read(`${ROOMS}/Project - Solo/CLAUDE.md`)])
      .toEqual(['既存の指示\n', '覚えたこと\n', '@AGENTS.md\n']);
    expect(existsSync(sandbox.path(`${ROOMS}/Project - Solo/sources`))).toBe(true);
    expect(sandbox.json<ShownBody>('project', 'show', added.project.path).body.instructions).toMatchObject({ body: '既存の指示' });
  });

  it('puts the note in an old vault\'s Project folder, and a new vault\'s Projects folder', () => {
    writeVaultFile('TaskChute/Project/Project - Old.md', '---\nstatus: todo\n---\n');
    expect(sandbox.json<AddedBody>('project', 'add', 'Next').body).toMatchObject({
      project: { path: 'TaskChute/Project/Project - Next.md' },
      room: { path: `${ROOMS}/Project - Next` },
    });

    const fresh = new Sandbox();
    try {
      const { body } = fresh.json<AddedBody>('project', 'add', 'Next');
      expect(body.project.path).toBe('TaskChute/Projects/Project - Next.md');
      expect(existsSync(fresh.path('TaskChute/Projects/Project - Next.md'))).toBe(true);
      expect(existsSync(fresh.path(`${ROOMS}/Project - Next/AGENTS.md`))).toBe(true);
    } finally {
      fresh.dispose();
    }
  });

  it('plans the folders, the room and the note under --dry-run, refuses under TCO_READONLY=1, and leaves the vault and HOME as they were', () => {
    writeGoals();
    const before = snapshot();

    const { status, body } = sandbox.json<AddedBody>('project', 'add', 'Launch', '--goal', '集客する', '--dry-run');
    expect(status).toBe(0);
    expect(body).toMatchObject({ success: true, dryRun: true, project: { path: 'TaskChute/Projects/Project - Launch.md', goal: { path: GOAL } } });
    const room = `${ROOMS}/Project - Launch`;
    const planned = [
      { op: 'mkdir', path: sandbox.path('TaskChute/Projects') },
      { op: 'mkdir', path: sandbox.path(room) },
      { op: 'create', path: sandbox.path(`${room}/AGENTS.md`), bytes: 0 },
      { op: 'create', path: sandbox.path(`${room}/CLAUDE.md`), bytes: 11 },
      { op: 'create', path: sandbox.path(`${room}/MEMORY.md`), bytes: 0 },
      { op: 'mkdir', path: sandbox.path(`${room}/sources`) },
      { op: 'create', path: sandbox.path('TaskChute/Projects/Project - Launch.md'), bytes: expect.any(Number) },
    ];
    expect(body.plannedWrites).toEqual(planned);

    const refused = sandbox.runWithEnv({ TCO_READONLY: '1' }, 'project', 'add', 'Launch', '--json');
    expect(refused.status).toBe(1);
    expect(JSON.parse(refused.stdout)).toEqual({ success: false, error: 'TCO_READONLY is set; refusing to write', code: 'readonly', plannedWrites: planned });

    expect(snapshot()).toEqual(before);
    expect([existsSync(sandbox.path('TaskChute/Projects')), existsSync(sandbox.path('TaskChute/AI'))]).toEqual([false, false]);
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
