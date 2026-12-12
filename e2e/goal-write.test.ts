import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Sandbox, TCO_TZ } from './tco';

interface GoalItem {
  path: string;
  name: string;
  parent: { path: string; name: string } | null;
  status: string;
  due: string | null;
  order: number | null;
}

interface GoalAddBody {
  success: boolean;
  action: string;
  goal: GoalItem;
  purpose: string;
  successLine: string;
  warnings: unknown[];
  dryRun?: boolean;
  plannedWrites?: Array<{ op: string; path: string; bytes?: number }>;
}

interface GoalEditBody {
  success: boolean;
  action: string;
  changed: boolean;
  changedFields: string[];
  rewrittenSiblings: string[];
  goal: GoalItem;
  purpose: string;
  successLine: string;
  warnings: unknown[];
  dryRun?: boolean;
  plannedWrites?: Array<{ op: string; path: string; bytes?: number }>;
}

const SETTINGS = '.obsidian/plugins/taskchute-plus/data.json';
const GOALS = 'TaskChute/Goals';

function today(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TCO_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

describe('tco goal add / edit（LEV-470）', () => {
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
      .filter(p => statSync(join(sandbox.root, p)).isFile())
      .map(p => [p, `${statSync(join(sandbox.root, p)).mtimeMs} ${readFileSync(join(sandbox.root, p), 'utf8')}`]));
  }

  function enableGoals(): void {
    writeVaultFile(SETTINGS, JSON.stringify({
      useOrderBasedSort: true,
      slotKeys: {},
      locationMode: 'vaultRoot',
      goalFeatureEnabled: true,
      goalsFolder: GOALS,
    }, null, 2));
  }

  it('goal add -> goal edit (status, parent, due, purpose, success-line, order) -> goal tree / show -> context', () => {
    enableGoals();

    // Create root goal (auto-creates TaskChute/Goals) and two child goals.
    const root = sandbox.json<GoalAddBody>('goal', 'add', 'TaskChute を広める', '--purpose', '多くの人に届ける');
    expect(root.status).toBe(0);
    expect(root.body).toEqual({
      success: true,
      action: 'goal-add',
      goal: {
        path: `${GOALS}/Goal - TaskChute を広める.md`,
        name: 'TaskChute を広める',
        parent: null,
        status: 'todo',
        due: null,
        order: null,
      },
      purpose: '多くの人に届ける',
      successLine: '',
      warnings: [],
    });

    const childA = sandbox.json<GoalAddBody>(
      'goal', 'add', '講座で見せる',
      '--parent', 'TaskChute を広める',
      '--due', '2026-12-31',
      '--purpose', '講座で実演する',
      '--success-line', '受講者 30 人が動かせる',
    );
    expect(childA.status).toBe(0);
    expect(childA.body.goal).toMatchObject({
      path: `${GOALS}/Goal - 講座で見せる.md`,
      parent: { path: `${GOALS}/Goal - TaskChute を広める.md`, name: 'TaskChute を広める' },
      status: 'todo',
      due: '2026-12-31',
    });

    const childB = sandbox.json<GoalAddBody>('goal', 'add', '記事を書く', '--parent', 'TaskChute を広める');
    expect(childB.status).toBe(0);

    // Duplicate name numbers from 2.
    const dup = sandbox.json<GoalAddBody>('goal', 'add', '記事を書く');
    expect(dup.status).toBe(0);
    expect(dup.body.goal.path).toBe(`${GOALS}/Goal - 記事を書く 2.md`);

    // Edit childA: status, due, purpose, success-line, and reorder childA to 1 under parent.
    const edited = sandbox.json<GoalEditBody>(
      'goal', 'edit', '講座で見せる',
      '--status', 'in-progress',
      '--due', '2027-01-15',
      '--purpose', '講座でライブ実演する',
      '--success-line', '受講者 50 人が動かせる',
      '--order', '1',
    );
    expect(edited.status).toBe(0);
    expect(edited.body).toMatchObject({
      success: true,
      action: 'goal-edit',
      changed: true,
      changedFields: ['status', 'due', 'purpose', 'successLine', 'order'],
      rewrittenSiblings: [childB.body.goal.path],
      goal: {
        path: childA.body.goal.path,
        status: 'in-progress',
        due: '2027-01-15',
        order: 1,
      },
      purpose: '講座でライブ実演する',
      successLine: '受講者 50 人が動かせる',
    });

    // Verify goal tree and goal show.
    const tree = sandbox.json<{ goals: Array<{ name: string; children: Array<{ name: string; order: number | null }> }> }>('goal', 'tree');
    expect(tree.status).toBe(0);
    const rootNode = tree.body.goals.find(g => g.name === 'TaskChute を広める');
    expect(rootNode?.children.map(c => [c.name, c.order])).toEqual([
      ['講座で見せる', 1],
      ['記事を書く', 2],
    ]);

    const shown = sandbox.json<{ goal: GoalItem; purpose: string; successLine: string }>('goal', 'show', '講座で見せる');
    expect(shown.status).toBe(0);
    expect(shown.body).toMatchObject({
      goal: { status: 'in-progress', due: '2027-01-15', order: 1 },
      purpose: '講座でライブ実演する',
      successLine: '受講者 50 人が動かせる',
    });

    // Link a task to the goal and verify `tco context` picks up the updated goal path.
    const taskId = sandbox.json<{ taskId: string }>('add', '資料を作る', '--date', today(), '--goal', '講座で見せる').body.taskId;
    const ctxPrompt = sandbox.run('context', taskId, '--format', 'prompt');
    expect(ctxPrompt.status).toBe(0);
    expect(ctxPrompt.stdout).toContain('目的：講座でライブ実演する');
    expect(ctxPrompt.stdout).toContain('達成ライン：受講者 50 人が動かせる');

    // Second identical edit is a no-op and succeeds even under TCO_READONLY=1.
    const beforeNoop = snapshot();
    const noop = sandbox.runWithEnv(
      { TCO_READONLY: '1' },
      'goal', 'edit', '講座で見せる',
      '--status', 'in-progress',
      '--due', '2027-01-15',
      '--purpose', '講座でライブ実演する',
      '--success-line', '受講者 50 人が動かせる',
      '--order', '1',
      '--json',
    );
    expect(noop.status).toBe(0);
    expect(JSON.parse(noop.stdout)).toMatchObject({ success: true, changed: false, changedFields: [], rewrittenSiblings: [] });
    expect(snapshot()).toEqual(beforeNoop);

    // Cycle refusal leaves vault untouched.
    const cycle = sandbox.json<{ success: boolean; error: string }>('goal', 'edit', 'TaskChute を広める', '--parent', '講座で見せる');
    expect(cycle.status).toBe(1);
    expect(cycle.body.error).toBe('A goal cannot sit under itself or a goal below it.');
    expect(snapshot()).toEqual(beforeNoop);
  });

  it('supports --dry-run and refuses writes under TCO_READONLY=1', () => {
    enableGoals();
    const beforeAdd = snapshot();

    const dryAdd = sandbox.json<GoalAddBody>('goal', 'add', 'Dry Goal', '--due', '2026-12-31', '--dry-run');
    expect(dryAdd.status).toBe(0);
    expect(dryAdd.body).toMatchObject({
      success: true,
      action: 'goal-add',
      dryRun: true,
      goal: { path: `${GOALS}/Goal - Dry Goal.md`, status: 'todo', due: '2026-12-31' },
    });
    expect(dryAdd.body.plannedWrites).toEqual([
      { op: 'mkdir', path: sandbox.path(GOALS) },
      { op: 'create', path: sandbox.path(`${GOALS}/Goal - Dry Goal.md`), bytes: expect.any(Number) },
    ]);
    expect(snapshot()).toEqual(beforeAdd);

    const roAdd = sandbox.runWithEnv({ TCO_READONLY: '1' }, 'goal', 'add', 'Dry Goal', '--json');
    expect(roAdd.status).toBe(1);
    expect(JSON.parse(roAdd.stdout)).toMatchObject({ success: false, error: 'TCO_READONLY is set; refusing to write' });
    expect(snapshot()).toEqual(beforeAdd);

    // Create for real, then check dry-run and readonly on goal edit.
    expect(sandbox.json('goal', 'add', 'Live Goal').status).toBe(0);
    const beforeEdit = snapshot();

    const dryEdit = sandbox.json<GoalEditBody>('goal', 'edit', 'Live Goal', '--status', 'done', '--dry-run');
    expect(dryEdit.status).toBe(0);
    expect(dryEdit.body).toMatchObject({
      success: true,
      action: 'goal-edit',
      dryRun: true,
      changed: true,
      changedFields: ['status'],
      goal: { status: 'done' },
    });
    expect(dryEdit.body.plannedWrites).toEqual([
      { op: 'write', path: sandbox.path(`${GOALS}/Goal - Live Goal.md`), bytes: expect.any(Number) },
    ]);
    expect(snapshot()).toEqual(beforeEdit);

    const roEdit = sandbox.runWithEnv({ TCO_READONLY: '1' }, 'goal', 'edit', 'Live Goal', '--status', 'done', '--json');
    expect(roEdit.status).toBe(1);
    expect(JSON.parse(roEdit.stdout)).toMatchObject({ success: false, error: 'TCO_READONLY is set; refusing to write' });
    expect(snapshot()).toEqual(beforeEdit);
  });
});
