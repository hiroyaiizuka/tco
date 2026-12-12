import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { Sandbox } from './tco';

const DAY = '2026-02-26';
const BETA = 'TaskChute/Goals/講座/Goal - 講座で見せる.md';
const ALPHA = 'TaskChute/Goals/Goal - Alpha.md';
const LAUNCH = 'Projects/Project - Launch.md';

interface AddBody {
  success: boolean;
  taskId: string;
  filePath: string;
  goal?: { path: string; name: string };
  warnings?: Array<{ code: string; path: string; message: string }>;
}

interface EditBody {
  success: boolean;
  changed: string[];
  before: { goal: string | null };
  after: { goal: string | null };
  goal?: { path: string; name: string } | null;
  warnings?: Array<{ code: string; path: string; message: string }>;
  dryRun?: boolean;
  plannedWrites?: Array<{ op: string; path: string }>;
}

describe('tco add / edit --goal, --no-goal（LEV-468）', () => {
  let sandbox: Sandbox;

  beforeEach(() => {
    sandbox = new Sandbox();
    write('.obsidian/plugins/taskchute-plus/data.json', JSON.stringify({
      locationMode: 'vaultRoot', goalFeatureEnabled: true, goalsFolder: 'TaskChute/Goals', projectsFolder: 'Projects',
    }));
    write(BETA, '---\nstatus: in-progress\n---\n## 目的\n講座で見せる\n');
    write(ALPHA, '---\nstatus: todo\n---\n');
    write(LAUNCH, '---\nstatus: in-progress\ngoal: "[[Goal - 講座で見せる]]"\n---\n');
  });

  afterEach(() => {
    sandbox.dispose();
  });

  function write(relPath: string, content: string): void {
    const abs = sandbox.path(relPath);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }

  function read(relPath: string): string {
    return readFileSync(sandbox.path(relPath), 'utf8');
  }

  /** Every file under the sandbox (vault and HOME) with the sha256 of its bytes. */
  function snapshot(): Record<string, string> {
    const files: Record<string, string> = {};
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir)) {
        const abs = join(dir, entry);
        if (statSync(abs).isDirectory()) walk(abs);
        else files[relative(sandbox.root, abs)] = createHash('sha256').update(readFileSync(abs)).digest('hex');
      }
    };
    walk(sandbox.root);
    return files;
  }

  function add(name: string, ...args: string[]): AddBody {
    const added = sandbox.json<AddBody>('add', name, '--date', DAY, ...args);
    expect(added.status).toBe(0);
    return added.body;
  }

  it('add --goal で goal: "[[ノート名]]" を書き、show の frontmatter と goal show のタスク（source: task）に出る', () => {
    const added = add('講座の台本', '--goal', '講座で見せる');

    expect(added).toMatchObject({ success: true, goal: { path: BETA, name: '講座で見せる' }, warnings: [] });
    expect(read(added.filePath)).toContain('\ngoal: "[[Goal - 講座で見せる]]"\n---\n');
    const show = sandbox.json<{ frontmatter: Record<string, unknown> }>('show', added.taskId, '--date', DAY);
    expect(show.body.frontmatter.goal).toBe('[[Goal - 講座で見せる]]');
    const goal = sandbox.json<{ tasks: Array<{ taskId: string; source: string }> }>('goal', 'show', '講座で見せる');
    expect(goal.body.tasks).toEqual([expect.objectContaining({ taskId: added.taskId, source: 'task', projectPath: null })]);
  });

  it('同じノート名のゴールが 2 つ（別フォルダ）なら、パスを渡すとパスつきの linktext で書く', () => {
    write('TaskChute/Goals/Goal - Alpha 2/Goal - Alpha.md', '---\n---\n');

    const added = add('どちらか', '--goal', ALPHA);

    expect(added.goal).toEqual({ path: ALPHA, name: 'Alpha' });
    expect(read(added.filePath)).toContain('\ngoal: "[[TaskChute/Goals/Goal - Alpha]]"\n---\n');
    const goal = sandbox.json<{ tasks: Array<{ taskId: string }> }>('goal', 'show', ALPHA);
    expect(goal.body.tasks.map(task => task.taskId)).toEqual([added.taskId]);
  });

  it('edit --goal で付け替え、同じ値の 2 回目は changed: [] で書かず、--no-goal は goal の行だけを消す', () => {
    const added = add('付け替え', '--time', '09:00', '--estimate', '30', '--goal', 'Alpha');
    const withAlpha = read(added.filePath);

    const moved = sandbox.json<EditBody>('edit', added.taskId, '--goal', '講座で見せる');
    expect(moved.status).toBe(0);
    expect(moved.body).toMatchObject({
      changed: ['goal'], before: { goal: '[[Goal - Alpha]]' }, after: { goal: '[[Goal - 講座で見せる]]' },
      goal: { path: BETA, name: '講座で見せる' }, warnings: [],
    });
    const withBeta = read(added.filePath);
    expect(withBeta).toBe(withAlpha.replace('goal: "[[Goal - Alpha]]"', 'goal: "[[Goal - 講座で見せる]]"'));

    const unchanged = snapshot();
    const again = sandbox.json<EditBody>('edit', added.taskId, '--goal', BETA);
    expect(again.body).toMatchObject({ success: true, changed: [], goal: { path: BETA, name: '講座で見せる' } });
    expect(snapshot()).toEqual(unchanged);

    const removed = sandbox.json<EditBody>('edit', added.taskId, '--no-goal');
    expect(removed.body).toMatchObject({ changed: ['goal'], after: { goal: null }, goal: null });
    expect(read(added.filePath)).toBe(withBeta.replace('goal: "[[Goal - 講座で見せる]]"\n', ''));

    const human = sandbox.run('edit', added.taskId, '--goal', 'Alpha');
    expect(human.stdout).toBe(`Edited ${added.taskId} (${added.filePath})\n  goal: (none) → [[Goal - Alpha]]\n`);
  });

  it('無いゴール・名前が重なるゴール・ゴール機能オフは exit 1 で、Vault と HOME のファイルが 1 バイトも変わらない', () => {
    write('TaskChute/Goals/A/Goal - 双子.md', '---\n---\n');
    write('TaskChute/Goals/B/Goal - 双子.md', '---\n---\n');
    const target = add('対象', '--goal', 'Alpha');
    const before = snapshot();

    const missing = sandbox.json<{ success: boolean; error: string }>('add', 'x', '--goal', '無いゴール');
    expect(missing).toEqual({ status: 1, body: { success: false, error: 'Goal not found: "無いゴール"', code: 'not_found' } });
    const missingEdit = sandbox.json<{ success: boolean; error: string }>('edit', target.taskId, '--goal', '無いゴール');
    expect(missingEdit).toEqual({ status: 1, body: { success: false, error: 'Goal not found: "無いゴール"', code: 'not_found' } });

    const twins = sandbox.json<{ candidates: unknown }>('edit', target.taskId, '--goal', '双子');
    expect(twins.status).toBe(1);
    expect(twins.body.candidates).toEqual([
      { path: 'TaskChute/Goals/A/Goal - 双子.md', name: '双子' },
      { path: 'TaskChute/Goals/B/Goal - 双子.md', name: '双子' },
    ]);
    expect(snapshot()).toEqual(before);

    write('.obsidian/plugins/taskchute-plus/data.json', JSON.stringify({ locationMode: 'vaultRoot', goalsFolder: 'TaskChute/Goals' }));
    const offSnapshot = snapshot();
    const off = { success: false, error: 'Goal feature is off (goalFeatureEnabled is not enabled in plugin settings).', code: 'goal_feature_off' };
    expect(sandbox.json('add', 'x', '--goal', 'Alpha')).toEqual({ status: 1, body: off });
    expect(sandbox.json('edit', target.taskId, '--no-goal')).toEqual({ status: 1, body: off });
    expect(snapshot()).toEqual(offSnapshot);
  });

  it('プロジェクトに別のゴールがあれば書いて warnings に出し、同じゴールなら add は goal を書かずプロジェクトに任せる', () => {
    const overrides = add('上書き', '--project', 'Project - Launch', '--goal', 'Alpha');
    expect(overrides.warnings).toEqual([{
      code: 'project-goal-not-inherited',
      path: LAUNCH,
      message: `This task's own goal "Alpha" overrides the goal "講座で見せる" of its project ${LAUNCH}, ` +
        'so the task does not inherit that goal.',
    }]);
    expect(read(overrides.filePath)).toContain('\ngoal: "[[Goal - Alpha]]"\n---\n');

    const carried = add('受け継ぎ', '--project', 'Project - Launch', '--goal', '講座で見せる');
    expect(carried).toMatchObject({ goal: { path: BETA, name: '講座で見せる' }, warnings: [] });
    expect(read(carried.filePath)).not.toMatch(/^goal:/m);
    const goal = sandbox.json<{ tasks: Array<{ taskId: string; source: string }> }>('goal', 'show', '講座で見せる');
    expect(goal.body.tasks).toEqual([expect.objectContaining({ taskId: carried.taskId, source: 'project', projectPath: LAUNCH })]);
  });

  it('--dry-run は plannedWrites を出して書かず、TCO_READONLY=1 は変わる時だけ exit 1、同じ値なら exit 0', () => {
    const target = add('読み取り専用', '--goal', 'Alpha');
    const before = snapshot();

    const dryAdd = sandbox.json<AddBody & { dryRun: boolean; plannedWrites: unknown[] }>('add', 'x', '--goal', 'Alpha', '--dry-run');
    expect(dryAdd.body).toMatchObject({ success: true, dryRun: true, goal: { path: ALPHA, name: 'Alpha' } });
    expect(dryAdd.body.plannedWrites).toHaveLength(1);
    const dryEdit = sandbox.json<EditBody>('edit', target.taskId, '--goal', '講座で見せる', '--dry-run');
    expect(dryEdit.body).toMatchObject({ changed: ['goal'], dryRun: true, plannedWrites: [{ op: 'write', path: sandbox.path(target.filePath) }] });
    expect(snapshot()).toEqual(before);

    const refused = sandbox.runWithEnv({ TCO_READONLY: '1' }, 'edit', target.taskId, '--no-goal', '--json');
    expect(refused.status).toBe(1);
    expect(JSON.parse(refused.stdout)).toMatchObject({ success: false, error: 'TCO_READONLY is set; refusing to write' });
    const same = sandbox.runWithEnv({ TCO_READONLY: '1' }, 'edit', target.taskId, '--goal', 'Alpha', '--json');
    expect(same.status).toBe(0);
    expect(JSON.parse(same.stdout)).toMatchObject({ success: true, changed: [] });
    expect(snapshot()).toEqual(before);
  });
});
