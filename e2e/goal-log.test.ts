import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Sandbox, TCO_TZ } from './tco';

interface GoalLogBody {
  success: boolean;
  action: string;
  goal: { path: string; name: string };
  date: string;
  text: string;
  line: string;
  task: { taskId: string; path: string; title: string; wikilink: string } | null;
  addedNotesHeading: boolean;
  warnings: unknown[];
  dryRun?: boolean;
  plannedWrites?: Array<{ op: string; path: string; bytes?: number }>;
}

const SETTINGS = '.obsidian/plugins/taskchute-plus/data.json';
const GOALS = 'TaskChute/Goals';

function today(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TCO_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

describe('tco goal log（LEV-486）', () => {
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

  function enableGoals(enabled = true): void {
    writeVaultFile(SETTINGS, JSON.stringify({
      useOrderBasedSort: true,
      slotKeys: {},
      locationMode: 'vaultRoot',
      goalFeatureEnabled: enabled,
      goalsFolder: GOALS,
    }, null, 2));
  }

  it('appends dated logs (with and without --task), reflects in goal show, and survives goal edit --success-line', () => {
    enableGoals(true);
    const d = today();

    // Create a goal note ending in ## 達成ライン (no ## メモ yet) to verify heading protection end to end.
    const goalPath = `${GOALS}/Goal - 講座で見せる.md`;
    writeVaultFile(goalPath, [
      '---',
      'status: in-progress',
      '---',
      '## 目的',
      '',
      '講座で実演する',
      '',
      '## 達成ライン',
      '',
      '受講者 30 人が動かせる',
      '',
    ].join('\n'));

    const taskId = sandbox.json<{ taskId: string }>('add', 'スライドを作る', '--date', d).body.taskId;

    const logged1 = sandbox.json<GoalLogBody>('goal', 'log', '講座で見せる', '初稿を作成した', '--task', taskId);
    expect(logged1.status).toBe(0);
    expect(logged1.body).toEqual({
      success: true,
      action: 'goal-log',
      goal: { path: goalPath, name: '講座で見せる' },
      date: d,
      text: '初稿を作成した',
      line: `- ${d} 初稿を作成した（[[スライドを作る]]）`,
      task: {
        taskId,
        path: 'TaskChute/Task/スライドを作る.md',
        title: 'スライドを作る',
        wikilink: '[[スライドを作る]]',
      },
      addedNotesHeading: true,
      warnings: [],
    });

    // Second log with human output and title:<name> selector.
    const human = sandbox.run('goal', 'log', '講座で見せる', 'レビューを反映した', '--task', 'title:スライドを作る');
    expect(human.status).toBe(0);
    expect(human.stdout.trim()).toBe([
      `Logged to 講座で見せる (${goalPath}):`,
      `  - ${d} レビューを反映した（[[スライドを作る]]）`,
    ].join('\n'));

    // Edit --success-line afterwards and check goal show still contains both logged lines under ## メモ.
    const edited = sandbox.json<{ changed: boolean }>('goal', 'edit', '講座で見せる', '--success-line', '受講者 50 人が動かせる');
    expect(edited.status).toBe(0);
    expect(edited.body.changed).toBe(true);

    const shown = sandbox.json<{ body: string; successLine: string }>('goal', 'show', '講座で見せる');
    expect(shown.status).toBe(0);
    expect(shown.body.successLine).toBe('受講者 50 人が動かせる');
    expect(shown.body.body).toContain(`## メモ\n\n- ${d} 初稿を作成した（[[スライドを作る]]）\n\n- ${d} レビューを反映した（[[スライドを作る]]）`);
  });

  it('supports --dry-run, refuses TCO_READONLY=1, and refuses when goal feature is off without touching files', () => {
    enableGoals(true);
    expect(sandbox.json('goal', 'add', 'Dry Logged').status).toBe(0);
    const goalPath = `${GOALS}/Goal - Dry Logged.md`;
    const before = snapshot();

    const dry = sandbox.json<GoalLogBody>('goal', 'log', 'Dry Logged', 'テスト記録', '--dry-run');
    expect(dry.status).toBe(0);
    expect(dry.body).toMatchObject({
      success: true,
      action: 'goal-log',
      dryRun: true,
      goal: { path: goalPath, name: 'Dry Logged' },
      addedNotesHeading: false,
    });
    expect(dry.body.plannedWrites).toEqual([
      { op: 'write', path: sandbox.path(goalPath), bytes: expect.any(Number) },
    ]);
    expect(snapshot()).toEqual(before);

    const ro = sandbox.runWithEnv({ TCO_READONLY: '1' }, 'goal', 'log', 'Dry Logged', 'テスト記録', '--json');
    expect(ro.status).toBe(1);
    expect(JSON.parse(ro.stdout)).toMatchObject({
      success: false,
      code: 'readonly',
      error: 'TCO_READONLY is set; refusing to write',
      plannedWrites: [{ op: 'write', path: sandbox.path(goalPath), bytes: expect.any(Number) }],
    });
    expect(snapshot()).toEqual(before);

    // Goal feature off
    enableGoals(false);
    const beforeOff = snapshot();
    const off = sandbox.json<{ success: boolean; code: string; error: string }>('goal', 'log', 'Dry Logged', 'テスト記録');
    expect(off.status).toBe(1);
    expect(off.body.code).toBe('goal_feature_off');
    expect(snapshot()).toEqual(beforeOff);
  });
});
