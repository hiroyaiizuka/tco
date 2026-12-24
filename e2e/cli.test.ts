import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Sandbox, runTco } from './tco';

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
    for (const command of ['init', 'list', 'add', 'move', 'delete', 'routinize', 'remind', 'start', 'stop', 'comment', 'review', 'show', 'log', 'reset', 'restore', 'duplicate', 'edit', 'doctor', 'ai', 'goal', 'project', 'context', 'skills']) {
      expect(result.stdout).toMatch(new RegExp(`^\\s+${command}\\b`, 'm'));
    }
    expect(result.stdout).toContain('--dry-run');
    expect(sandbox.run('goal', '--help').stdout).toMatch(/^\s+talk\b/m);
    expect(sandbox.run('project', '--help').stdout).toMatch(/^\s+talk\b/m);
  });

  it('list --json がその日のタスクを JSON で返す', () => {
    const { status, body } = sandbox.json<ListBody>('list', DATE);

    expect(status).toBe(0);
    expect(body).toEqual({ date: DATE, tasks: [], count: 0, dayComments: [] });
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
    const original = JSON.stringify(state, null, 2);
    writeFileSync(statePath, original);

    const added = sandbox.json<{ taskId: string }>('add', 'e2e run', '--date', today);
    expect(added.status).toBe(0);
    const taskId = added.body.taskId;

    const started = sandbox.json<Record<string, unknown>>('start', taskId);
    expect(started.status).toBe(0);
    expect(started.body).toMatchObject({ success: true, action: 'start', taskId, date: today, alreadyRunning: false });
    expect(readFileSync(statePath, 'utf8')).toBe(original + '\n');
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

    const after = readFileSync(statePath, 'utf8');
    expect(after).toBe(original + '\n\n');
    expect(JSON.parse(after)).toEqual(state);
  });

  it('add → start → stop → list で done → reset → list で idle、inbox に delete 行が足され tasks.json は作られない', () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(new Date());
    const month = today.slice(0, 7);
    const logDir = sandbox.path('TaskChute', 'Log');
    const taskId = sandbox.json<{ taskId: string }>('add', 'e2e reset', '--date', today).body.taskId;
    const rowOf = () => sandbox.json<ListBody>('list', today).body.tasks.filter(task => task.taskId === taskId) as unknown as Array<Record<string, unknown>>;

    expect(sandbox.json('start', taskId).status).toBe(0);
    const stopped = sandbox.json<{ instanceId: string }>('stop', taskId);
    expect(stopped.status).toBe(0);
    expect(rowOf()).toEqual([expect.objectContaining({ state: 'done' })]);

    const reset = sandbox.json<Record<string, unknown>>('reset', taskId);
    expect(reset.status).toBe(0);
    expect(reset.body).toEqual({
      success: true, action: 'reset', taskId, instanceId: stopped.body.instanceId, date: today, was: 'done',
      resetInstances: [{ instanceId: stopped.body.instanceId, was: 'done' }],
    });
    expect(rowOf()).toEqual([expect.objectContaining({ state: 'idle', startTime: null, stopTime: null })]);

    const { deviceId } = JSON.parse(readFileSync(join(sandbox.home, '.tcorc'), 'utf8')) as { deviceId: string };
    const lines = readFileSync(join(logDir, 'inbox', deviceId, `${month}.jsonl`), 'utf8').trimEnd().split('\n').map(line => JSON.parse(line) as Record<string, unknown>);
    expect(lines.map(line => line.op)).toEqual(['upsert', 'delete']);
    expect(lines[1]).toMatchObject({ dateKey: today, monthKey: month, payload: { instanceId: stopped.body.instanceId, taskId, taskPath: 'TaskChute/Task/e2e reset.md' } });
    expect(existsSync(join(logDir, `${month}-tasks.json`))).toBe(false);

    // 2 回目は何もしない（冪等）。走っている時は running から戻す。
    expect(sandbox.json('reset', taskId).body).toMatchObject({ success: true, was: 'idle', resetInstances: [] });
    expect(sandbox.json('start', taskId).status).toBe(0);
    expect(sandbox.json('reset', taskId).body).toMatchObject({ success: true, was: 'running' });
    expect(rowOf()).toEqual([expect.objectContaining({ state: 'idle' })]);
    expect(JSON.parse(readFileSync(join(logDir, 'running-task.json'), 'utf8'))).toEqual([]);
  });

  it('add → delete → list に無い → restore → list に戻る。2 回目の restore は何もしない', () => {
    const taskId = sandbox.json<{ taskId: string }>('add', 'e2e restore', '--date', DATE).body.taskId;
    const listed = () => sandbox.json<ListBody>('list', DATE).body.tasks.some(task => task.taskId === taskId);

    expect(sandbox.json('delete', taskId, '--date', DATE).status).toBe(0);
    expect(listed()).toBe(false);
    expect(sandbox.json('reset', taskId, '--date', DATE).status).toBe(1);

    const restored = sandbox.json<Record<string, unknown>>('restore', taskId, '--date', DATE);
    expect(restored.status).toBe(0);
    expect(restored.body).toEqual({
      success: true, action: 'restore', taskId, date: DATE, restored: { deletedInstances: 1, hiddenRoutines: 0 },
    });
    expect(listed()).toBe(true);

    const state = JSON.parse(readFileSync(sandbox.path('TaskChute', 'Log', '2026-02-state.json'), 'utf8')) as {
      days: Record<string, { deletedInstances: Array<{ deletedAt: number; restoredAt: number }> }>;
    };
    const [tombstone] = state.days[DATE].deletedInstances;
    expect(tombstone.restoredAt).toBeGreaterThan(tombstone.deletedAt);

    expect(sandbox.json('restore', taskId, '--date', DATE).body).toMatchObject({ restored: { deletedInstances: 0, hiddenRoutines: 0 } });
  });

  it('計測中の delete は conflict で何も書かない。stop すれば消え、restore で終えた行に戻る', () => {
    const { taskId, filePath } = sandbox.json<{ taskId: string; filePath: string }>('add', 'e2e delete running').body;
    const states = () => sandbox.json<ListBody>('list').body.tasks.filter(task => task.taskId === taskId).map(task => (task as unknown as { state: string }).state);
    expect(sandbox.json('start', taskId).status).toBe(0);
    const files = () => [
      readFileSync(sandbox.path(filePath), 'utf8'),
      ...readdirSync(sandbox.path('TaskChute', 'Log'), { withFileTypes: true }).filter(entry => entry.isFile())
        .map(entry => readFileSync(sandbox.path('TaskChute', 'Log', entry.name), 'utf8')),
    ];
    const before = files();

    for (const args of [[taskId], ['running'], [taskId, '--permanent'], [taskId, '--dry-run']]) {
      const refused = sandbox.json<{ code: string; error: string }>('delete', ...args);
      expect(refused).toMatchObject({ status: 1, body: { success: false, code: 'conflict' } });
      expect(refused.body.error).toContain(`"tco stop ${taskId} --date `);
    }
    expect(files()).toEqual(before);

    expect(sandbox.json('stop', taskId).status).toBe(0);
    expect(sandbox.json('delete', taskId).status).toBe(0);
    expect(states()).toEqual([]);
    expect(sandbox.json('restore', taskId).body).toMatchObject({ restored: { deletedInstances: 1, hiddenRoutines: 0 } });
    expect(states()).toEqual(['done']);
  });

  it('ルーチンを delete → restore で、その日に戻る。--permanent の削除は exit 1 で .trash を案内する', () => {
    const day = '2026-02-26';
    const routine = 'tc-task-routine-001';
    const listed = (taskId: string) => sandbox.json<ListBody>('list', day).body.tasks.some(task => task.taskId === taskId);
    expect(listed(routine)).toBe(true);

    expect(sandbox.json('delete', routine, '--date', day).status).toBe(0);
    expect(listed(routine)).toBe(false);
    const restored = sandbox.json<Record<string, unknown>>('restore', routine, '--date', day);
    expect(restored.status).toBe(0);
    expect(restored.body).toMatchObject({ restored: { deletedInstances: 1, hiddenRoutines: 1 } });
    expect(listed(routine)).toBe(true);

    expect(sandbox.json('delete', 'tc-task-daily-001', '--date', day, '--permanent').status).toBe(0);
    const permanent = sandbox.json<{ success: boolean; error: string }>('restore', 'tc-task-daily-001', '--date', day);
    expect(permanent.status).toBe(1);
    expect(permanent.body.error).toContain('"daily-task.md" went to the trash (.trash/');
    expect(existsSync(sandbox.path('.trash', 'daily-task.md'))).toBe(true);
  });

  it('add → start → comment → stop --comment --focus --energy → review → comment --day、list に出てファイルはプラグインの読む形だけ変わる', () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(new Date());
    const month = today.slice(0, 7);
    const logDir = sandbox.path('TaskChute', 'Log');
    const statePath = join(logDir, `${month}-state.json`);
    const state = {
      days: { [today]: { hiddenRoutines: [], deletedInstances: [], duplicatedInstances: [], slotOverrides: {}, orders: {},
        comments: [{ id: 'c1', at: 1, text: '既存', updatedAt: 1 }], recipeProgress: { r: 1 }, futureDayField: { kept: true } } },
      metadata: { version: '1.0', lastUpdated: '2000-01-01T00:00:00.000Z', pluginMeta: 'kept' },
      futureTopLevel: [1, 2],
    };
    writeFileSync(statePath, JSON.stringify(state, null, 2));
    type Row = Record<string, unknown> & { taskId: string; comments: Array<{ text: string }> };
    const row = (taskId: string): Row => (sandbox.json<{ tasks: Row[] }>('list', today).body.tasks.find(task => task.taskId === taskId))!;

    const taskId = sandbox.json<{ taskId: string }>('add', 'e2e comment', '--date', today).body.taskId;
    expect(sandbox.json('start', taskId).status).toBe(0);

    const commented = sandbox.json<Record<string, unknown>>('comment', taskId, '途中の', 'メモ');
    expect(commented.status).toBe(0);
    expect(commented.body).toMatchObject({ success: true, action: 'comment', taskId, date: today, comment: { text: '途中の メモ' } });
    expect(row(taskId).comments).toEqual([expect.objectContaining({ text: '途中の メモ' })]);

    const stopped = sandbox.json<Record<string, unknown>>('stop', taskId, '--comment', '終わった', '--focus', '4', '--energy', '3');
    expect(stopped.status).toBe(0);
    expect(row(taskId)).toMatchObject({ state: 'done', executionComment: '終わった', focusLevel: 4, energyLevel: 3 });

    const reviewed = sandbox.json<Record<string, unknown>>('review', taskId, '--comment', '振り返り');
    expect(reviewed.status).toBe(0);
    expect(reviewed.body).toMatchObject({ success: true, action: 'review', taskId, executionComment: '振り返り', focusLevel: 4, energyLevel: 3 });
    expect(row(taskId)).toMatchObject({ executionComment: '振り返り', focusLevel: 4, energyLevel: 3 });
    expect(row(taskId).comments).toHaveLength(1);

    const badLevel = sandbox.json<{ success: boolean; error: string }>('review', taskId, '--focus', '6');
    expect(badLevel.status).toBe(1);
    expect(badLevel.body).toEqual({ success: false, error: '--focus must be an integer from 0 to 5 (got "6").', code: 'invalid_argument' });

    const day = sandbox.json<Record<string, unknown>>('comment', '--day', '今日のふりかえり');
    expect(day.status).toBe(0);
    const listed = sandbox.json<{ dayComments: Array<{ text: string }> }>('list', today).body;
    expect(listed.dayComments.map(comment => comment.text)).toEqual(['既存', '今日のふりかえり']);

    const { deviceId } = JSON.parse(readFileSync(join(sandbox.home, '.tcorc'), 'utf8')) as { deviceId: string };
    const lines = readFileSync(join(logDir, 'inbox', deviceId, `${month}.jsonl`), 'utf8').trimEnd().split('\n');
    expect(lines).toHaveLength(2);
    const [stopLine, reviewLine] = lines.map(line => JSON.parse(line) as { payload: Record<string, unknown> });
    expect(stopLine.payload).toMatchObject({ executionComment: '終わった', focusLevel: 4, energyLevel: 3, isCompleted: true });
    expect(reviewLine.payload).toEqual({ ...stopLine.payload, executionComment: '振り返り' });
    expect(existsSync(join(logDir, `${month}-tasks.json`))).toBe(false);

    const after = JSON.parse(readFileSync(statePath, 'utf8')) as typeof state;
    expect(after.days[today].comments.map(comment => comment.text)).toEqual(['既存', '途中の メモ', '今日のふりかえり']);
    const strip = (file: typeof state) => ({
      ...file,
      days: { [today]: { ...file.days[today], comments: [] } },
      metadata: { ...file.metadata, lastUpdated: 'x' },
    });
    expect(strip(after)).toEqual(strip(state));
  });

  it('add → show --json に全キー → start → show で running → comment → show に comments、show は何も書かない', () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(new Date());
    type Shown = Record<string, unknown> & { instances: Array<Record<string, unknown> & { comments: Array<{ text: string }> }> };
    const taskId = sandbox.json<{ taskId: string }>('add', 'e2e show', '--date', today, '--estimate', '25').body.taskId;

    const shown = sandbox.json<Shown>('show', taskId);
    expect(shown.status).toBe(0);
    expect(Object.keys(shown.body)).toEqual([
      'success', 'taskId', 'name', 'title', 'filePath', 'frontmatter', 'body', 'scheduledTime', 'estimatedMinutes', 'project',
      'projectPath', 'reminderTime', 'isRoutine', 'isAiTask', 'routine', 'targetDate', 'date', 'instances', 'shownOnDate', 'ai', 'lastAiRun', 'actions', 'parent', 'subtasks',
      'externalSource', 'externalId',
    ]);
    expect(shown.body).toMatchObject({
      success: true, taskId, name: 'e2e show', filePath: 'TaskChute/Task/e2e show.md', estimatedMinutes: 25,
      isRoutine: false, isAiTask: false, ai: null, routine: null, targetDate: today, date: today, shownOnDate: true, actions: [], parent: null, subtasks: [],
      externalSource: null, externalId: null,
    });
    expect(shown.body.instances).toEqual([expect.objectContaining({ taskId, state: 'idle' })]);
    expect(existsSync(join(sandbox.home, '.tcorc'))).toBe(false);

    expect(sandbox.json('start', taskId).status).toBe(0);
    expect(sandbox.json<Shown>('show', taskId).body.instances[0].state).toBe('running');

    expect(sandbox.json('comment', taskId, '途中').status).toBe(0);
    const commented = sandbox.json<Shown>('show', taskId, '--date', today).body;
    expect(commented.instances[0].comments.map(comment => comment.text)).toEqual(['途中']);

    const human = sandbox.run('show', taskId);
    expect(human.status).toBe(0);
    expect(human.stdout).toContain('e2e show');
    expect(human.stdout).toMatch(/running \d{2}:\d{2}.*💬1/);

    const missing = sandbox.json<{ success: boolean; error: string }>('show', 'tc-task-missing');
    expect(missing).toEqual({ status: 1, body: { success: false, error: 'Task not found: tc-task-missing', code: 'not_found' } });
  });

  it('add → edit で表示名・時刻・見積・プロジェクト → show に出る → edit --body で本文だけ変わる → edit --no-time で時刻が消える', () => {
    type Shown = { name: string; frontmatter: Record<string, unknown>; body: string; scheduledTime: string | null; estimatedMinutes: number | null; project: string | null };
    type Edited = { success: boolean; action: string; changed: string[]; before: Record<string, unknown>; after: Record<string, unknown> };
    const taskId = sandbox.json<{ taskId: string }>('add', 'e2e edit', '--date', DATE, '--time', '08:00', '--remind', '5').body.taskId;
    const notePath = sandbox.path('TaskChute', 'Task', 'e2e edit.md');

    const edited = sandbox.json<Edited>('edit', taskId, '--title', '表示名', '--time', '9:30', '--estimate', '25', '--project', 'Proj');
    expect(edited.status).toBe(0);
    expect(edited.body).toMatchObject({
      success: true, action: 'edit', changed: ['title', 'scheduled_time', 'estimatedMinutes', 'project'],
      before: { title: null, scheduledTime: '08:00', estimatedMinutes: null, project: null },
      after: { title: '表示名', scheduledTime: '09:30', estimatedMinutes: 25, project: 'Proj' },
    });
    const shown = sandbox.json<Shown>('show', taskId, '--date', DATE).body;
    expect(shown).toMatchObject({ name: 'e2e edit', scheduledTime: '09:30', estimatedMinutes: 25, project: 'Proj', body: '\n# e2e edit\n' });
    expect(Object.keys(shown.frontmatter)).toEqual(['target_date', 'taskId', 'tags', 'scheduled_time', 'reminder_time', 'title', 'estimatedMinutes', 'project']);
    expect(shown.frontmatter).toMatchObject({ title: '表示名', reminder_time: '07:55' });

    const frontmatter = readFileSync(notePath, 'utf8').split('\n---\n')[0];
    const bodyFile = join(sandbox.root, 'body.md');
    writeFileSync(bodyFile, '# 新しい本文\n\n- 手順 1\n');
    const replaced = sandbox.json<Edited>('edit', taskId, '--body-file', bodyFile);
    expect(replaced.body).toMatchObject({ changed: ['body'], before: { bodyLength: 12, bodyHead: ['# e2e edit'] }, after: { bodyLength: 16, bodyHead: ['# 新しい本文', '', '- 手順 1'] } });
    expect(readFileSync(notePath, 'utf8')).toBe(`${frontmatter}\n---\n# 新しい本文\n\n- 手順 1\n`);
    expect(sandbox.json<Shown>('show', taskId, '--date', DATE).body.body).toBe('# 新しい本文\n\n- 手順 1\n');

    const piped = runTco(sandbox, ['edit', taskId, '--body-file', '-', '--json'], '\uFEFFfrom stdin\n');
    expect(piped.status).toBe(0);
    expect(readFileSync(notePath, 'utf8')).toBe(`${frontmatter}\n---\nfrom stdin\n`);

    expect(sandbox.json('edit', taskId, '--no-time').status).toBe(0);
    const cleared = sandbox.json<Shown>('show', taskId, '--date', DATE).body;
    expect(cleared.scheduledTime).toBeNull();
    expect(cleared.frontmatter).not.toHaveProperty('scheduled_time');
    expect(cleared.frontmatter).toHaveProperty('reminder_time', '07:55');

    const again = sandbox.json<Edited>('edit', taskId, '--no-time');
    expect(again).toMatchObject({ status: 0, body: { changed: [] } });

    const both = sandbox.json<{ success: boolean; error: string }>('edit', taskId, '--time', '10:00', '--no-time');
    expect(both).toEqual({ status: 1, body: { success: false, error: '--time and --no-time cannot be used together.', code: 'invalid_argument' } });
    const none = sandbox.run('edit', taskId);
    expect(none.status).toBe(1);
    expect(none.stderr).toContain('Nothing to edit');
    expect(none.stderr).toContain('the file name does not change');

    const human = sandbox.run('edit', taskId, '--title', '別名');
    expect(human.stdout).toContain('title: 表示名 → 別名');
    expect(existsSync(notePath)).toBe(true);
  });

  it('add → start → stop --comment → log --json に 1 件とコメントと summary → log --month に今日、log は何も書かない', () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(new Date());
    const month = today.slice(0, 7);
    type Logged = { success: boolean; date: string; executions: Array<Record<string, unknown>>; summary: Record<string, unknown>; summarySource: string };
    type Monthly = { success: boolean; month: string; days: Array<{ date: string; summary: Record<string, unknown>; executionCount: number }>; total: Record<string, unknown> };

    const empty = sandbox.json<Logged>('log');
    expect(empty).toEqual({ status: 0, body: {
      success: true, date: today, executions: [],
      summary: { totalMinutes: 0, totalTasks: null, completedTasks: 0, procrastinatedTasks: 0, completionRate: 0 }, summarySource: 'computed',
    } });
    expect(existsSync(join(sandbox.home, '.tcorc'))).toBe(false);

    const taskId = sandbox.json<{ taskId: string }>('add', 'e2e log', '--date', today).body.taskId;
    expect(sandbox.json('start', taskId).status).toBe(0);
    const stopped = sandbox.json<{ startTime: string; stopTime: string; durationSec: number }>('stop', taskId, '--comment', 'ログに出る').body;
    const minutes = Math.floor(stopped.durationSec / 60);

    const logged = sandbox.json<Logged>('log', today);
    expect(logged.status).toBe(0);
    expect(logged.body.executions).toEqual([{
      instanceId: expect.any(String) as string, taskId, taskTitle: 'e2e log', taskPath: 'TaskChute/Task/e2e log.md',
      slotKey: expect.any(String) as string, startTime: stopped.startTime, stopTime: stopped.stopTime,
      durationSec: stopped.durationSec, actualMinutes: minutes, isCompleted: true,
      executionComment: 'ログに出る', focusLevel: null, energyLevel: null,
    }]);
    expect(logged.body.summary).toEqual({ totalMinutes: minutes, totalTasks: null, completedTasks: 1, procrastinatedTasks: 0, completionRate: 1 });
    expect(logged.body.summarySource).toBe('computed');

    const human = sandbox.run('log');
    expect(human.status).toBe(0);
    expect(human.stdout).toContain('e2e log');
    expect(human.stdout).toContain('ログに出る');
    expect(human.stdout).toContain(`Summary: ${minutes}m, 1 completed (computed)`);

    const before = readdirSync(sandbox.path('TaskChute', 'Log'), { recursive: true }).sort();
    const monthly = sandbox.json<Monthly>('log', '--month', month);
    expect(monthly.status).toBe(0);
    expect(monthly.body.days).toEqual([{ date: today, summary: logged.body.summary, executionCount: 1 }]);
    expect(monthly.body.total).toEqual({ totalMinutes: minutes, executionCount: 1, completedTasks: 1 });
    expect(readdirSync(sandbox.path('TaskChute', 'Log'), { recursive: true }).sort()).toEqual(before);
    expect(existsSync(sandbox.path('TaskChute', 'Log', `${month}-tasks.json`))).toBe(false);

    const both = sandbox.json<{ success: boolean; error: string }>('log', today, '--month', month);
    expect(both).toEqual({ status: 1, body: { success: false, error: 'Give either a date or --month, not both.', code: 'invalid_argument' } });
  });

  it('add → duplicate → list に 2 行（1 行は isDuplicate）→ start --instance で複製だけ running → stop --instance → 複製が done・元は idle のまま（LEV-747）→ 元も start・stop → start は断る → 両方 reset → 両方 idle', () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(new Date());
    const logDir = sandbox.path('TaskChute', 'Log');
    type Row = { taskId: string; instanceId: string; state: string; isDuplicate: boolean };
    const rows = (taskId: string): Array<[string, string, boolean]> => sandbox.json<{ tasks: Row[] }>('list', today).body.tasks
      .filter(task => task.taskId === taskId)
      .map((task): [string, string, boolean] => [task.instanceId, task.state, task.isDuplicate])
      .sort((a, b) => Number(a[2]) - Number(b[2]));

    const taskId = sandbox.json<{ taskId: string }>('add', 'e2e twice', '--date', today).body.taskId;
    const duplicated = sandbox.json<Record<string, unknown>>('duplicate', taskId, '--time', '23:30');
    expect(duplicated.status).toBe(0);
    const dupId = duplicated.body.instanceId as string;
    expect(duplicated.body).toEqual({
      success: true, action: 'duplicate', taskId, title: 'e2e twice', instanceId: dupId, sourceInstanceId: `${taskId}::${today}`,
      date: today, slotKey: '16:00-0:00', scheduledTime: '23:30',
    });
    expect(dupId).toMatch(new RegExp(`^${taskId}_${today}_dup-`));
    expect(rows(taskId)).toEqual([[`${taskId}::${today}`, 'idle', false], [dupId, 'idle', true]]);

    expect(sandbox.json('start', taskId, '--instance', dupId).body).toMatchObject({ success: true, instanceId: dupId });
    expect(rows(taskId)).toEqual(expect.arrayContaining([[`${taskId}::${today}`, 'idle', false], [dupId, 'running', true]]));
    const [record] = JSON.parse(readFileSync(join(logDir, 'running-task.json'), 'utf8')) as Array<Record<string, unknown>>;
    expect(record).toMatchObject({ instanceId: dupId, taskId, taskPath: 'TaskChute/Task/e2e twice.md' });

    const stopped = sandbox.json<Record<string, unknown>>('stop', taskId, '--instance', dupId);
    expect(stopped.body).toMatchObject({ success: true, instanceId: dupId });
    expect(rows(taskId)).toEqual([[`${taskId}::${today}`, 'idle', false], [dupId, 'done', true]]);

    expect(sandbox.json('start', taskId).body).toMatchObject({ success: true, instanceId: `${taskId}::${today}` });
    expect(sandbox.json('stop', taskId).body).toMatchObject({ success: true, instanceId: `${taskId}::${today}` });
    expect(rows(taskId)).toEqual([[`${taskId}::${today}`, 'done', false], [dupId, 'done', true]]);

    const again = sandbox.json<{ error: string }>('start', taskId);
    expect(again.status).toBe(1);
    expect(again.body.error).toContain(`tco duplicate ${taskId}\n  tco start ${taskId} --instance <instanceId printed by duplicate>`);

    const reset = sandbox.json<Record<string, unknown>>('reset', taskId, '--instance', dupId);
    expect(reset.status).toBe(0);
    expect(sandbox.json('reset', taskId).status).toBe(0);
    expect(rows(taskId)).toEqual([[`${taskId}::${today}`, 'idle', false], [dupId, 'idle', true]]);
  });

  it('doctor --json が見本 Vault とプラグインのフォルダを示し、何も書かない', () => {
    const doctor = sandbox.json<{
      success: boolean;
      vault: { path: string; source: string };
      plugin: { taskFolder: { path: string; exists: boolean } };
      checks: Array<{ id: string; ok: boolean }>;
      tco: { readonly: boolean };
    }>('doctor');

    expect(doctor.status).toBe(0);
    expect(doctor.body.success).toBe(true);
    expect(doctor.body.vault).toEqual(expect.objectContaining({ path: sandbox.vault, source: '--vault' }));
    expect(doctor.body.plugin.taskFolder).toEqual({ path: 'TaskChute/Task', exists: true });
    expect(doctor.body.checks.filter(check => !check.ok)).toEqual([]);
    expect(doctor.body.tco.readonly).toBe(false);
    expect(existsSync(join(sandbox.home, '.tcorc'))).toBe(false);
  });

  it('add --dry-run は書く予定だけ返し、list に出ず、ノートもできない', () => {
    const dry = sandbox.json<{ success: boolean; dryRun: boolean; taskId: string; plannedWrites: Array<{ op: string; path: string }> }>(
      'add', 'e2e dry', '--date', DATE, '--dry-run',
    );

    expect(dry.status).toBe(0);
    expect(dry.body).toEqual(expect.objectContaining({ success: true, dryRun: true }));
    expect(dry.body.plannedWrites).toEqual([
      { op: 'create', path: sandbox.path('TaskChute', 'Task', 'e2e dry.md'), bytes: expect.any(Number) },
    ]);
    expect(existsSync(sandbox.path('TaskChute', 'Task', 'e2e dry.md'))).toBe(false);
    expect(sandbox.json<ListBody>('list', DATE).body.tasks.map(task => task.taskId)).not.toContain(dry.body.taskId);

    const human = sandbox.run('add', 'e2e dry', '--date', DATE, '--dry-run');
    expect(human.status).toBe(0);
    expect(human.stdout).toMatch(/^\[dry-run\] Created task: e2e dry/);
    expect(human.stdout).toContain('Planned writes (1):');
  });

  it('TCO_READONLY=1 で start は exit 1（書かない）、list はいつもどおり動く', () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(new Date());
    const taskId = sandbox.json<{ taskId: string }>('add', 'e2e readonly', '--date', today).body.taskId;
    const runningTask = sandbox.path('TaskChute', 'Log', 'running-task.json');

    const start = sandbox.runWithEnv({ TCO_READONLY: '1' }, 'start', taskId, '--json');
    expect(start.status).toBe(1);
    const body = JSON.parse(start.stdout) as { success: boolean; error: string; plannedWrites: Array<{ op: string; path: string }> };
    expect(body.success).toBe(false);
    expect(body.error).toBe('TCO_READONLY is set; refusing to write');
    expect(body.plannedWrites).toContainEqual(expect.objectContaining({ op: 'write', path: runningTask }));
    expect(existsSync(runningTask)).toBe(false);

    const list = sandbox.runWithEnv({ TCO_READONLY: '1' }, 'list', today, '--json');
    expect(list.status).toBe(0);
    expect((JSON.parse(list.stdout) as ListBody).tasks).toContainEqual(expect.objectContaining({ taskId, state: 'idle' }));
  });

  it('ai_task: true のノート：start は exit 1 で何も書かない → start --timer-only で running → stop で done と warning。list と show に isAiTask', () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(new Date());
    const taskId = 'tc-task-e2e-ai';
    // The shape the plugin's add-task modal writes for an AI task (TaskCreationService.createTaskFile).
    writeFileSync(sandbox.path('TaskChute', 'Task', 'e2e ai.md'), [
      '---', `target_date: "${today}"`, `taskId: "${taskId}"`, 'tags:', '  - task', 'ai_task: true', 'ai_task_host: claude', '---',
      '', '# e2e ai', '', '## Prompt', '', '<!-- taskchute-ai-prompt:start -->', 'Say hello', '<!-- taskchute-ai-prompt:end -->', '',
    ].join('\n'));
    const logDir = sandbox.path('TaskChute', 'Log');
    const snapshot = (): Record<string, string> => Object.fromEntries(readdirSync(logDir).map(name => [name, readFileSync(join(logDir, name), 'utf8')]));
    const before = snapshot();

    const refused = sandbox.json<{ success: boolean; error: string; reason: string; isAiTask: boolean }>('start', taskId);
    expect(refused.status).toBe(1);
    expect(refused.body).toMatchObject({ success: false, reason: 'ai-task', isAiTask: true });
    expect(refused.body.error).toMatch(/^e2e ai is an AI task\. .*--timer-only to start the timer anyway\.$/);
    expect(snapshot()).toEqual(before);
    const human = sandbox.run('start', taskId);
    expect(human.status).toBe(1);
    expect(human.stderr).toContain('e2e ai is an AI task.');

    const started = sandbox.json<Record<string, unknown>>('start', taskId, '--timer-only');
    expect(started.status).toBe(0);
    expect(started.body).toMatchObject({ success: true, alreadyRunning: false, timerOnly: true, warning: expect.stringContaining('reset it to idle') });
    const listed = sandbox.json<{ tasks: Array<{ taskId: string; state: string; isAiTask: boolean }> }>('list', today).body.tasks;
    expect(listed).toContainEqual(expect.objectContaining({ taskId, state: 'running', isAiTask: true }));
    expect(listed.filter(task => task.taskId !== taskId).every(task => task.isAiTask === false)).toBe(true);
    expect(sandbox.run('list', today).stdout).toContain('🤖e2e ai');

    const stopped = sandbox.json<Record<string, unknown>>('stop', taskId);
    expect(stopped.status).toBe(0);
    expect(stopped.body).toMatchObject({ success: true, warning: 'The AI run (the terminal in the pane) is still running. Stop it with ■ or the tab\'s × in Obsidian.' });
    const shown = sandbox.json<{ isAiTask: boolean; instances: Array<{ state: string }> }>('show', taskId).body;
    expect(shown.isAiTask).toBe(true);
    expect(shown.instances.map(inst => inst.state)).toEqual(['done']);
  });
  it('add --ai：プラグインの形の AI ノートを作り、list と show に AI タスクとして出て、start は exit 1。AI のオプションだけなら exit 1', () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(new Date());
    const added = runTco(sandbox, ['add', 'e2e add ai', '--date', today, '--ai', '--host', 'codex', '--args', '--model "o 3"',
      '--cwd', 'repo', '--prompt-file', '-', '--json'], '# Goal\r\nTidy "the" inbox\n');
    expect(added.status).toBe(0);
    const body = JSON.parse(added.stdout) as { taskId: string; filePath: string };
    expect(body).toMatchObject({
      success: true,
      isAiTask: true,
      ai: { host: 'codex', args: ['--model', 'o 3'], cwd: 'repo', recipe: null, promptLength: '# Goal\nTidy "the" inbox'.length },
    });
    expect(readFileSync(sandbox.path(body.filePath), 'utf8')).toContain([
      'ai_task: true', 'ai_task_host: codex', 'ai_task_args:', '  - "--model"', '  - "o 3"', 'ai_task_cwd: "repo"', '---',
      '', '# e2e add ai', '', '## Prompt', '', '<!-- taskchute-ai-prompt:start -->', '\\# Goal', 'Tidy "the" inbox', '<!-- taskchute-ai-prompt:end -->', '',
    ].join('\n'));

    const listed = sandbox.json<{ tasks: Array<{ taskId: string; state: string; isAiTask: boolean }> }>('list', today).body.tasks;
    expect(listed).toContainEqual(expect.objectContaining({ taskId: body.taskId, state: 'idle', isAiTask: true }));
    const shown = sandbox.json<{ isAiTask: boolean; frontmatter: Record<string, unknown>; body: string }>('show', body.taskId).body;
    expect(shown.isAiTask).toBe(true);
    expect(shown.frontmatter).toMatchObject({ ai_task: true, ai_task_host: 'codex', ai_task_args: ['--model', 'o 3'], ai_task_cwd: 'repo' });
    expect(shown.body).toContain('<!-- taskchute-ai-prompt:start -->\n\\# Goal\nTidy "the" inbox\n<!-- taskchute-ai-prompt:end -->');

    const start = sandbox.json<Record<string, unknown>>('start', body.taskId);
    expect(start.status).toBe(1);
    expect(start.body).toMatchObject({ success: false, reason: 'ai-task', isAiTask: true });
    expect(existsSync(sandbox.path('TaskChute', 'Log', 'running-task.json'))).toBe(false);

    const human = sandbox.run('add', 'e2e add ai human', '--date', today, '--ai');
    expect(human.status).toBe(0);
    expect(human.stdout).toContain('AI task (claude): tco does not start it.');

    const notes = readdirSync(sandbox.path('TaskChute', 'Task')).sort();
    const refused = sandbox.json<{ success: boolean; error: string }>('add', 'e2e no ai', '--prompt', 'x', '--recipe', 'r');
    expect(refused).toEqual({ status: 1, body: { success: false, error: '--prompt, --recipe require --ai.', code: 'invalid_argument' } });
    expect(readdirSync(sandbox.path('TaskChute', 'Task')).sort()).toEqual(notes);
  });

  it('add --ai → show --json に ai、list --ai に出る。AI/Logs に置いた実行ログが show の lastAiRun と doctor の ai-logs に出て、どれも何も書かない', () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(new Date());
    const added = sandbox.json<{ taskId: string; filePath: string }>('add', 'e2e show ai', '--date', today, '--ai', '--host', 'cursor',
      '--args', '--fast', '--cwd', 'repo', '--prompt', '# Goal\nline two');
    expect(added.status).toBe(0);
    const { taskId, filePath } = added.body;
    const month = today.slice(0, 7);
    const logPath = `TaskChute/AI/Logs/${month}/${today.replace(/-/g, '')}-090000-e2e-show-ai.md`;
    mkdirSync(dirname(sandbox.path(logPath)), { recursive: true });
    writeFileSync(sandbox.path(logPath), ['---', `task_path: ${JSON.stringify(filePath)}`, 'task_name: "e2e show ai"', 'host: cursor',
      'status: succeeded', 'mode: terminal', `started_at: "${today}T00:00:00.000Z"`, `ended_at: "${today}T00:01:00.000Z"`, 'exit_code: 0',
      '---', '', '## Transcript', ''].join('\n'));
    const snapshot = (): Record<string, number> => Object.fromEntries(
      (readdirSync(sandbox.root, { recursive: true }) as string[]).map(path => [path, statSync(join(sandbox.root, path)).mtimeMs]));
    const before = snapshot();

    const shown = sandbox.json<{ ai: unknown; lastAiRun: unknown }>('show', taskId);
    expect(shown.status).toBe(0);
    expect(shown.body.ai).toEqual({
      host: 'cursor', args: ['--fast'], cwd: 'repo', recipe: null, prompt: '# Goal\nline two', promptMarkers: true, linked: null,
    });
    expect(shown.body.lastAiRun).toEqual({
      logPath, status: 'succeeded', mode: 'terminal', startedAt: `${today}T00:00:00.000Z`, endedAt: `${today}T00:01:00.000Z`,
      exitCode: 0, costUsd: null, numTurns: null, error: null, runId: null, outcome: null, summary: null, artifacts: [],
    });
    expect(sandbox.run('show', taskId).stdout).toContain('  host       cursor\n');

    const ai = sandbox.json<{ tasks: Array<{ taskId: string; aiHost?: string }> }>('list', today, '--ai').body.tasks;
    expect(ai).toEqual([expect.objectContaining({ taskId, aiHost: 'cursor' })]);
    const human = sandbox.json<{ tasks: Array<{ taskId: string }> }>('list', today, '--human').body.tasks;
    expect(human.map(task => task.taskId)).not.toContain(taskId);
    const both = sandbox.json<{ success: boolean }>('list', today, '--ai', '--human');
    expect(both).toEqual({ status: 1, body: { success: false, error: 'option \'--ai\' cannot be used with option \'--human\'', code: 'invalid_argument' } });

    const doctor = sandbox.json<{ checks: Array<{ id: string; ok: boolean; message: string }> }>('doctor');
    expect(doctor.status).toBe(0);
    expect(doctor.body.checks.filter(check => check.id.startsWith('ai-')).map(check => [check.id, check.ok, check.message])).toEqual([
      ['ai-setting', true, expect.stringContaining('aiTaskEnabled is not set')],
      ['ai-logs', true, 'TaskChute/AI/Logs: 1 month folder(s), 1 run note(s)'],
      ['ai-tasks', true, expect.stringMatching(/^1 AI task note\(s\): 0 linked/)],
      ['ai-prompt-markers', true, 'No AI task note has incomplete prompt markers'],
      ['ai-host', true, 'No AI task note lacks a known ai_task_host (claude, codex, cursor, antigravity)'],
    ]);
    expect(snapshot()).toEqual(before);
  });

  it('add --ai --host antigravity → show / list --ai / doctor、edit --host antigravity が動く', () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(new Date());
    const added = sandbox.json<{ taskId: string; filePath: string; ai: { host: string } }>(
      'add', 'e2e antigravity ai', '--date', today, '--ai', '--host', 'antigravity', '--prompt', 'Run with antigravity');
    expect(added.status).toBe(0);
    expect(added.body.ai.host).toBe('antigravity');
    const { taskId, filePath } = added.body;
    expect(readFileSync(sandbox.path(filePath), 'utf8')).toContain('ai_task: true\nai_task_host: antigravity\n');

    const shown = sandbox.json<{ ai: { host: string } }>('show', taskId);
    expect(shown.status).toBe(0);
    expect(shown.body.ai.host).toBe('antigravity');
    expect(sandbox.run('show', taskId).stdout).toContain('  host       antigravity\n');

    const ai = sandbox.json<{ tasks: Array<{ taskId: string; aiHost?: string }> }>('list', today, '--ai').body.tasks;
    expect(ai).toContainEqual(expect.objectContaining({ taskId, aiHost: 'antigravity' }));

    const doctor = sandbox.json<{ checks: Array<{ id: string; ok: boolean; message: string }> }>('doctor');
    expect(doctor.status).toBe(0);
    expect(doctor.body.checks.find(check => check.id === 'ai-host')).toEqual({
      id: 'ai-host',
      ok: true,
      message: 'No AI task note lacks a known ai_task_host (claude, codex, cursor, antigravity)',
    });

    const otherId = sandbox.json<{ taskId: string }>('add', 'e2e edit to antigravity', '--date', today, '--ai', '--host', 'claude').body.taskId;
    const edited = sandbox.json<{ changed: string[]; ai: { host: string } }>('edit', otherId, '--host', 'antigravity');
    expect(edited.status).toBe(0);
    expect(edited.body).toMatchObject({ changed: ['ai_task_host'], ai: { host: 'antigravity' } });
    expect(sandbox.json<{ ai: { host: string } }>('show', otherId).body.ai.host).toBe('antigravity');

    expect(sandbox.run('add', '--help').stdout.replace(/\s+/g, ' ')).toContain('claude, codex, cursor or antigravity (default: claude)');
    expect(sandbox.run('edit', '--help').stdout.replace(/\s+/g, ' ')).toContain('claude, codex, cursor or antigravity');
  });

  it('add --ai → ai schedule → show に予定時刻と今日 → もう一度で changed: false → start --timer-only → ai schedule は exit 1', () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(new Date());
    const yesterday = new Date(`${today}T00:00:00Z`);
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    const added = sandbox.json<{ taskId: string; filePath: string }>('add', 'e2e schedule ai', '--date', yesterday.toISOString().slice(0, 10),
      '--ai', '--prompt', 'Summarize');
    expect(added.status).toBe(0);
    const { taskId, filePath } = added.body;
    const note = 'If Obsidian is open and Pro is enabled, the plugin starts it within 60 seconds, once a day. tco does not start it.';

    const scheduled = sandbox.json<Record<string, unknown>>('ai', 'schedule', taskId, '--at', '23:59');
    expect(scheduled).toEqual({ status: 0, body: {
      success: true, action: 'ai-schedule', taskId, date: today, scheduledTime: '23:59', changed: true, note,
    } });
    const shown = sandbox.json<{ scheduledTime: string; targetDate: string; shownOnDate: boolean }>('show', taskId).body;
    expect(shown).toMatchObject({ scheduledTime: '23:59', targetDate: today, shownOnDate: true });
    const written = readFileSync(sandbox.path(filePath), 'utf8');

    const again = sandbox.json<Record<string, unknown>>('ai', 'schedule', taskId, '--at', '23:59');
    expect(again.body).toMatchObject({ success: true, changed: false });
    expect(readFileSync(sandbox.path(filePath), 'utf8')).toBe(written);
    expect(sandbox.run('ai', 'schedule', taskId, '--at', '23:59').stdout).toContain(note);
    // commander wraps the help at 80 columns.
    expect(sandbox.run('ai', 'schedule', '--help').stdout.replace(/\s+/g, ' ')).toContain(note);

    expect(sandbox.json('start', taskId, '--timer-only').status).toBe(0);
    const refused = sandbox.json<Record<string, unknown>>('ai', 'schedule', taskId);
    expect(refused).toEqual({ status: 1, body: {
      success: false, error: 'e2e schedule ai already has a run today; the plugin starts a scheduled AI task once a day.', code: 'conflict',
    } });
    expect(readFileSync(sandbox.path(filePath), 'utf8')).toBe(written);
  });

  it('add --ai → AI/Logs に置いた実行ログ 3 件（1 件は壊れている）→ ai logs --json に新しい順の 2 件と合計、--task と --date で絞れ、何も書かない', () => {
    const month = '2026-11';
    const added = sandbox.json<{ taskId: string; filePath: string }>('add', 'e2e logs ai', '--date', `${month}-20`, '--ai', '--prompt', 'Summarize');
    expect(added.status).toBe(0);
    const { taskId, filePath } = added.body;
    const logDir = sandbox.path('TaskChute', 'AI', 'Logs', month);
    mkdirSync(logDir, { recursive: true });
    // The frontmatter as the plugin's AiTaskLogWriter.composeFrontmatter writes it; started_at is 09:00 / 10:00 in Asia/Tokyo.
    writeFileSync(join(logDir, '20261120-090000-e2e-logs-ai.md'), ['---', `task_path: ${JSON.stringify(filePath)}`, 'task_name: "e2e logs ai"',
      'host: codex', 'status: succeeded', 'started_at: "2026-11-20T00:00:00.000Z"', 'ended_at: "2026-11-20T00:02:00.000Z"', 'exit_code: 0',
      'cost_usd: 0.25', 'num_turns: 4', '---', '', '## Transcript', ''].join('\n'));
    writeFileSync(join(logDir, '20261121-100000-other.md'), ['---', 'task_path: "TaskChute/Task/other.md"', 'task_name: "other"',
      'host: claude', 'status: failed', 'mode: terminal', 'started_at: "2026-11-21T01:00:00.000Z"', 'ended_at: "2026-11-21T01:00:30.000Z"',
      'exit_code: 1', 'error: "boom"', '---', ''].join('\n'));
    writeFileSync(join(logDir, '20261122-100000-broken.md'), '---\nstatus: [running\n---\n');
    const snapshot = (): Record<string, number> => Object.fromEntries(
      (readdirSync(sandbox.root, { recursive: true }) as string[]).map(path => [path, statSync(join(sandbox.root, path)).mtimeMs]));
    const before = snapshot();

    const listed = sandbox.run('ai', 'logs', '--month', month, '--json');
    expect(listed.status).toBe(0);
    expect(listed.stderr).toContain('Warning: skipped 1 AI run log');
    const body = JSON.parse(listed.stdout) as { month: string; runs: Array<Record<string, unknown>>; count: number; total: unknown };
    expect(body.month).toBe(month);
    expect(body.count).toBe(2);
    expect(body.runs.map(run => [run.taskName, run.taskId, run.status, run.durationSec, run.costUsd])).toEqual([
      ['other', null, 'failed', 30, null], ['e2e logs ai', taskId, 'succeeded', 120, 0.25],
    ]);
    expect(body.total).toEqual({ runs: 2, succeeded: 1, failed: 1, stopped: 0, interrupted: 0, costUsd: 0.25, durationSec: 150 });

    expect(sandbox.json<{ count: number }>('ai', 'logs', '--month', month, '--task', taskId).body.count).toBe(1);
    expect(sandbox.json<{ date: string; count: number }>('ai', 'logs', '--date', `${month}-21`).body).toMatchObject({ month, date: `${month}-21`, count: 1 });
    expect(sandbox.json('ai', 'logs', '--date', `${month}-21`, '--month', month)).toEqual({
      status: 1, body: { success: false, error: 'Give either --date or --month, not both.', code: 'invalid_argument' },
    });
    const table = sandbox.run('ai', 'logs', '--month', month, '--limit', '1').stdout;
    expect(table).toContain('AI runs in 2026-11 (1 of 2, newest first):');
    expect(table).toContain('Total: 2 runs (1 succeeded, 1 failed, 0 stopped, 0 interrupted), 3m, $0.25');
    expect(snapshot()).toEqual(before);
  });

  it('add → edit --ai --prompt → show --json に ai → edit --prompt-file - → 反映 → edit --no-ai → show の ai が null、本文は残る', () => {
    const taskId = sandbox.json<{ taskId: string }>('add', 'e2e edit ai', '--date', DATE).body.taskId;
    const notePath = sandbox.path('TaskChute', 'Task', 'e2e edit ai.md');
    const start = '<!-- taskchute-ai-prompt:start -->';
    const end = '<!-- taskchute-ai-prompt:end -->';

    const toAi = sandbox.json<Record<string, unknown>>('edit', taskId, '--ai', '--host', 'codex', '--args', '--model "o 3"', '--prompt', '# Goal\nfirst');
    expect(toAi.status).toBe(0);
    expect(toAi.body).toMatchObject({ success: true, changed: ['ai_task', 'ai_task_host', 'ai_task_args', 'body'] });
    const ai = { host: 'codex', args: ['--model', 'o 3'], cwd: null, recipe: null, promptLength: '# Goal\nfirst'.length };
    expect(toAi.body.ai).toEqual(ai);
    expect(sandbox.json('show', taskId, '--date', DATE).body).toMatchObject({
      isAiTask: true, ai: { host: 'codex', args: ['--model', 'o 3'], cwd: null, recipe: null, prompt: '# Goal\nfirst', promptMarkers: true },
    });
    expect(readFileSync(notePath, 'utf8')).toContain(
      `ai_task: true\nai_task_host: codex\nai_task_args:\n  - "--model"\n  - "o 3"\n---\n\n# e2e edit ai\n\n## Prompt\n\n${start}\n\\# Goal\nfirst\n${end}\n`);

    const fromStdin = runTco(sandbox, ['edit', taskId, '--prompt-file', '-', '--json'], 'second\r\nline\n');
    expect(fromStdin.status).toBe(0);
    expect(JSON.parse(fromStdin.stdout)).toMatchObject({ changed: ['body'], ai: { ...ai, promptLength: 'second\nline'.length } });
    expect(readFileSync(notePath, 'utf8')).toContain(`${start}\nsecond\nline\n${end}`);
    expect(sandbox.json('show', taskId, '--date', DATE).body).toMatchObject({ ai: { prompt: 'second\nline' } });

    const body = readFileSync(notePath, 'utf8').split('\n---\n')[1];
    const toHuman = sandbox.json<Record<string, unknown>>('edit', taskId, '--no-ai');
    expect(toHuman).toMatchObject({ status: 0, body: { changed: ['ai_task', 'ai_task_host', 'ai_task_args'], ai: null } });
    expect(sandbox.json('show', taskId, '--date', DATE).body).toMatchObject({ isAiTask: false, ai: null });
    expect(readFileSync(notePath, 'utf8').split('\n---\n')[1]).toBe(body);
    expect(readFileSync(notePath, 'utf8')).not.toContain('ai_task');

    const refused = sandbox.json('edit', taskId, '--prompt', 'x');
    expect(refused).toEqual({ status: 1, body: { success: false, error: 'The note is not an AI task (ai_task: true); add --ai to make it one.', code: 'ai_task' } });

    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(new Date());
    const dueId = sandbox.json<{ taskId: string }>('add', 'e2e edit ai due', '--date', today, '--time', '00:00').body.taskId;
    const due = sandbox.json<{ warning?: string }>('edit', dueId, '--ai');
    expect(due.status).toBe(0);
    expect(due.body.warning).toMatch(/^This task has scheduled_time 00:00 earlier than now; .*within 60 seconds\./);
  });

  it('add --ai → ai link --to 既存の人間タスク → show の ai.linked と doctor の linked → もう一度で changed: false → ai unlink で linked null', () => {
    const added = sandbox.json<{ taskId: string; filePath: string }>('add', 'e2e link ai', '--date', DATE, '--ai', '--prompt', 'Summarize');
    expect(added.status).toBe(0);
    const { taskId, filePath } = added.body;
    const before = readFileSync(sandbox.path(filePath), 'utf8');
    const linked = { enabled: true, taskTitle: 'daily-task', matchType: 'exact' };

    const link = sandbox.json<Record<string, unknown>>('ai', 'link', taskId, '--to', 'daily-task');
    expect(link).toMatchObject({ status: 0, body: {
      success: true, action: 'ai-link', taskId, linked, changed: true,
      matchedHumanTasks: [{ taskId: 'tc-task-daily-001', title: 'daily-task' }],
      warning: expect.stringMatching(/^e2e link ai is not a routine\. /),
    } });
    const written = readFileSync(sandbox.path(filePath), 'utf8');
    expect(written).toBe(before.replace(/\n---\n/, '\nobsidian_sync:\n  enabled: true\n  taskTitle: daily-task\n  matchType: exact\n---\n'));
    expect(sandbox.json<{ ai: { linked: unknown } }>('show', taskId).body.ai.linked).toEqual(linked);
    const doctor = sandbox.json<{ checks: Array<{ id: string; message: string }> }>('doctor').body;
    expect(doctor.checks.find(check => check.id === 'ai-tasks')?.message).toMatch(/^1 AI task note\(s\): 1 linked/);
    // A linked note starts with its human task, so the plugin's automatic run (ai schedule) leaves it out.
    const scheduled = sandbox.json<{ success: boolean; error: string }>('ai', 'schedule', taskId, '--at', '23:59');
    expect(scheduled.status).toBe(1);
    expect(scheduled.body.error).toMatch(/^e2e link ai is linked to a human task \(obsidian_sync\)/);
    expect(readFileSync(sandbox.path(filePath), 'utf8')).toBe(written);

    expect(sandbox.json('ai', 'link', taskId, '--to', 'daily-task').body).toMatchObject({ success: true, changed: false });
    expect(readFileSync(sandbox.path(filePath), 'utf8')).toBe(written);
    expect(sandbox.json('ai', 'link', 'tc-task-daily-001', '--to', 'x')).toEqual({
      status: 1, body: { success: false, error: 'daily-task is not an AI task.', code: 'ai_task' },
    });

    const unlink = sandbox.json<Record<string, unknown>>('ai', 'unlink', taskId);
    expect(unlink).toEqual({ status: 0, body: {
      success: true, action: 'ai-unlink', taskId, linked: null, matchedHumanTasks: [], changed: true,
    } });
    expect(readFileSync(sandbox.path(filePath), 'utf8')).toBe(before);
    expect(sandbox.json<{ ai: { linked: unknown } }>('show', taskId).body.ai.linked).toBeNull();
    expect(sandbox.json('ai', 'unlink', taskId).body).toMatchObject({ success: true, changed: false });
  });
});
