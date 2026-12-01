import { existsSync } from 'node:fs';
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
    for (const command of ['init', 'list', 'add', 'move', 'delete', 'routinize', 'remind']) {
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
});
