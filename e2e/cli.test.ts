import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Sandbox } from './tco';

interface ListedTask {
  taskId: string;
  name: string;
  filePath: string;
  date: string;
}

interface ListBody {
  date: string;
  tasks: ListedTask[];
  count: number;
}

const DATE = '2026-02-15';

describe('tco CLI（dist/tco.js を見本 Vault の複製に対して動かす）', () => {
  let sandbox: Sandbox;

  beforeEach(() => {
    sandbox = new Sandbox();
  });

  afterEach(() => {
    sandbox.dispose();
    expect(existsSync(sandbox.root)).toBe(false);
  });

  it('--help が全コマンドを出す', () => {
    const result = sandbox.run('--help');

    expect(result.status).toBe(0);
    for (const command of ['init', 'list', 'add', 'move', 'delete', 'routinize', 'remind', 'start', 'stop']) {
      expect(result.stdout).toMatch(new RegExp(`^\\s+${command}\\b`, 'm'));
    }
  });

  it('list --json がその日のタスクを JSON で返す', () => {
    const { status, body } = sandbox.json<ListBody>('list', DATE);

    expect(status).toBe(0);
    expect(body).toEqual({ date: DATE, tasks: [], count: 0 });
  });

  it('add で足したタスクが list に出て、Vault にタスクノートができる', () => {
    const added = sandbox.json<{ success: boolean; taskId: string; name: string; filePath: string; date: string }>(
      'add', 'e2e task', '--date', DATE,
    );

    expect(added.status).toBe(0);
    expect(added.body).toMatchObject({ success: true, name: 'e2e task', date: DATE, filePath: 'TaskChute/Task/e2e task.md' });
    expect(existsSync(sandbox.path('TaskChute', 'Task', 'e2e task.md'))).toBe(true);

    const listed = sandbox.json<ListBody>('list', DATE);
    expect(listed.status).toBe(0);
    expect(listed.body.count).toBe(1);
    expect(listed.body.tasks).toEqual([
      expect.objectContaining({ taskId: added.body.taskId, name: 'e2e task', date: DATE }),
    ]);
  });

  it('delete したタスクが list から消える', () => {
    const added = sandbox.json<{ taskId: string }>('add', 'e2e task', '--date', DATE);
    expect(added.status).toBe(0);

    const deleted = sandbox.json<{ success: boolean }>('delete', added.body.taskId, '--date', DATE);
    expect(deleted.status).toBe(0);
    expect(deleted.body.success).toBe(true);

    const listed = sandbox.json<ListBody>('list', DATE);
    expect(listed.status).toBe(0);
    expect(listed.body.tasks.map(task => task.taskId)).not.toContain(added.body.taskId);
  });

  it('存在しない taskId の move は exit 1 で success:false を返す', () => {
    const { status, body } = sandbox.json<{ success: boolean; error: string }>(
      'move', 'tc-task-does-not-exist', '--from', DATE, '--date', '2026-02-16',
    );

    expect(status).toBe(1);
    expect(body.success).toBe(false);
    expect(body.error).toContain('Task not found');
  });

  it('move と delete の後も、プラグインだけが使う日のキー（comments・recipeProgress）が state.json に残る', () => {
    const statePath = sandbox.path('TaskChute', 'Log', '2026-02-state.json');
    const state = JSON.parse(readFileSync(statePath, 'utf8')) as { days: Record<string, Record<string, unknown>> };
    const pluginOnly = {
      comments: [{ id: 'c1', at: 1, text: '今日のコメント', updatedAt: 1 }],
      recipeProgress: { 'x::Recipe/a.md': { recipePath: 'Recipe/a.md', checkedStepIds: ['s1'], updatedAt: 2 } },
    };
    Object.assign(state.days['2026-02-26'], pluginOnly);
    writeFileSync(statePath, JSON.stringify(state, null, 2));

    expect(sandbox.json('move', 'tc-task-daily-001', '--from', '2026-02-26', '--slot', '16:00-0:00').status).toBe(0);
    expect(sandbox.json('delete', 'tc-task-weekly-001', '--date', '2026-02-26').status).toBe(0);

    const after = JSON.parse(readFileSync(statePath, 'utf8')) as { days: Record<string, Record<string, unknown>> };
    expect(after.days['2026-02-26']).toMatchObject(pluginOnly);
    expect(readdirSync(sandbox.path('TaskChute', 'Log'))).toEqual(['2026-02-state.json']);
  });
  it('add → start → list で running → stop → list で done、ファイルはプラグインの読む形だけ変わる', () => {
    // 子プロセスは TZ=Asia/Tokyo で「今日」を決める
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(new Date());
    const month = today.slice(0, 7);
    const logDir = sandbox.path('TaskChute', 'Log');
    const statePath = join(logDir, `${month}-state.json`);
    const state = {
      days: { [today]: { hiddenRoutines: [], deletedInstances: [], duplicatedInstances: [], slotOverrides: {}, orders: {},
        comments: [{ id: 'c1', at: 1, text: 'メモ', updatedAt: 1 }], futureDayField: { kept: true } } },
      metadata: { version: '1.0', lastUpdated: '2000-01-01T00:00:00.000Z', pluginMeta: 'kept' },
      futureTopLevel: [1, 2],
    };
    writeFileSync(statePath, JSON.stringify(state, null, 2));

    const added = sandbox.json<{ taskId: string }>('add', 'e2e run', '--date', today);
    expect(added.status).toBe(0);
    const taskId = added.body.taskId;

    const started = sandbox.json<Record<string, unknown>>('start', taskId);
    expect(started.status).toBe(0);
    expect(started.body).toMatchObject({ success: true, action: 'start', taskId, date: today, alreadyRunning: false });
    expect(sandbox.json<Record<string, unknown>>('start', taskId).body).toMatchObject({ success: true, alreadyRunning: true });

    const running = sandbox.json<ListBody>('list', today).body.tasks.find(task => task.taskId === taskId) as unknown as Record<string, unknown>;
    expect(running).toMatchObject({ state: 'running', stopTime: null });
    expect(running.startTime).toMatch(/^\d{2}:\d{2}:\d{2}$/);

    const stopped = sandbox.json<Record<string, unknown>>('stop', taskId);
    expect(stopped.status).toBe(0);
    expect(stopped.body).toMatchObject({ success: true, action: 'stop', taskId, date: today, actualMinutes: 0 });

    const done = sandbox.json<ListBody>('list', today).body.tasks.filter(task => task.taskId === taskId) as unknown as Array<Record<string, unknown>>;
    expect(done).toEqual([expect.objectContaining({ state: 'done', actualMinutes: 0, startTime: stopped.body.startTime, stopTime: stopped.body.stopTime })]);

    const notRunning = sandbox.json<{ success: boolean; error: string }>('stop', taskId);
    expect(notRunning.status).toBe(1);
    expect(notRunning.body.error).toContain('not running');

    expect(JSON.parse(readFileSync(join(logDir, 'running-task.json'), 'utf8'))).toEqual([]);
    const { deviceId } = JSON.parse(readFileSync(join(sandbox.home, '.tcorc'), 'utf8')) as { deviceId: string };
    const lines = readFileSync(join(logDir, 'inbox', deviceId, `${month}.jsonl`), 'utf8').trimEnd().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({ op: 'upsert', deviceId, dateKey: today, payload: { taskId, durationSec: stopped.body.durationSec } });
    expect(existsSync(join(logDir, `${month}-tasks.json`))).toBe(false);

    const after = JSON.parse(readFileSync(statePath, 'utf8')) as typeof state;
    expect(after.metadata.lastUpdated).not.toBe(state.metadata.lastUpdated);
    expect({ ...after, metadata: { ...after.metadata, lastUpdated: 'x' } }).toEqual({ ...state, metadata: { ...state.metadata, lastUpdated: 'x' } });
  });
});
