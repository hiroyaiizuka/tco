import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createProgram, createServices, runCli } from '../../src/cli';
import { addCommand } from '../../src/commands/add';
import { editCommand } from '../../src/commands/edit';
import { ExecutionSandbox, at } from './execution-sandbox';

const DAY = '2026-02-26';
const SETTINGS = '.obsidian/plugins/taskchute-plus/data.json';
const ALPHA = 'TaskChute/Goals/Goal - Alpha.md';
const BETA = 'TaskChute/Goals/Goal - Beta.md';
const LAUNCH = 'TaskChute/Projects/Project - Launch.md';

describe('tco add / edit / show subtasks (LEV-478)', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
    await box.write(SETTINGS, JSON.stringify({
      locationMode: 'vaultRoot',
      goalFeatureEnabled: true,
      goalsFolder: 'TaskChute/Goals',
    }));
    await box.write(ALPHA, '---\nstatus: todo\n---\n## 目的\n');
    await box.write(BETA, '---\nstatus: in-progress\n---\n## 目的\n');
    await box.write(LAUNCH, '---\nstatus: in-progress\ngoal: "[[Goal - Beta]]"\n---\n# Launch\n');
  });

  afterEach(async () => {
    await box.tearDown();
  });

  async function tco(
    ...args: string[]
  ): Promise<{ exitCode: number | undefined; body: Record<string, unknown> }> {
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);
    log.mockClear();
    exit.mockClear();
    await runCli(['node', 'tco', ...args, '--vault', box.vault, '--json']);
    const printed = log.mock.calls.at(-1)?.[0] as string | undefined;
    return {
      exitCode: (exit.mock.calls[0] as [number] | undefined)?.[0],
      body: printed ? (JSON.parse(printed) as Record<string, unknown>) : {},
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

  it('add --parent resolves tc-task-*, title:*, and running selectors and writes parent_task', async () => {
    const parent = await tco('add', '親タスク', '--date', DAY);
    expect(parent.exitCode).toBeUndefined();
    const parentId = parent.body.taskId as string;

    const childById = await tco('add', '子1', '--date', DAY, '--parent', parentId);
    expect(childById.exitCode).toBeUndefined();
    expect(childById.body.parent).toEqual({
      taskId: parentId,
      title: '親タスク',
      filePath: 'TaskChute/Task/親タスク.md',
    });
    expect(await box.readText(childById.body.filePath as string)).toContain('parent_task: "[[親タスク]]"');

    const childByTitle = await tco('add', '子2', '--date', DAY, '--parent', 'title:親タスク');
    expect(childByTitle.exitCode).toBeUndefined();
    expect(childByTitle.body.parent).toEqual({
      taskId: parentId,
      title: '親タスク',
      filePath: 'TaskChute/Task/親タスク.md',
    });

    await box.start(parentId, at(DAY, '09:00:00'));
    const childByRunning = await tcoHuman('add', '子3', '--date', DAY, '--parent', 'running');
    expect(childByRunning.exitCode).toBeUndefined();
    expect(childByRunning.out).toContain(`Parent: 親タスク (${parentId})`);
  });

  it('add --parent inherits parent project/goal only when neither --project nor --goal is explicit, and works when goals are off', async () => {
    // 1. Parent with project (goal via project): inherits project, does NOT write redundant goal line
    const projParent = await tco('add', 'PJ親', '--date', DAY, '--project', '[[Project - Launch]]');
    const projChild = await tco('add', 'PJ子', '--date', DAY, '--parent', projParent.body.taskId as string);
    expect(projChild.exitCode).toBeUndefined();
    const projChildRaw = await box.readText(projChild.body.filePath as string);
    expect(projChildRaw).toContain('project: \'[[Project - Launch]]\'');
    expect(projChildRaw).not.toContain('goal:');
    expect(projChildRaw).toContain('parent_task: "[[PJ親]]"');
    expect('goal' in projChild.body).toBe(false);

    // 2. Parent with direct goal (source: task): inherits goal
    const goalParent = await tco('add', 'G親', '--date', DAY, '--goal', 'Alpha');
    const goalChild = await tco('add', 'G子', '--date', DAY, '--parent', goalParent.body.taskId as string);
    expect(goalChild.exitCode).toBeUndefined();
    expect(goalChild.body.goal).toEqual({ path: ALPHA, name: 'Alpha' });
    const goalChildRaw = await box.readText(goalChild.body.filePath as string);
    expect(goalChildRaw).toContain('goal: "[[Goal - Alpha]]"');
    expect(goalChildRaw).toContain('parent_task: "[[G親]]"');

    // 3. Parent with project (Beta) + own overriding goal (Alpha): inherits both
    const overrideParent = await tco('add', '上書き親', '--date', DAY, '--project', '[[Project - Launch]]', '--goal', 'Alpha');
    const overrideChild = await tco('add', '上書き子', '--date', DAY, '--parent', overrideParent.body.taskId as string);
    expect(overrideChild.exitCode).toBeUndefined();
    const overrideChildRaw = await box.readText(overrideChild.body.filePath as string);
    expect(overrideChildRaw).toContain('project: \'[[Project - Launch]]\'');
    expect(overrideChildRaw).toContain('goal: "[[Goal - Alpha]]"');

    // 4. Explicit --project or --goal disables implicit inheritance
    const explicitProj = await tco('add', '明示PJ', '--date', DAY, '--parent', goalParent.body.taskId as string, '--project', 'Other');
    expect(explicitProj.exitCode).toBeUndefined();
    const explicitProjRaw = await box.readText(explicitProj.body.filePath as string);
    expect(explicitProjRaw).toContain('project: Other');
    expect(explicitProjRaw).not.toContain('goal:');

    const explicitGoal = await tco('add', '明示G', '--date', DAY, '--parent', projParent.body.taskId as string, '--goal', 'Alpha');
    expect(explicitGoal.exitCode).toBeUndefined();
    const explicitGoalRaw = await box.readText(explicitGoal.body.filePath as string);
    expect(explicitGoalRaw).not.toContain('project:');
    expect(explicitGoalRaw).toContain('goal: "[[Goal - Alpha]]"');

    // 5. Works with goalFeatureEnabled: false (inherits project without goal_feature_off error)
    await box.write(SETTINGS, JSON.stringify({ locationMode: 'vaultRoot', goalFeatureEnabled: false }));
    const offChild = await tco('add', 'ゴールオフ子', '--date', DAY, '--parent', projParent.body.taskId as string);
    expect(offChild.exitCode).toBeUndefined();
    const offChildRaw = await box.readText(offChild.body.filePath as string);
    expect(offChildRaw).toContain('project: \'[[Project - Launch]]\'');
    expect(offChildRaw).toContain('parent_task: "[[PJ親]]"');
  });

  it('add --parent disambiguates parent_task when the new child shares the parent basename in another folder', async () => {
    await box.write('TaskChute/Task/sub/SameName.md', [
      '---',
      'taskId: tc-task-sub-same',
      `target_date: ${DAY}`,
      'tags: [task]',
      '---',
      '# Sub SameName',
      '',
    ].join('\n'));

    const child = await tco('add', 'SameName', '--date', DAY, '--parent', 'tc-task-sub-same');
    expect(child.exitCode).toBeUndefined();
    expect(child.body.filePath).toBe('TaskChute/Task/SameName.md');
    expect(await box.readText('TaskChute/Task/SameName.md')).toContain('parent_task: "[[TaskChute/Task/sub/SameName]]"');
  });

  it('edit --parent / --no-parent preserves unrelated lines/comments/CRLF/project/goal/goal_order byte-for-byte and is idempotent', async () => {
    const parentA = await tco('add', '親A', '--date', DAY, '--project', '[[Project - Launch]]');
    const parentB = await tco('add', '親B', '--date', DAY, '--goal', 'Alpha');
    const childPath = 'TaskChute/Task/crlf-child.md';
    const original = [
      '---',
      '# keep this comment',
      'taskId: tc-task-crlf-child',
      `target_date: ${DAY}`,
      'project: "[[OtherProject]]"',
      'goal: "[[Goal - Beta]]"',
      'goal_order: 2',
      'tags:',
      '  - task',
      '---',
      '',
      '# Body stays exact',
      '',
    ].join('\r\n');
    await box.write(childPath, original);

    // Attach to parent A (must NOT touch project, goal, goal_order, comments, or CRLF)
    const setA = await tco('edit', 'tc-task-crlf-child', '--parent', parentA.body.taskId as string);
    expect(setA.exitCode).toBeUndefined();
    expect(setA.body).toMatchObject({
      success: true,
      changed: ['parent_task'],
      before: { parentTask: null },
      after: { parentTask: '[[親A]]' },
      parent: { taskId: parentA.body.taskId, title: '親A', filePath: 'TaskChute/Task/親A.md' },
    });
    expect(await box.readText(childPath)).toBe(
      original.replace('\r\n---\r\n', '\r\nparent_task: "[[親A]]"\r\n---\r\n'),
    );

    // Idempotent repeat under TCO_READONLY=1 exits 0 and writes nothing
    process.env.TCO_READONLY = '1';
    try {
      const repeat = await tco('edit', 'tc-task-crlf-child', '--parent', 'title:親A');
      expect(repeat.exitCode).toBeUndefined();
      expect(repeat.body).toMatchObject({ success: true, changed: [] });
    } finally {
      delete process.env.TCO_READONLY;
    }

    // Re-parent to parent B
    const setB = await tco('edit', 'tc-task-crlf-child', '--parent', parentB.body.taskId as string);
    expect(setB.exitCode).toBeUndefined();
    expect(setB.body).toMatchObject({
      changed: ['parent_task'],
      before: { parentTask: '[[親A]]' },
      after: { parentTask: '[[親B]]' },
      parent: { taskId: parentB.body.taskId, title: '親B', filePath: 'TaskChute/Task/親B.md' },
    });
    expect(await box.readText(childPath)).toBe(
      original.replace('\r\n---\r\n', '\r\nparent_task: "[[親B]]"\r\n---\r\n'),
    );

    // --no-parent restores exact original bytes
    const cleared = await tco('edit', 'tc-task-crlf-child', '--no-parent');
    expect(cleared.exitCode).toBeUndefined();
    expect(cleared.body).toMatchObject({
      changed: ['parent_task'],
      before: { parentTask: '[[親B]]' },
      after: { parentTask: null },
      parent: null,
    });
    expect(await box.readText(childPath)).toBe(original);

    // --no-parent again under TCO_READONLY=1 is a no-op
    process.env.TCO_READONLY = '1';
    try {
      const clearedAgain = await tco('edit', 'tc-task-crlf-child', '--no-parent');
      expect(clearedAgain.exitCode).toBeUndefined();
      expect(clearedAgain.body).toMatchObject({ success: true, changed: [], parent: null });
    } finally {
      delete process.env.TCO_READONLY;
    }

    // --no-parent also clears a broken parent_task link
    await box.write(childPath, original.replace('\r\n---\r\n', '\r\nparent_task: "[[GoneNote]]"\r\n---\r\n'));
    const clearBroken = await tco('edit', 'tc-task-crlf-child', '--no-parent');
    expect(clearBroken.exitCode).toBeUndefined();
    expect(clearBroken.body).toMatchObject({ changed: ['parent_task'], parent: null });
    expect(await box.readText(childPath)).toBe(original);
  });

  it('refuses self-reference (before draining stdin), descendant cycles, missing parents, merge-key fake taskId, and trailing-space --- delimiters', async () => {
    const a = await tco('add', 'TaskA', '--date', DAY);
    const b = await tco('add', 'TaskB', '--date', DAY, '--parent', a.body.taskId as string);
    const c = await tco('add', 'TaskC', '--date', DAY, '--parent', b.body.taskId as string);
    const aId = a.body.taskId as string;
    const bId = b.body.taskId as string;
    const cId = c.body.taskId as string;

    // Self-reference refuses before draining stdin
    const services = await createServices(box.vault);
    const readStdin = jest.fn(async () => 'new body\n');
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);
    log.mockClear();
    exit.mockClear();
    await editCommand(services, 'title:TaskA', { json: true, parent: 'title:TaskA', bodyFile: '-' }, readStdin);
    expect(exit).toHaveBeenCalledWith(1);
    expect(JSON.parse(log.mock.calls.at(-1)![0] as string)).toMatchObject({
      success: false,
      code: 'conflict',
      error: 'A task cannot be its own parent.',
    });
    expect(readStdin).not.toHaveBeenCalled();

    // 2-node and 3-node descendant cycles refused
    const cycle2 = await tco('edit', aId, '--parent', bId);
    expect(cycle2).toEqual({
      exitCode: 1,
      body: { success: false, code: 'conflict', error: 'A task cannot sit under itself or a subtask below it.' },
    });
    const cycle3 = await tco('edit', aId, '--parent', cId);
    expect(cycle3).toEqual({
      exitCode: 1,
      body: { success: false, code: 'conflict', error: 'A task cannot sit under itself or a subtask below it.' },
    });

    // Missing parent refused
    const missing = await tco('edit', aId, '--parent', 'tc-task-no-such-parent');
    expect(missing).toEqual({
      exitCode: 1,
      body: { success: false, code: 'not_found', error: 'Task not found: tc-task-no-such-parent' },
    });

    // YAML 1.1 merge-key-only fake taskId refused
    await box.write('TaskChute/Task/MergeParent.md', [
      '---',
      'base: &base',
      '  taskId: tc-task-merged-only',
      '<<: *base',
      'tags: [task]',
      '---',
      '# MergeParent',
      '',
    ].join('\n'));
    const mergedParent = await tco('add', 'UnderMerge', '--date', DAY, '--parent', 'tc-task-merged-only');
    expect(mergedParent).toEqual({
      exitCode: 1,
      body: { success: false, code: 'not_found', error: 'Task not found: tc-task-merged-only' },
    });

    // Trailing-space "--- " delimiter rejected symmetrically on both --parent and --no-parent without writing
    const badDelimPath = 'TaskChute/Task/BadDelim.md';
    const badDelimRaw = [
      '--- ',
      'taskId: tc-task-bad-delim',
      'tags: [task]',
      'parent_task: "[[TaskA]]"',
      '---',
      '# BadDelim',
      '',
    ].join('\n');
    await box.write(badDelimPath, badDelimRaw);

    const badSet = await tco('edit', 'tc-task-bad-delim', '--parent', bId);
    expect(badSet.exitCode).toBe(1);
    expect(badSet.body.code).toBe('io_error');
    expect(await box.readText(badDelimPath)).toBe(badDelimRaw);

    const badClear = await tco('edit', 'tc-task-bad-delim', '--no-parent');
    expect(badClear.exitCode).toBe(1);
    expect(badClear.body.code).toBe('io_error');
    expect(await box.readText(badDelimPath)).toBe(badDelimRaw);
  });

  it('does not leak --no-parent state across repeated parseAsync calls on the same createProgram()', async () => {
    const parent = await tco('add', 'ReuseParent', '--date', DAY);
    const child1 = await tco('add', 'ReuseChild1', '--date', DAY, '--parent', parent.body.taskId as string);
    const child2 = await tco('add', 'ReuseChild2', '--date', DAY, '--parent', parent.body.taskId as string);

    const program = createProgram();
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);

    log.mockClear();
    exit.mockClear();
    await program.parseAsync(['node', 'tco', 'edit', child1.body.taskId as string, '--no-parent', '--vault', box.vault, '--json']);
    expect(exit).not.toHaveBeenCalled();

    // Second call on the SAME program edits only --title on child2; child2 MUST keep its parent_task!
    log.mockClear();
    exit.mockClear();
    await program.parseAsync(['node', 'tco', 'edit', child2.body.taskId as string, '--title', 'Renamed2', '--vault', box.vault, '--json']);
    expect(exit).not.toHaveBeenCalled();
    const secondOut = JSON.parse(log.mock.calls.at(-1)![0] as string) as { changed: string[] };
    expect(secondOut.changed).toEqual(['title']);
    expect(await box.readText(child2.body.filePath as string)).toContain('parent_task: "[[ReuseParent]]"');
  });

  it('revalidates parent after stdin for both add (deleted parent) and edit (newly introduced cycle)', async () => {
    const p = await tco('add', 'StdinParent', '--date', DAY);
    const pId = p.body.taskId as string;
    const pPath = p.body.filePath as string;

    const services = await createServices(box.vault);
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);

    // 1. add --ai --prompt-file - --parent: parent deleted while waiting on stdin -> not_found
    log.mockClear();
    exit.mockClear();
    await addCommand(services, 'LateSubtask', { json: true, date: DAY, ai: true, promptFile: '-', parent: pId }, async () => {
      await rm(join(box.vault, pPath));
      return 'Prompt text\n';
    });
    expect(exit).toHaveBeenCalledWith(1);
    expect(JSON.parse(log.mock.calls.at(-1)![0] as string)).toMatchObject({
      success: false,
      code: 'not_found',
    });

    // 2. edit --body-file - --parent: cycle introduced while waiting on stdin -> conflict
    const x = await tco('add', 'CycleX', '--date', DAY);
    const y = await tco('add', 'CycleY', '--date', DAY);
    const xId = x.body.taskId as string;
    const yId = y.body.taskId as string;
    const yPath = y.body.filePath as string;

    log.mockClear();
    exit.mockClear();
    await editCommand(services, xId, { json: true, parent: yId, bodyFile: '-' }, async () => {
      const yRaw = await box.readText(yPath);
      await box.write(yPath, yRaw.replace('\n---\n', '\nparent_task: "[[CycleX]]"\n---\n'));
      return 'Updated body\n';
    });
    expect(exit).toHaveBeenCalledWith(1);
    expect(JSON.parse(log.mock.calls.at(-1)![0] as string)).toMatchObject({
      success: false,
      code: 'conflict',
      error: 'A task cannot sit under itself or a subtask below it.',
    });
  });

  it('show --json and human output return parent and sorted direct subtasks (goal_order -> isToday -> ja title), plus dry-run/readonly checks', async () => {
    const root = await tco('add', 'Root', '--date', DAY);
    const rootId = root.body.taskId as string;

    await box.write('TaskChute/Task/SubOrder2.md', [
      '---', 'taskId: tc-task-sub-o2', 'target_date: 2026-02-27', 'tags: [task]', 'goal_order: 2', 'parent_task: "[[Root]]"', '---', '',
    ].join('\n'));
    await box.write('TaskChute/Task/SubOrder1.md', [
      '---', 'taskId: tc-task-sub-o1', 'target_date: 2026-02-27', 'tags: [task]', 'goal_order: 1', 'parent_task: "[[Root]]"', '---', '',
    ].join('\n'));
    await box.write('TaskChute/Task/SubToday.md', [
      '---', 'taskId: tc-task-sub-today', `target_date: ${DAY}`, 'tags: [task]', 'parent_task: "[[Root]]"', '---', '',
    ].join('\n'));
    await box.write('TaskChute/Task/SubOtherB.md', [
      '---', 'taskId: tc-task-sub-ob', 'target_date: 2026-02-27', 'tags: [task]', 'title: うえ', 'parent_task: "[[Root]]"', '---', '',
    ].join('\n'));
    await box.write('TaskChute/Task/SubOtherA.md', [
      '---', 'taskId: tc-task-sub-oa', 'target_date: 2026-02-27', 'tags: [task]', 'title: あい', 'parent_task: "[[Root]]"', '---', '',
    ].join('\n'));
    // Grandchild under SubOrder1 (must NOT appear in Root's direct subtasks)
    await box.write('TaskChute/Task/Grand.md', [
      '---', 'taskId: tc-task-grand', `target_date: ${DAY}`, 'tags: [task]', 'parent_task: "[[SubOrder1]]"', '---', '',
    ].join('\n'));
    // Non-task note in task folder (no #task, no tags: [task], no estimatedMinutes) must be ignored
    await box.write('TaskChute/Task/NotATask.md', [
      '---', 'taskId: tc-task-nontask', 'parent_task: "[[Root]]"', '---', 'Just a memo', '',
    ].join('\n'));

    const rootShown = await tco('show', rootId, '--date', DAY);
    expect(rootShown.exitCode).toBeUndefined();
    expect(rootShown.body.parent).toBeNull();
    expect(rootShown.body.subtasks).toEqual([
      { taskId: 'tc-task-sub-o1', title: 'SubOrder1', filePath: 'TaskChute/Task/SubOrder1.md' },
      { taskId: 'tc-task-sub-o2', title: 'SubOrder2', filePath: 'TaskChute/Task/SubOrder2.md' },
      { taskId: 'tc-task-sub-today', title: 'SubToday', filePath: 'TaskChute/Task/SubToday.md' },
      { taskId: 'tc-task-sub-oa', title: 'あい', filePath: 'TaskChute/Task/SubOtherA.md' },
      { taskId: 'tc-task-sub-ob', title: 'うえ', filePath: 'TaskChute/Task/SubOtherB.md' },
    ]);

    const sub1Shown = await tco('show', 'tc-task-sub-o1', '--date', DAY);
    expect(sub1Shown.body.parent).toEqual({ taskId: rootId, title: 'Root', filePath: 'TaskChute/Task/Root.md' });
    expect(sub1Shown.body.subtasks).toEqual([
      { taskId: 'tc-task-grand', title: 'Grand', filePath: 'TaskChute/Task/Grand.md' },
    ]);

    const human = await tcoHuman('show', 'tc-task-sub-o1', '--date', DAY);
    expect(human.out).toContain(`parent     Root (${rootId})`);
    expect(human.out).toContain('subtasks   Grand (tc-task-grand)');

    // --dry-run on add --parent writes nothing and reports plannedWrites
    const beforeDry = await box.files();
    const dry = await tco('add', 'DrySub', '--date', DAY, '--parent', rootId, '--dry-run');
    expect(dry.exitCode).toBeUndefined();
    expect(dry.body.dryRun).toBe(true);
    expect(dry.body.plannedWrites).toEqual([expect.objectContaining({ op: 'create' })]);
    expect(await box.files()).toEqual(beforeDry);

    // TCO_READONLY=1 blocks add --parent with code readonly
    process.env.TCO_READONLY = '1';
    try {
      const ro = await tco('add', 'RoSub', '--date', DAY, '--parent', rootId);
      expect(ro.exitCode).toBe(1);
      expect(ro.body.code).toBe('readonly');
    } finally {
      delete process.env.TCO_READONLY;
    }
    expect(await box.files()).toEqual(beforeDry);
  });
});
