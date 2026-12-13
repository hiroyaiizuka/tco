import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createProgram, createServices, runCli } from '../../src/cli';
import { addCommand } from '../../src/commands/add';
import { editCommand } from '../../src/commands/edit';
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

  it('revalidates --action-ai targets after reading stdin in add and edit (deleted or converted to human)', async () => {
    const ai1 = await tco('add', 'AiToDelete', '--date', DAY, '--ai', '--prompt', 'p');
    const ai1Id = ai1.body.taskId as string;
    const ai1Path = ai1.body.filePath as string;

    const ai2 = await tco('add', 'AiToHuman', '--date', DAY, '--ai', '--prompt', 'p');
    const ai2Id = ai2.body.taskId as string;

    const human = await tco('add', 'HostHuman', '--date', DAY);
    const humanId = human.body.taskId as string;
    const humanPath = human.body.filePath as string;
    const humanBefore = await box.readText(humanPath);

    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);
    const services = await createServices(box.vault);

    // 1) add --ai --prompt-file - --action-ai: target converted to human while waiting on stdin
    log.mockClear();
    exit.mockClear();
    await addCommand(services, 'CreatedDuringRace', { json: true, date: DAY, ai: true, promptFile: '-', actionAi: [ai2Id] }, async () => {
      await tco('edit', ai2Id, '--no-ai');
      log.mockClear();
      exit.mockClear();
      return 'prompt from stdin\n';
    });
    expect(exit).toHaveBeenCalledWith(1);
    expect(JSON.parse(log.mock.calls.at(-1)?.[0] as string)).toMatchObject({ success: false, code: 'ai_task' });
    expect(services.vault.fileExists('TaskChute/Task/CreatedDuringRace.md')).toBe(false);

    // 2) edit --body-file - --action-ai: target deleted while waiting on stdin
    log.mockClear();
    exit.mockClear();
    await editCommand(services, humanId, { json: true, bodyFile: '-', actionAi: [ai1Id] }, async () => {
      await rm(join(box.vault, ai1Path));
      return 'new body from stdin\n';
    });
    expect(exit).toHaveBeenCalledWith(1);
    expect(JSON.parse(log.mock.calls.at(-1)?.[0] as string)).toMatchObject({ success: false, code: 'not_found' });
    expect(await box.readText(humanPath)).toBe(humanBefore);

    // 3) add --ai --prompt-file - --action-ai: target deleted while waiting on stdin
    const ai3 = await tco('add', 'AiToDeleteAdd', '--date', DAY, '--ai', '--prompt', 'p');
    const ai3Id = ai3.body.taskId as string;
    const ai3Path = ai3.body.filePath as string;
    log.mockClear();
    exit.mockClear();
    await addCommand(services, 'CreatedDuringDelete', { json: true, date: DAY, ai: true, promptFile: '-', actionAi: [ai3Id] }, async () => {
      await rm(join(box.vault, ai3Path));
      return 'prompt from stdin\n';
    });
    expect(exit).toHaveBeenCalledWith(1);
    expect(JSON.parse(log.mock.calls.at(-1)?.[0] as string)).toMatchObject({ success: false, code: 'not_found' });
    expect(services.vault.fileExists('TaskChute/Task/CreatedDuringDelete.md')).toBe(false);
  });

  it('does not leak --no-action across sequential runs on the same createProgram() instance', async () => {
    const taskA = await tco('add', 'ReuseA', '--date', DAY, '--action-url', 'https://a.example');
    const taskB = await tco('add', 'ReuseB', '--date', DAY, '--action-url', 'https://b.example');
    const idA = taskA.body.taskId as string;
    const idB = taskB.body.taskId as string;

    const program = createProgram();
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);

    log.mockClear();
    exit.mockClear();
    await program.parseAsync(['node', 'tco', 'edit', idA, '--no-action', '--vault', box.vault, '--json']);
    expect(exit).not.toHaveBeenCalled();
    expect(JSON.parse(log.mock.calls.at(-1)?.[0] as string)).toMatchObject({
      success: true, changed: ['task_actions'], actions: [],
    });

    log.mockClear();
    exit.mockClear();
    await program.parseAsync(['node', 'tco', 'edit', idB, '--title', 'Renamed B', '--vault', box.vault, '--json']);
    expect(exit).not.toHaveBeenCalled();
    expect(JSON.parse(log.mock.calls.at(-1)?.[0] as string)).toMatchObject({
      success: true,
      changed: ['title'],
      after: { title: 'Renamed B', actions: [{ type: 'open_url', url: 'https://b.example', openIn: 'obsidian' }] },
    });
    expect((await tco('show', idB, '--date', DAY)).body.actions).toEqual([
      { type: 'open_url', url: 'https://b.example', openIn: 'obsidian' },
    ]);
  });

  it('refuses self-reference on edit title:Human --ai --action-ai <self> as conflict and never reads stdin', async () => {
    const human = await tco('add', 'HumanSelf', '--date', DAY);
    const humanId = human.body.taskId as string;
    const ai = await tco('add', 'AiSelf', '--date', DAY, '--ai', '--prompt', 'p');
    const aiId = ai.body.taskId as string;
    const before = await box.files();

    const viaCli = await tco('edit', 'title:HumanSelf', '--ai', '--action-ai', humanId);
    expect(viaCli.exitCode).toBe(1);
    expect(viaCli.body).toMatchObject({ success: false, code: 'conflict' });

    const services = await createServices(box.vault);
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);

    const readStdin1 = jest.fn(async () => 'never read\n');
    log.mockClear();
    exit.mockClear();
    await editCommand(services, 'title:HumanSelf', { json: true, ai: true, promptFile: '-', actionAi: [humanId] }, readStdin1);
    expect(exit).toHaveBeenCalledWith(1);
    expect(JSON.parse(log.mock.calls.at(-1)?.[0] as string)).toMatchObject({ success: false, code: 'conflict' });
    expect(readStdin1).not.toHaveBeenCalled();

    const readStdin2 = jest.fn(async () => 'never read\n');
    log.mockClear();
    exit.mockClear();
    await editCommand(services, aiId, { json: true, promptFile: '-', actionAi: [aiId] }, readStdin2);
    expect(exit).toHaveBeenCalledWith(1);
    expect(JSON.parse(log.mock.calls.at(-1)?.[0] as string)).toMatchObject({ success: false, code: 'conflict' });
    expect(readStdin2).not.toHaveBeenCalled();

    expect(await box.files()).toEqual(before);
  });

  it('aligns show and edit with Obsidian YAML 1.2 when task_actions uses YAML 1.1 merge key (<<: *base)', async () => {
    const notePath = 'TaskChute/Task/merge-key.md';
    await box.write(notePath, [
      '---',
      'taskId: tc-task-merge-001',
      `target_date: "${DAY}"`,
      'tags:',
      '  - task',
      'base: &base',
      '  type: open_url',
      '  url: https://zoom.us/j/1',
      'task_actions:',
      '  - <<: *base',
      '---',
      '',
      '# Merge Key Note',
      '',
    ].join('\n'));

    // Obsidian YAML 1.2 does not expand <<, so show must report []
    const shownBefore = await tco('show', 'tc-task-merge-001', '--date', DAY);
    expect(shownBefore.exitCode).toBeUndefined();
    expect(shownBefore.body.actions).toEqual([]);

    // edit --action-url must normalize task_actions to standard YAML 1.2 (not skip!)
    const edited = await tco('edit', 'tc-task-merge-001', '--action-url', 'https://zoom.us/j/1');
    expect(edited.exitCode).toBeUndefined();
    expect(edited.body).toMatchObject({
      success: true,
      changed: ['task_actions'],
      before: { actions: [] },
      after: { actions: [{ type: 'open_url', url: 'https://zoom.us/j/1', openIn: 'obsidian' }] },
      actions: [{ type: 'open_url', url: 'https://zoom.us/j/1', openIn: 'obsidian' }],
    });
    const rawAfter = await box.readText(notePath);
    expect(rawAfter).toContain('task_actions:\n  - type: open_url\n    url: https://zoom.us/j/1\n');
    expect(rawAfter).not.toContain('<<: *base');

    const shownAfter = await tco('show', 'tc-task-merge-001', '--date', DAY);
    expect(shownAfter.body.actions).toEqual([{ type: 'open_url', url: 'https://zoom.us/j/1', openIn: 'obsidian' }]);

    // Second edit is idempotent
    const editedAgain = await tco('edit', 'tc-task-merge-001', '--action-url', 'https://zoom.us/j/1');
    expect(editedAgain.body).toMatchObject({ success: true, changed: [] });
  });

  it('refuses --action-ai targets that only get ai_task: true or taskId via YAML 1.1 merge key (<<: *base), including after stdin', async () => {
    const mergeAiId = 'tc-task-merge-ai-001';
    const mergeIdOnly = 'tc-task-merge-id-001';
    await box.write('TaskChute/Task/merge-ai.md', [
      '---',
      `taskId: ${mergeAiId}`,
      `target_date: "${DAY}"`,
      'tags:',
      '  - task',
      'base: &base',
      '  ai_task: true',
      '  ai_task_host: claude',
      '<<: *base',
      '---',
      '',
    ].join('\n'));
    await box.write('TaskChute/Task/merge-id.md', [
      '---',
      `target_date: "${DAY}"`,
      'tags:',
      '  - task',
      'ai_task: true',
      'base: &base',
      `  taskId: ${mergeIdOnly}`,
      '<<: *base',
      '---',
      '',
    ].join('\n'));

    const human = await tco('add', 'MergeHost', '--date', DAY);
    const humanId = human.body.taskId as string;
    const before = await box.files();

    const addMergeAi = await tco('add', 'BadMergeAi', '--date', DAY, '--action-ai', mergeAiId);
    expect(addMergeAi.exitCode).toBe(1);
    expect(addMergeAi.body).toMatchObject({ success: false, code: 'ai_task' });

    const editMergeAi = await tco('edit', humanId, '--action-ai', mergeAiId);
    expect(editMergeAi.exitCode).toBe(1);
    expect(editMergeAi.body).toMatchObject({ success: false, code: 'ai_task' });

    const addMergeId = await tco('add', 'BadMergeId', '--date', DAY, '--action-ai', mergeIdOnly);
    expect(addMergeId.exitCode).toBe(1);
    expect(addMergeId.body).toMatchObject({ success: false, code: 'not_found' });

    expect(await box.files()).toEqual(before);

    // Post-stdin revalidation catches a target rewritten to YAML 1.1 merge key during stdin wait
    const realAi = await tco('add', 'RealAiBeforeMerge', '--date', DAY, '--ai', '--prompt', 'p');
    const realAiId = realAi.body.taskId as string;
    const realAiPath = realAi.body.filePath as string;
    const services = await createServices(box.vault);
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);
    log.mockClear();
    exit.mockClear();
    await addCommand(services, 'CreatedMergeRace', { json: true, date: DAY, ai: true, promptFile: '-', actionAi: [realAiId] }, async () => {
      await box.write(realAiPath, [
        '---',
        `taskId: ${realAiId}`,
        `target_date: "${DAY}"`,
        'tags:',
        '  - task',
        'base: &base',
        '  ai_task: true',
        '<<: *base',
        '---',
        '',
      ].join('\n'));
      return 'prompt from stdin\n';
    });
    expect(exit).toHaveBeenCalledWith(1);
    expect(JSON.parse(log.mock.calls.at(-1)?.[0] as string)).toMatchObject({ success: false, code: 'ai_task' });
    expect(services.vault.fileExists('TaskChute/Task/CreatedMergeRace.md')).toBe(false);
  });

  it('refuses editing task_actions (--action-url and --no-action) on a note whose opening "--- " delimiter has trailing whitespace without writing a byte', async () => {
    const noteWithoutActions = 'TaskChute/Task/trailing-delim.md';
    const rawWithoutActions = [
      '--- ',
      'taskId: tc-task-trailing-001',
      `target_date: "${DAY}"`,
      'tags:',
      '  - task',
      '---',
      '',
      '# Trailing delimiter space',
      '',
    ].join('\n');
    await box.write(noteWithoutActions, rawWithoutActions);

    const editedUrl = await tco('edit', 'tc-task-trailing-001', '--action-url', 'https://example.com');
    expect(editedUrl.exitCode).toBe(1);
    expect(editedUrl.body).toMatchObject({ success: false, code: 'io_error' });
    expect(await box.readText(noteWithoutActions)).toBe(rawWithoutActions);

    const clearedEmpty = await tco('edit', 'tc-task-trailing-001', '--no-action');
    expect(clearedEmpty.exitCode).toBe(1);
    expect(clearedEmpty.body).toMatchObject({ success: false, code: 'io_error' });
    expect(await box.readText(noteWithoutActions)).toBe(rawWithoutActions);

    const noteWithActions = 'TaskChute/Task/trailing-delim-with-actions.md';
    const rawWithActions = [
      '--- ',
      'taskId: tc-task-trailing-002',
      `target_date: "${DAY}"`,
      'tags:',
      '  - task',
      'task_actions:',
      '  - type: open_url',
      '    url: https://example.com',
      '---',
      '',
      '# Trailing delimiter with actions',
      '',
    ].join('\n');
    await box.write(noteWithActions, rawWithActions);

    const clearedExisting = await tco('edit', 'tc-task-trailing-002', '--no-action');
    expect(clearedExisting.exitCode).toBe(1);
    expect(clearedExisting.body).toMatchObject({ success: false, code: 'io_error' });
    expect(await box.readText(noteWithActions)).toBe(rawWithActions);
  });
});
