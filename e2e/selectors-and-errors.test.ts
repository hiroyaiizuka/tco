import { writeFileSync } from 'node:fs';
import { Sandbox } from './tco';

describe('tco task selectors and error codes E2E (LEV-475)', () => {
  let sandbox: Sandbox;

  beforeEach(() => {
    sandbox = new Sandbox();
  });

  afterEach(() => {
    sandbox.dispose();
  });

  it('running selector: start → show/comment/stop running, plus not_found and ambiguous with candidates', () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(new Date());

    // 0 running -> not_found
    const none = sandbox.json<{ success: boolean; code: string; error: string }>('stop', 'running');
    expect(none.status).toBe(1);
    expect(none.body).toEqual({
      success: false,
      error: 'No task is currently running.',
      code: 'not_found',
    });

    // Add and start one task
    const taskA = sandbox.json<{ taskId: string }>('add', 'E2E Task A', '--date', today).body.taskId;
    expect(sandbox.json('start', taskA).status).toBe(0);

    // show running, comment running, stop running
    const shown = sandbox.json<{ success: boolean; taskId: string }>('show', 'running');
    expect(shown.status).toBe(0);
    expect(shown.body.taskId).toBe(taskA);

    const commented = sandbox.json<{ success: boolean; taskId: string }>('comment', 'running', 'working on A');
    expect(commented.status).toBe(0);
    expect(commented.body.taskId).toBe(taskA);

    const stopped = sandbox.json<{ success: boolean; taskId: string }>('stop', 'running');
    expect(stopped.status).toBe(0);
    expect(stopped.body.taskId).toBe(taskA);

    // 2 running tasks -> ambiguous + candidates
    const taskB = sandbox.json<{ taskId: string }>('add', 'E2E Task B', '--date', today).body.taskId;
    const taskC = sandbox.json<{ taskId: string }>('add', 'E2E Task C', '--date', today).body.taskId;
    expect(sandbox.json('start', taskB).status).toBe(0);
    expect(sandbox.json('start', taskC).status).toBe(0);

    const ambig = sandbox.json<{ success: boolean; code: string; candidates: Array<{ taskId: string; title: string }> }>('stop', 'running');
    expect(ambig.status).toBe(1);
    expect(ambig.body.success).toBe(false);
    expect(ambig.body.code).toBe('ambiguous');
    expect(ambig.body.candidates.map(c => c.taskId)).toEqual([taskB, taskC]);
  });

  it('title:<name> selector: add → show/edit/delete/restore by title:, duplicate dedup, and ambiguous with candidates', () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(new Date());
    const taskId = sandbox.json<{ taskId: string }>('add', 'リリース準備', '--date', today).body.taskId;

    // Duplicate same task on today -> still resolves uniquely by title:
    expect(sandbox.json('duplicate', 'title:リリース準備').status).toBe(0);
    const shown = sandbox.json<{ success: boolean; taskId: string }>('show', 'title:リリース準備');
    expect(shown.status).toBe(0);
    expect(shown.body.taskId).toBe(taskId);

    // Edit display title via title:, then resolve via new display title
    const edited = sandbox.json<{ success: boolean; taskId: string }>('edit', 'title:リリース準備', '--title', '出荷チェック');
    expect(edited.status).toBe(0);
    expect(edited.body.taskId).toBe(taskId);

    // Temporary delete and restore by title: (Stage 2 fallback)
    expect(sandbox.json('delete', 'title:出荷チェック').status).toBe(0);
    const restored = sandbox.json<{ success: boolean; taskId: string }>('restore', 'title:出荷チェック');
    expect(restored.status).toBe(0);
    expect(restored.body.taskId).toBe(taskId);

    // Ambiguous when 2 distinct tasks share the same display title
    const task2 = sandbox.json<{ taskId: string }>('add', '別のファイル名', '--date', today).body.taskId;
    expect(sandbox.json('edit', task2, '--title', '出荷チェック').status).toBe(0);
    const ambig = sandbox.json<{ success: boolean; code: string; candidates: Array<{ taskId: string; title: string }> }>('show', 'title:出荷チェック');
    expect(ambig.status).toBe(1);
    expect(ambig.body.code).toBe('ambiguous');
    expect(ambig.body.candidates.map(c => c.taskId).sort()).toEqual([taskId, task2].sort());

    // Missing title -> not_found; empty title: -> invalid_argument
    expect(sandbox.json('show', 'title:存在しないタスク')).toMatchObject({ status: 1, body: { success: false, code: 'not_found' } });
    expect(sandbox.json('show', 'title:')).toMatchObject({ status: 1, body: { success: false, code: 'invalid_argument' } });
  });

  it('returns machine-readable error codes in --json across error classes', () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(new Date());

    // invalid_argument (commander + selector)
    expect(sandbox.json('no-such-cmd')).toMatchObject({ status: 1, body: { success: false, code: 'invalid_argument' } });
    expect(sandbox.json('show', 'bad-selector')).toMatchObject({ status: 1, body: { success: false, code: 'invalid_argument' } });

    // readonly
    const ro = sandbox.runWithEnv({ TCO_READONLY: '1' }, 'add', 'Readonly test', '--json');
    expect(ro.status).toBe(1);
    expect(JSON.parse(ro.stdout)).toMatchObject({ success: false, code: 'readonly', plannedWrites: expect.any(Array) });

    // ai_task
    const aiId = sandbox.json<{ taskId: string }>('add', 'AI E2E', '--date', today, '--ai').body.taskId;
    expect(sandbox.json('start', aiId)).toMatchObject({
      status: 1,
      body: { success: false, code: 'ai_task', reason: 'ai-task', isAiTask: true },
    });

    // goal_feature_off
    expect(sandbox.json('goal', 'show', 'Any')).toMatchObject({ status: 1, body: { success: false, code: 'goal_feature_off' } });

    // conflict
    const humanId = sandbox.json<{ taskId: string }>('add', 'Idle task', '--date', today).body.taskId;
    expect(sandbox.json('stop', humanId)).toMatchObject({ status: 1, body: { success: false, code: 'conflict' } });

    // io_error
    writeFileSync(sandbox.path('TaskChute', 'Log', 'running-task.json'), '{not-json');
    expect(sandbox.json('stop', humanId)).toMatchObject({ status: 1, body: { success: false, code: 'io_error' } });
  });
});
