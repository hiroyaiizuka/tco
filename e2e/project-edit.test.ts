import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runTco, Sandbox, TCO_TZ } from './tco';

interface ProjectItem {
  path: string;
  name: string;
  status: string;
  goal: { path: string; name: string } | null;
  hasInstructions: boolean;
  taskCount: number;
  linkValue: string;
}

interface EditBody {
  success: boolean;
  action: string;
  changed: boolean;
  changedFields: string[];
  project: ProjectItem;
  instructions: { path: string; body: string } | null;
  room: { path: string; agents: string; claude: string; memory: string; sources: string } | null;
  warnings: unknown[];
  dryRun?: boolean;
  plannedWrites?: Array<{ op: string; path: string; bytes?: number }>;
}

interface ContextBody {
  project: { path: string; status: string } | null;
  goal: { path: string; name: string; source: 'task' | 'project' } | null;
  instructions: { path: string; body: string } | null;
}

const SETTINGS = '.obsidian/plugins/taskchute-plus/data.json';
const GOAL_A = 'TaskChute/Goals/Goal - 集客する.md';
const GOAL_B = 'TaskChute/Goals/Goal - 改善する.md';
const ROOMS = 'TaskChute/AI/Projects';

function today(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TCO_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

describe('tco project edit（LEV-471）', () => {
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

  function snapshot(): Record<string, string> {
    return Object.fromEntries((readdirSync(sandbox.root, { recursive: true }) as string[])
      .filter(p => statSync(join(sandbox.root, p)).isFile())
      .map(p => [p, `${statSync(join(sandbox.root, p)).mtimeMs} ${readFileSync(join(sandbox.root, p), 'utf8')}`]));
  }

  function writeGoals(): void {
    writeVaultFile(SETTINGS, JSON.stringify({
      useOrderBasedSort: true,
      slotKeys: {},
      locationMode: 'vaultRoot',
      goalFeatureEnabled: true,
      goalsFolder: 'TaskChute/Goals',
    }, null, 2));
    writeVaultFile(GOAL_A, '---\nstatus: in-progress\n---\n## 目的\n\n席を埋める\n');
    writeVaultFile(GOAL_B, '---\nstatus: todo\n---\n## 目的\n\n品質を上げる\n');
  }

  it('project add -> project edit (status, goal, instructions, stdin, clear) -> project show -> context', () => {
    writeGoals();

    const added = sandbox.json<{ project: ProjectItem; room: { agents: string } }>('project', 'add', '集客 LP', '--goal', '集客する');
    expect(added.status).toBe(0);
    const taskId = sandbox.json<{ taskId: string }>('add', 'LP を直す', '--date', today()).body.taskId;
    expect(sandbox.json('edit', taskId, '--project', added.body.project.linkValue).status).toBe(0);

    // Edit status, switch goal, and set instructions on the room made by project add.
    const edited = sandbox.json<EditBody>(
      'project', 'edit', '集客 LP',
      '--status', 'in-progress',
      '--goal', '改善する',
      '--instructions', '日本語で答える。\n必ず根拠を添える。',
    );
    expect(edited.status).toBe(0);
    expect(edited.body).toEqual({
      success: true,
      action: 'project-edit',
      changed: true,
      changedFields: ['status', 'goal', 'instructions'],
      project: {
        path: 'TaskChute/Projects/Project - 集客 LP.md',
        name: '集客 LP',
        status: 'in-progress',
        goal: { path: GOAL_B, name: '改善する' },
        hasInstructions: true,
        taskCount: 1,
        linkValue: '[[Project - 集客 LP]]',
      },
      instructions: {
        path: `${ROOMS}/Project - 集客 LP/AGENTS.md`,
        body: '日本語で答える。\n必ず根拠を添える。',
      },
      room: null,
      warnings: [],
    });

    // project show and context see the updated goal, status, and instructions.
    const shown = sandbox.json<{ project: ProjectItem; instructions: { path: string; body: string } | null }>('project', 'show', '集客 LP');
    expect(shown.body.project).toMatchObject({ status: 'in-progress', goal: { path: GOAL_B }, hasInstructions: true });
    expect(shown.body.instructions).toEqual({ path: `${ROOMS}/Project - 集客 LP/AGENTS.md`, body: '日本語で答える。\n必ず根拠を添える。' });

    const ctx = sandbox.json<ContextBody>('context', taskId);
    expect(ctx.body).toMatchObject({
      project: { path: 'TaskChute/Projects/Project - 集客 LP.md', status: 'in-progress' },
      goal: { path: GOAL_B, name: '改善する', source: 'project' },
      instructions: { path: `${ROOMS}/Project - 集客 LP/AGENTS.md`, body: '日本語で答える。\n必ず根拠を添える。' },
    });
    expect(sandbox.run('context', taskId, '--format', 'prompt').stdout).toContain('日本語で答える。\n必ず根拠を添える。');

    // Second run with the same values is a no-op and succeeds even under TCO_READONLY=1.
    const beforeNoop = snapshot();
    const noop = sandbox.runWithEnv(
      { TCO_READONLY: '1' },
      'project', 'edit', '集客 LP',
      '--status', 'in-progress',
      '--goal', '改善する',
      '--instructions', '日本語で答える。\n必ず根拠を添える。',
      '--json',
    );
    expect(noop.status).toBe(0);
    expect(JSON.parse(noop.stdout)).toMatchObject({ success: true, changed: false, changedFields: [] });
    expect(snapshot()).toEqual(beforeNoop);

    // Update instructions via stdin (--instructions-file -).
    const fromStdin = runTco(sandbox, ['project', 'edit', '集客 LP', '--instructions-file', '-', '--json'], '  stdin のルール  \r\n');
    expect(fromStdin.status).toBe(0);
    expect(JSON.parse(fromStdin.stdout)).toMatchObject({
      changed: true,
      changedFields: ['instructions'],
      instructions: { body: 'stdin のルール' },
    });

    // Clear goal (--no-goal) and clear instructions (--instructions '').
    const cleared = sandbox.json<EditBody>('project', 'edit', '集客 LP', '--no-goal', '--instructions', '');
    expect(cleared.status).toBe(0);
    expect(cleared.body).toMatchObject({
      changed: true,
      changedFields: ['goal', 'instructions'],
      project: { goal: null, hasInstructions: false },
      instructions: null,
    });
    expect(sandbox.json<ContextBody>('context', taskId).body).toMatchObject({ goal: null, instructions: null });
    expect(existsSync(sandbox.path(`${ROOMS}/Project - 集客 LP/AGENTS.md`))).toBe(true);
  });

  it('migrates a legacy instructions note, plans trash under --dry-run, and refuses writes under TCO_READONLY=1', () => {
    const projectPath = 'TaskChute/Projects/Project - Legacy.md';
    const legacyPath = 'TaskChute/Projects/Project - Legacy の指示.md';
    writeVaultFile(projectPath, '---\nstatus: todo\nstart: 2026-12-09\nai_instructions: "[[Project - Legacy の指示]]"\n---\n# メモ\n');
    writeVaultFile(legacyPath, '---\ntaskchute_kind: project-instructions\nproject: "[[Project - Legacy]]"\nowner: me\n---\n旧指示\n');

    const before = snapshot();
    const dry = sandbox.json<EditBody>('project', 'edit', 'Legacy', '--status', 'done', '--instructions', '新指示', '--dry-run');
    expect(dry.status).toBe(0);
    expect(dry.body).toMatchObject({
      success: true,
      dryRun: true,
      changed: true,
      changedFields: ['status', 'instructions'],
      project: { status: 'done', hasInstructions: true },
      instructions: { path: `${ROOMS}/Project - Legacy/AGENTS.md`, body: '新指示' },
      room: { path: `${ROOMS}/Project - Legacy` },
    });
    expect(dry.body.plannedWrites).toContainEqual({ op: 'trash', path: sandbox.path(legacyPath) });
    expect(snapshot()).toEqual(before);

    const refused = sandbox.runWithEnv({ TCO_READONLY: '1' }, 'project', 'edit', 'Legacy', '--status', 'done', '--json');
    expect(refused.status).toBe(1);
    expect(JSON.parse(refused.stdout)).toMatchObject({ success: false, error: 'TCO_READONLY is set; refusing to write' });
    expect(snapshot()).toEqual(before);

    const live = sandbox.json<EditBody>('project', 'edit', 'Legacy', '--status', 'done', '--instructions', '新指示');
    expect(live.status).toBe(0);
    expect(live.body).toMatchObject({
      changed: true,
      changedFields: ['status', 'instructions'],
      room: { path: `${ROOMS}/Project - Legacy` },
    });
    expect(existsSync(sandbox.path(legacyPath))).toBe(false);
    expect(existsSync(sandbox.path('.trash/Project - Legacy の指示.md'))).toBe(true);
    expect(read(`${ROOMS}/Project - Legacy/AGENTS.md`)).toBe('---\nowner: me\n---\n\n新指示\n');
    expect(read(projectPath)).toBe(
      `---\nstatus: done\nstart: 2026-12-09\nai_instructions: "[[${ROOMS}/Project - Legacy/AGENTS]]"\n---\n# メモ\n`,
    );
  });

  it('handles room-less projects and refuses invalid edits without touching the vault', () => {
    const projectPath = 'TaskChute/Projects/Project - Fresh.md';
    writeVaultFile(projectPath, '---\nstatus: todo\n---\n');
    const before = snapshot();

    const noRoomEmpty = sandbox.json<EditBody>('project', 'edit', 'Fresh', '--instructions', '');
    expect(noRoomEmpty.status).toBe(0);
    expect(noRoomEmpty.body).toMatchObject({ changed: false, changedFields: [], room: null });
    expect(snapshot()).toEqual(before);

    const bad = sandbox.json<{ success: boolean }>('project', 'edit', 'Fresh');
    expect(bad.status).toBe(1);
    expect(bad.body.success).toBe(false);
    expect(snapshot()).toEqual(before);

    const makeRoom = sandbox.json<EditBody>('project', 'edit', 'Fresh', '--instructions', '最初の指示');
    expect(makeRoom.status).toBe(0);
    expect(makeRoom.body).toMatchObject({
      changed: true,
      changedFields: ['instructions'],
      room: { path: `${ROOMS}/Project - Fresh` },
      instructions: { path: `${ROOMS}/Project - Fresh/AGENTS.md`, body: '最初の指示' },
    });
    expect(read(`${ROOMS}/Project - Fresh/CLAUDE.md`)).toBe('@AGENTS.md\n');
  });
});
