import { runCli } from '../../src/cli';
import { processFrontMatter } from '../../src/utils/obsidianFrontmatter';
import { serializeTaskActions, type TaskAction } from '../../src/utils/taskActions';
import { ExecutionSandbox } from './execution-sandbox';

const DAY = '2026-02-26';

describe('tco add / edit / show task_actions (LEV-477)', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
  });
  afterEach(async () => {
    await box.tearDown();
  });

  async function tco(
    ...args: string[]
  ): Promise<{ exitCode: number | undefined; body: Record<string, unknown>; text: string }> {
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);
    log.mockClear();
    exit.mockClear();
    await runCli(['node', 'tco', ...args, '--vault', box.vault, '--json']);
    const printed = log.mock.calls.at(-1)?.[0] as string | undefined;
    return {
      exitCode: (exit.mock.calls[0] as [number] | undefined)?.[0],
      body: printed ? (JSON.parse(printed) as Record<string, unknown>) : {},
      text: printed ?? '',
    };
  }

  async function tcoHuman(...args: string[]): Promise<{ exitCode: number | undefined; out: string }> {
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);
    log.mockClear();
    exit.mockClear();
    await runCli(['node', 'tco', ...args, '--vault', box.vault]);
    return {
      exitCode: (exit.mock.calls[0] as [number] | undefined)?.[0],
      out: log.mock.calls.map(c => String(c[0])).join('\n'),
    };
  }

  async function addAiTask(name: string): Promise<string> {
    const res = await tco('add', name, '--date', DAY, '--ai', '--prompt', 'Do work');
    expect(res.exitCode).toBeUndefined();
    return res.body.taskId as string;
  }

  it('add writes task_actions in exact CLI order (default omits open_in, browser writes open_in) and show returns them', async () => {
    const aiId = await addAiTask('議事録AI');

    const added = await tco(
      'add', '朝会', '--date', DAY,
      '--action-url', 'https://zoom.us/j/123', '--open-in', 'browser',
      '--action-ai', 'title:議事録AI',
      '--action-url', 'https://example.com/agenda',
    );
    expect(added.exitCode).toBeUndefined();
    const expected: TaskAction[] = [
      { type: 'open_url', url: 'https://zoom.us/j/123', openIn: 'browser' },
      { type: 'run_ai_task', taskId: aiId },
      { type: 'open_url', url: 'https://example.com/agenda', openIn: 'obsidian' },
    ];
    expect(added.body.actions).toEqual(expected);

    const raw = await box.readText(added.body.filePath as string);
    expect(raw).toContain([
      'task_actions:',
      '  - type: open_url',
      '    url: https://zoom.us/j/123',
      '    open_in: browser',
      '  - type: run_ai_task',
      `    taskId: ${aiId}`,
      '  - type: open_url',
      '    url: https://example.com/agenda',
    ].join('\n'));
    // Default obsidian must not write open_in
    expect(raw).not.toContain('open_in: obsidian');

    // Matches Obsidian's processFrontMatter byte-for-byte on the task_actions block
    const viaObsidian = processFrontMatter(raw, fm => {
      fm.task_actions = serializeTaskActions(expected);
    });
    expect(raw).toContain(viaObsidian.slice(viaObsidian.indexOf('task_actions:'), viaObsidian.indexOf('\n---\n')));

    const shown = await tco('show', added.body.taskId as string, '--date', DAY);
    expect(shown.exitCode).toBeUndefined();
    expect(shown.body.actions).toEqual(expected);

    const shownHuman = await tcoHuman('show', added.body.taskId as string, '--date', DAY);
    expect(shownHuman.out).toContain('actions    open_url https://zoom.us/j/123 (browser), run_ai_task ');
  });

  it('add without actions omits actions field from JSON and human output', async () => {
    const added = await tco('add', '通常タスク', '--date', DAY);
    expect(added.exitCode).toBeUndefined();
    expect('actions' in added.body).toBe(false);

    const addedHuman = await tcoHuman('add', '通常タスク2', '--date', DAY);
    expect(addedHuman.out).not.toContain('Actions:');
  });

  it('edit sets, replaces, stays idempotent on repeat (even under TCO_READONLY=1), and --no-action removes only task_actions byte-for-byte', async () => {
    const aiId = await addAiTask('要約AI');
    const notePath = 'TaskChute/Task/custom-note.md';
    const originalNote = [
      '---',
      '# keep this comment',
      'taskId: tc-task-preserve-001',
      `target_date: ${DAY}`,
      'scheduled_time: 09:30',
      'tags:',
      '  - task',
      '---',
      '',
      '# Keep body',
      'Exact bytes!',
      '',
    ].join('\n');
    await box.write(notePath, originalNote);

    const set1 = await tco('edit', 'tc-task-preserve-001', '--action-url', 'https://example.com/doc');
    expect(set1.exitCode).toBeUndefined();
    expect(set1.body).toMatchObject({
      success: true,
      changed: ['task_actions'],
      before: { actions: [] },
      after: { actions: [{ type: 'open_url', url: 'https://example.com/doc', openIn: 'obsidian' }] },
      actions: [{ type: 'open_url', url: 'https://example.com/doc', openIn: 'obsidian' }],
    });
    const afterSet1 = await box.readText(notePath);
    expect(afterSet1).toBe(originalNote.replace(
      '\n---\n',
      '\ntask_actions:\n  - type: open_url\n    url: https://example.com/doc\n---\n',
    ));

    // Idempotent repeat under TCO_READONLY=1 writes nothing and exits 0
    process.env.TCO_READONLY = '1';
    try {
      const repeat = await tco('edit', 'tc-task-preserve-001', '--action-url', 'https://example.com/doc');
      expect(repeat.exitCode).toBeUndefined();
      expect(repeat.body).toMatchObject({
        success: true,
        changed: [],
        actions: [{ type: 'open_url', url: 'https://example.com/doc', openIn: 'obsidian' }],
      });
      expect(await box.readText(notePath)).toBe(afterSet1);
    } finally {
      delete process.env.TCO_READONLY;
    }

    // Replace with browser URL + AI task
    const replaced = await tco(
      'edit', 'tc-task-preserve-001',
      '--action-url', 'https://zoom.us/j/999', '--open-in', 'browser',
      '--action-ai', aiId,
    );
    expect(replaced.exitCode).toBeUndefined();
    expect(replaced.body).toMatchObject({
      changed: ['task_actions'],
      actions: [
        { type: 'open_url', url: 'https://zoom.us/j/999', openIn: 'browser' },
        { type: 'run_ai_task', taskId: aiId },
      ],
    });

    // --no-action restores the original note byte-for-byte!
    const cleared = await tco('edit', 'tc-task-preserve-001', '--no-action');
    expect(cleared.exitCode).toBeUndefined();
    expect(cleared.body).toMatchObject({
      changed: ['task_actions'],
      after: { actions: [] },
      actions: [],
    });
    expect(await box.readText(notePath)).toBe(originalNote);

    // Repeating --no-action when absent is a no-op even under TCO_READONLY=1
    process.env.TCO_READONLY = '1';
    try {
      const clearedAgain = await tco('edit', 'tc-task-preserve-001', '--no-action');
      expect(clearedAgain.exitCode).toBeUndefined();
      expect(clearedAgain.body).toMatchObject({ success: true, changed: [], actions: [] });
    } finally {
      delete process.env.TCO_READONLY;
    }
  });

  it('refuses invalid targets, non-AI tasks, self-reference, dangerous URLs, and flag conflicts without changing a single byte', async () => {
    const aiId = await addAiTask('SelfAI');
    const humanRes = await tco('add', 'HumanTask', '--date', DAY);
    const humanId = humanRes.body.taskId as string;
    const before = await box.files();

    const cases: Array<[string[], string]> = [
      [['add', 'BadMissing', '--action-ai', 'tc-task-missing-999'], 'not_found'],
      [['add', 'BadHuman', '--action-ai', humanId], 'ai_task'],
      [['add', 'BadJs', '--action-url', 'javascript:alert(1)'], 'invalid_argument'],
      [['add', 'BadData', '--action-url', 'data:text/html,hi'], 'invalid_argument'],
      [['add', 'BadNoScheme', '--action-url', 'zoom.us/j/123'], 'invalid_argument'],
      [['add', 'BadOpenIn', '--open-in', 'browser'], 'invalid_argument'],
      [['edit', aiId, '--action-ai', aiId], 'conflict'],
      [['edit', 'title:SelfAI', '--action-ai', 'title:SelfAI'], 'conflict'],
      [['edit', humanId, '--action-ai', 'tc-task-missing-999'], 'not_found'],
      [['edit', aiId, '--action-ai', humanId], 'ai_task'],
      [['edit', humanId, '--no-action', '--action-url', 'https://example.com'], 'invalid_argument'],
      [['edit', humanId, '--no-action', '--open-in', 'browser'], 'invalid_argument'],
      [['edit', humanId, '--no-action', '--action-ai', aiId], 'invalid_argument'],
    ];

    for (const [args, expectedCode] of cases) {
      const res = await tco(...args);
      expect(res.exitCode).toBe(1);
      expect(res.body.success).toBe(false);
      expect(res.body.code).toBe(expectedCode);
    }

    expect(await box.files()).toEqual(before);
  });

  it('honors --dry-run and TCO_READONLY=1 on add and edit with actions', async () => {
    const humanRes = await tco('add', 'GuardTask', '--date', DAY);
    const humanId = humanRes.body.taskId as string;
    const before = await box.files();

    const dryAdd = await tco('add', 'DryAction', '--date', DAY, '--action-url', 'https://zoom.us/j/1', '--open-in', 'browser', '--dry-run');
    expect(dryAdd.exitCode).toBeUndefined();
    expect(dryAdd.body).toMatchObject({
      success: true,
      dryRun: true,
      actions: [{ type: 'open_url', url: 'https://zoom.us/j/1', openIn: 'browser' }],
    });
    expect(Array.isArray(dryAdd.body.plannedWrites)).toBe(true);
    expect((dryAdd.body.plannedWrites as unknown[]).length).toBe(1);

    const dryEdit = await tco('edit', humanId, '--action-url', 'https://example.com', '--dry-run');
    expect(dryEdit.exitCode).toBeUndefined();
    expect(dryEdit.body).toMatchObject({
      success: true,
      dryRun: true,
      changed: ['task_actions'],
      actions: [{ type: 'open_url', url: 'https://example.com', openIn: 'obsidian' }],
    });

    process.env.TCO_READONLY = '1';
    try {
      const roAdd = await tco('add', 'RoAction', '--date', DAY, '--action-url', 'https://example.com');
      expect(roAdd.exitCode).toBe(1);
      expect(roAdd.body.code).toBe('readonly');

      const roEdit = await tco('edit', humanId, '--action-url', 'https://example.com');
      expect(roEdit.exitCode).toBe(1);
      expect(roEdit.body.code).toBe('readonly');
    } finally {
      delete process.env.TCO_READONLY;
    }

    expect(await box.files()).toEqual(before);
  });
});
