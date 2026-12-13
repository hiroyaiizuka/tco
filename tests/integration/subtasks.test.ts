import { chmod, mkdir, readdir, rm, symlink, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { createProgram, createServices, runCli } from '../../src/cli';
import { addCommand } from '../../src/commands/add';
import { editCommand } from '../../src/commands/edit';
import { itWithPosixPermissions } from '../permissions';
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
    // Plain memo note in task folder (no taskId, no #task, no tags: [task], no estimatedMinutes, no goal) must be ignored
    await box.write('TaskChute/Task/NotATask.md', [
      '---', 'title: Plain Memo', 'parent_task: "[[Root]]"', '---', 'Just a memo', '',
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

  it('P1-1: rejects add --parent when parent already links to planned child path (before/after stdin), and allows __tco_probe_child__ parent', async () => {
    await box.write('TaskChute/Task/P.md', [
      '---', 'taskId: tc-task-future-parent', `target_date: ${DAY}`, 'tags: [task]', 'parent_task: "[[Future]]"', '---', '',
    ].join('\n'));
    const before = await box.files();
    const services = await createServices(box.vault);
    const readStdin = jest.fn(async () => 'prompt\n');
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);

    // Pre-stdin rejection: P -> [[Future]] would cycle with new Future.md
    log.mockClear();
    exit.mockClear();
    await addCommand(services, 'Future', { json: true, date: DAY, ai: true, promptFile: '-', parent: 'title:P' }, readStdin);
    expect(exit).toHaveBeenCalledWith(1);
    expect(JSON.parse(log.mock.calls.at(-1)![0] as string)).toMatchObject({
      success: false,
      code: 'conflict',
      error: 'A task cannot sit under itself or a subtask below it.',
    });
    expect(readStdin).not.toHaveBeenCalled();
    expect(await box.files()).toEqual(before);

    // Post-stdin rejection: while reading stdin, parent changes to point at numbered candidate [[Next (1)]]
    await box.write('TaskChute/Task/Next.md', '---\ntaskId: tc-task-next-0\ntags: [task]\n---\n');
    await box.write('TaskChute/Task/P2.md', '---\ntaskId: tc-task-p2\ntags: [task]\n---\n');
    log.mockClear();
    exit.mockClear();
    await addCommand(services, 'Next', { json: true, date: DAY, ai: true, promptFile: '-', parent: 'tc-task-p2' }, async () => {
      await box.write('TaskChute/Task/P2.md', '---\ntaskId: tc-task-p2\ntags: [task]\nparent_task: "[[Next (1)]]"\n---\n');
      return 'prompt\n';
    });
    expect(exit).toHaveBeenCalledWith(1);
    expect(JSON.parse(log.mock.calls.at(-1)![0] as string)).toMatchObject({
      success: false,
      code: 'conflict',
      error: 'A task cannot sit under itself or a subtask below it.',
    });

    // Parent literally named __tco_probe_child__.md must NOT trigger false self-reference
    await box.write('TaskChute/Task/__tco_probe_child__.md', '---\ntaskId: tc-task-probe\ntags: [task]\n---\n');
    const underProbe = await tco('add', 'NormalChild', '--date', DAY, '--parent', 'tc-task-probe');
    expect(underProbe.exitCode).toBeUndefined();
    expect(await box.readText(underProbe.body.filePath as string)).toContain('parent_task: "[[__tco_probe_child__]]"');
  });

  it('P1-2: refuses edit --parent and --no-parent with not_found (without draining stdin) when child taskId comes only from <<: *base', async () => {
    const parent = await tco('add', 'RealParent', '--date', DAY);
    const fakeChildPath = 'TaskChute/Task/FakeChild.md';
    const fakeRaw = [
      '---',
      'base: &base',
      '  taskId: tc-task-fake-child',
      '<<: *base',
      'tags: [task]',
      'parent_task: "[[RealParent]]"',
      '---',
      '# FakeChild',
      '',
    ].join('\n');
    await box.write(fakeChildPath, fakeRaw);

    const services = await createServices(box.vault);
    const readStdin = jest.fn(async () => 'body\n');
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);

    // --parent
    log.mockClear();
    exit.mockClear();
    await editCommand(services, 'tc-task-fake-child', { json: true, parent: parent.body.taskId as string, bodyFile: '-' }, readStdin);
    expect(exit).toHaveBeenCalledWith(1);
    expect(JSON.parse(log.mock.calls.at(-1)![0] as string)).toEqual({
      success: false,
      code: 'not_found',
      error: 'Task not found: tc-task-fake-child',
    });
    expect(readStdin).not.toHaveBeenCalled();

    // --no-parent
    log.mockClear();
    exit.mockClear();
    await editCommand(services, 'tc-task-fake-child', { json: true, noParent: true, bodyFile: '-' }, readStdin);
    expect(exit).toHaveBeenCalledWith(1);
    expect(JSON.parse(log.mock.calls.at(-1)![0] as string)).toEqual({
      success: false,
      code: 'not_found',
      error: 'Task not found: tc-task-fake-child',
    });
    expect(readStdin).not.toHaveBeenCalled();
    expect(await box.readText(fakeChildPath)).toBe(fakeRaw);
  });

  it('P2-2 & Round 2 #2: refuses new add/edit --parent to ^/[ /] filenames, but keeps existing equivalent link idempotent under TCO_READONLY=1', async () => {
    await box.write('TaskChute/Task/A^B.md', '---\ntaskId: tc-task-caret\ntags: [task]\n---\n');
    await box.write('TaskChute/Task/A[B].md', '---\ntaskId: tc-task-bracket\ntags: [task]\n---\n');
    await box.write('TaskChute/Task/Unlinked.md', '---\ntaskId: tc-task-unlinked-c\ntags: [task]\n---\n');
    await box.write('TaskChute/Task/ExistingCaretChild.md', '---\ntaskId: tc-task-ex-caret\ntags: [task]\nparent_task: "[[A^B]]"\n---\n');
    await box.write('TaskChute/Task/ExistingBracketChild.md', '---\ntaskId: tc-task-ex-bracket\ntags: [task]\nparent_task: "[[A[B]]]"\n---\n');
    const before = await box.files();

    // New add --parent rejected
    const r1 = await tco('add', 'ChildCaret', '--date', DAY, '--parent', 'tc-task-caret');
    expect(r1.exitCode).toBe(1);
    expect(r1.body.code).toBe('conflict');

    const r2 = await tco('add', 'ChildBracket', '--date', DAY, '--parent', 'tc-task-bracket');
    expect(r2.exitCode).toBe(1);
    expect(r2.body.code).toBe('conflict');

    // New edit --parent on unlinked child rejected
    const r3 = await tco('edit', 'tc-task-unlinked-c', '--parent', 'tc-task-caret');
    expect(r3.exitCode).toBe(1);
    expect(r3.body.code).toBe('conflict');

    const r4 = await tco('edit', 'tc-task-unlinked-c', '--parent', 'tc-task-bracket');
    expect(r4.exitCode).toBe(1);
    expect(r4.body.code).toBe('conflict');

    // Existing equivalent parent_task stays idempotent (changed: [], exit 0 even under TCO_READONLY=1)
    process.env.TCO_READONLY = '1';
    try {
      const idemCaret = await tco('edit', 'tc-task-ex-caret', '--parent', 'tc-task-caret');
      expect(idemCaret.exitCode).toBeUndefined();
      expect(idemCaret.body).toMatchObject({ success: true, changed: [] });

      const idemBracket = await tco('edit', 'tc-task-ex-bracket', '--parent', 'tc-task-bracket');
      expect(idemBracket.exitCode).toBeUndefined();
      expect(idemBracket.body).toMatchObject({ success: true, changed: [] });
    } finally {
      delete process.env.TCO_READONLY;
    }

    expect(await box.files()).toEqual(before);
  });

  it('P2-3: edit --parent and --no-parent succeed cleanly on notes containing YAML 1.1 <<: *base with parent_task', async () => {
    const realParent = await tco('add', 'RealParentM', '--date', DAY);
    const notePath = 'TaskChute/Task/MergeChild.md';
    await box.write(notePath, [
      '---',
      'base: &base',
      '  parent_task: "[[Fake]]"',
      '<<: *base',
      'taskId: tc-task-merge-child',
      'tags: [task]',
      '---',
      '# MergeChild',
      '',
    ].join('\n'));

    // Adding explicit parent_task succeeds under YAML 1.2 even though js-yaml expands <<: *base earlier
    const linked = await tco('edit', 'tc-task-merge-child', '--parent', realParent.body.taskId as string);
    expect(linked.exitCode).toBeUndefined();
    expect(linked.body).toMatchObject({
      success: true,
      changed: ['parent_task'],
      before: { parentTask: null },
      after: { parentTask: '[[RealParentM]]' },
    });
    expect(await box.readText(notePath)).toContain('\nparent_task: "[[RealParentM]]"\n---\n');

    // Removing explicit parent_task with --no-parent succeeds even though <<: *base still defines parent_task in YAML 1.1
    const unlinked = await tco('edit', 'tc-task-merge-child', '--no-parent');
    expect(unlinked.exitCode).toBeUndefined();
    expect(unlinked.body).toMatchObject({
      success: true,
      changed: ['parent_task'],
      before: { parentTask: '[[RealParentM]]' },
      after: { parentTask: null },
      parent: null,
    });
    expect(await box.readText(notePath)).not.toContain('\nparent_task:');
  });

  it('P2-4: show subtasks isToday ordering matches GoalTreeData.isScheduledFor (disabled routines & creation date)', async () => {
    const parent = await tco('add', 'SchedParent', '--date', DAY);
    const parentId = parent.body.taskId as string;

    // A: future target_date -> isToday = false
    await box.write('TaskChute/Task/A.md', [
      '---', 'taskId: tc-task-sched-a', 'target_date: 2026-02-27', 'tags: [task]', 'parent_task: "[[SchedParent]]"', '---', '',
    ].join('\n'));
    // B: disabled routine with routine_disabled_without_target_date: true -> isToday = false
    await box.write('TaskChute/Task/B.md', [
      '---', 'taskId: tc-task-sched-b', 'isRoutine: true', 'routine_type: daily', 'routine_enabled: false',
      'routine_disabled_without_target_date: true', 'tags: [task]', 'parent_task: "[[SchedParent]]"', '---', '',
    ].join('\n'));
    // Z: undated, created today (DAY) -> isToday = true!
    const zPath = 'TaskChute/Task/Z.md';
    await box.write(zPath, [
      '---', 'taskId: tc-task-sched-z', 'tags: [task]', 'parent_task: "[[SchedParent]]"', '---', '',
    ].join('\n'));
    // Use Z's actual creation/mtime date as show's --date so Z is guaranteed created-on-dateKey across OS filesystems
    const todayDate = new Date();
    const todayKey = `${todayDate.getFullYear()}-${String(todayDate.getMonth() + 1).padStart(2, '0')}-${String(todayDate.getDate()).padStart(2, '0')}`;
    await utimes(join(box.vault, zPath), todayDate, todayDate);
    // Ensure A's target_date is strictly after todayKey so A is never scheduled for todayKey
    await box.write('TaskChute/Task/A.md', [
      '---', 'taskId: tc-task-sched-a', 'target_date: 2099-01-01', 'tags: [task]', 'parent_task: "[[SchedParent]]"', '---', '',
    ].join('\n'));

    const shown = await tco('show', parentId, '--date', todayKey);
    expect(shown.exitCode).toBeUndefined();
    expect((shown.body.subtasks as Array<{ title: string }>).map(s => s.title)).toEqual(['Z', 'A', 'B']);
  });

  it('P2-5: show parent and subtasks are symmetric for task notes with taskId/goal even without tags: [task]', async () => {
    await box.write('TaskChute/Task/UntaggedParent.md', [
      '---', 'taskId: tc-task-untagged-p', 'goal: "[[Goal - Alpha]]"', '---', '# UntaggedParent', '',
    ].join('\n'));
    const child = await tco('add', 'ChildOfUntagged', '--date', DAY, '--parent', 'tc-task-untagged-p');
    expect(child.exitCode).toBeUndefined();

    const parentShow = await tco('show', 'tc-task-untagged-p', '--date', DAY);
    const childShow = await tco('show', child.body.taskId as string, '--date', DAY);
    expect(parentShow.body.subtasks).toEqual([
      { taskId: child.body.taskId, title: 'ChildOfUntagged', filePath: child.body.filePath },
    ]);
    expect(childShow.body.parent).toEqual({
      taskId: 'tc-task-untagged-p',
      title: 'UntaggedParent',
      filePath: 'TaskChute/Task/UntaggedParent.md',
    });
  });

  itWithPosixPermissions('P2-1 & P2-6: unreadable ancestor fails edit with io_error, and unreadable unrelated folder does not drop Root.md in show', async () => {
    // P2-1: P -> M -> C with unreadable M -> edit C --parent P fails with io_error
    await box.write('TaskChute/Task/CycC.md', '---\ntaskId: tc-task-cycc\ntags: [task]\n---\n');
    await box.write('TaskChute/Task/CycM.md', '---\ntaskId: tc-task-cycm\ntags: [task]\nparent_task: "[[CycC]]"\n---\n');
    await box.write('TaskChute/Task/CycP.md', '---\ntaskId: tc-task-cycp\ntags: [task]\nparent_task: "[[CycM]]"\n---\n');
    const absM = join(box.vault, 'TaskChute/Task/CycM.md');

    // P2-6: Vault-root Root.md shadows TaskChute/Task/Root.md even when Secret/ is unreadable
    await box.write('Root.md', '# vault root note\n');
    await box.write('TaskChute/Task/Root.md', '---\ntaskId: tc-task-root-in-task\ntags: [task]\n---\n');
    await box.write('TaskChute/Task/RootChild.md', '---\ntaskId: tc-task-root-child\ntags: [task]\nparent_task: "[[Root]]"\n---\n');
    const secretDir = join(box.vault, 'Secret');
    await mkdir(secretDir, { recursive: true });

    await chmod(absM, 0o000);
    await chmod(secretDir, 0o000);
    try {
      const cycleErr = await tco('edit', 'tc-task-cycc', '--parent', 'tc-task-cycp');
      expect(cycleErr.exitCode).toBe(1);
      expect(cycleErr.body.code).toBe('io_error');

      const shown = await tco('show', 'tc-task-root-child', '--date', DAY);
      expect(shown.exitCode).toBeUndefined();
      expect(shown.body.parent).toBeNull();
    } finally {
      await chmod(absM, 0o644);
      await chmod(secretDir, 0o755);
    }
  });

  it('P2-7: does not leak --parent or other options across repeated add calls on the same createProgram()', async () => {
    const parent = await tco('add', 'AddReuseParent', '--date', DAY, '--project', '[[Project - Launch]]');
    const program = createProgram();
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);

    log.mockClear();
    exit.mockClear();
    await program.parseAsync([
      'node', 'tco', 'add', 'One', '--date', DAY, '--parent', parent.body.taskId as string, '--vault', box.vault, '--json',
    ]);
    expect(exit).not.toHaveBeenCalled();

    log.mockClear();
    exit.mockClear();
    await program.parseAsync(['node', 'tco', 'add', 'Two', '--date', DAY, '--vault', box.vault, '--json']);
    expect(exit).not.toHaveBeenCalled();
    const twoOut = JSON.parse(log.mock.calls.at(-1)![0] as string) as { filePath: string; parent?: unknown };
    expect(twoOut.parent).toBeUndefined();
    const twoRaw = await box.readText(twoOut.filePath);
    expect(twoRaw).not.toContain('parent_task:');
    expect(twoRaw).not.toContain('project:');
    expect(twoRaw).not.toContain('goal:');
  });

  it('P2-8: add --parent rejects a new child filename that would hijack parent project or goal links', async () => {
    await box.write('TaskChute/Projects/Launch.md', '---\nstatus: in-progress\ngoal: "[[Goal - Beta]]"\n---\n');
    const pjParent = await tco('add', 'PjHijackParent', '--date', DAY, '--project', '[[Launch]]');
    const gParent = await tco('add', 'GoalHijackParent', '--date', DAY, '--goal', 'Alpha');
    const before = await box.files();

    const hijackPj = await tco('add', 'Launch', '--date', DAY, '--parent', pjParent.body.taskId as string);
    expect(hijackPj.exitCode).toBe(1);
    expect(hijackPj.body.code).toBe('conflict');
    expect(hijackPj.body.error).toContain('hijack the project link');

    const hijackGoal = await tco('add', 'Goal - Alpha', '--date', DAY, '--parent', gParent.body.taskId as string);
    expect(hijackGoal.exitCode).toBe(1);
    expect(hijackGoal.body.code).toBe('conflict');
    expect(hijackGoal.body.error).toContain('hijack the goal link');

    expect(await box.files()).toEqual(before);
  });

  it('P2-9: add --parent preserves project_path when parent resolves to an unlinkable project filename (C#.md)', async () => {
    await box.write('TaskChute/Projects/C#.md', '---\nstatus: in-progress\ngoal: "[[Goal - Beta]]"\n---\n');
    await box.write('TaskChute/Task/CSharpParent.md', [
      '---',
      'taskId: tc-task-csharp-parent',
      `target_date: ${DAY}`,
      'tags: [task]',
      'project: "[[StaleOther]]"',
      'project_path: TaskChute/Projects/C#.md',
      '---',
      '',
    ].join('\n'));

    const child = await tco('add', 'CSharpChild', '--date', DAY, '--parent', 'tc-task-csharp-parent');
    expect(child.exitCode).toBeUndefined();
    const raw = await box.readText(child.body.filePath as string);
    expect(raw).toContain('project_path: TaskChute/Projects/C#.md');
    expect(raw).not.toContain('StaleOther');
    expect(raw).not.toContain('project:');

    const ctx = await tco('context', child.body.taskId as string);
    expect(ctx.exitCode).toBeUndefined();
    expect(ctx.body.goal).toEqual({ path: BETA, name: 'Beta', source: 'project' });
  });

  it('P2-10: add --parent keeps explicit direct goal even when it matches parent project goal (source === task)', async () => {
    // Parent has project Launch (whose goal is Beta) AND explicit own goal: [[Goal - Beta]]
    await box.write('TaskChute/Task/DirectSameGoalParent.md', [
      '---',
      'taskId: tc-task-direct-same-goal',
      `target_date: ${DAY}`,
      'tags: [task]',
      'project: "[[Project - Launch]]"',
      'goal: "[[Goal - Beta]]"',
      '---',
      '',
    ].join('\n'));

    const child = await tco('add', 'DirectSameGoalChild', '--date', DAY, '--parent', 'tc-task-direct-same-goal');
    expect(child.exitCode).toBeUndefined();
    const raw = await box.readText(child.body.filePath as string);
    expect(raw).toContain('project: \'[[Project - Launch]]\'');
    expect(raw).toContain('goal: "[[Goal - Beta]]"');
    expect(child.body.goal).toEqual({ path: BETA, name: 'Beta' });

    // Contrast: explicit --project + matching --goal STILL omits redundant goal line (LEV-468 parity)
    const explicit = await tco('add', 'ExplicitSameGoal', '--date', DAY, '--project', '[[Project - Launch]]', '--goal', 'Beta');
    expect(explicit.exitCode).toBeUndefined();
    expect(await box.readText(explicit.body.filePath as string)).not.toContain('goal:');
  });

  it('Round 2 #1: add --parent rejects a new child name that hijacks project goal or parent_goal chain', async () => {
    await box.write('TaskChute/Goals/Nested/TopG.md', '---\nstatus: todo\n---\n');
    await box.write('TaskChute/Goals/G.md', '---\nstatus: todo\nparent_goal: "[[TopG]]"\n---\n');
    await box.write('TaskChute/Projects/LaunchG.md', '---\nstatus: in-progress\ngoal: "[[G]]"\n---\n');
    const parent = await tco('add', 'ProjGoalParent', '--date', DAY, '--project', '[[LaunchG]]');
    const before = await box.files();

    // TaskChute/Task/G.md (19 chars) would hijack LaunchG.md's [[G]] from TaskChute/Goals/G.md (20 chars)
    const hijackProjGoal = await tco('add', 'G', '--date', DAY, '--parent', parent.body.taskId as string);
    expect(hijackProjGoal.exitCode).toBe(1);
    expect(hijackProjGoal.body.code).toBe('conflict');
    expect(hijackProjGoal.body.error).toContain('hijack the goal link of project');

    // TaskChute/Task/TopG.md (depth 2) would hijack G.md's parent_goal [[TopG]] from TaskChute/Goals/Nested/TopG.md (depth 3)
    const hijackParentGoal = await tco('add', 'TopG', '--date', DAY, '--parent', parent.body.taskId as string);
    expect(hijackParentGoal.exitCode).toBe(1);
    expect(hijackParentGoal.body.code).toBe('conflict');
    expect(hijackParentGoal.body.error).toContain('hijack the parent_goal link of goal');

    expect(await box.files()).toEqual(before);
  });

  it('Round 2 #3: show subtasks weekly routine sorting ignores routine_weekdays like plugin RoutineService', async () => {
    const parent = await tco('add', 'WeeklyParent', '--date', DAY);
    const parentId = parent.body.taskId as string;

    await box.write('TaskChute/Task/A.md', [
      '---', 'taskId: tc-task-wk-a', 'target_date: 2099-01-01', 'tags: [task]', 'parent_task: "[[WeeklyParent]]"', '---', '',
    ].join('\n'));
    await box.write('TaskChute/Task/Z.md', [
      '---', 'taskId: tc-task-wk-z', 'isRoutine: true', 'routine_type: weekly', 'routine_weekday: 1',
      'routine_weekdays: [4]', 'tags: [task]', 'parent_task: "[[WeeklyParent]]"', '---', '',
    ].join('\n'));

    // 2026-02-23 is Monday (1): Z is today -> Z before A
    const mon = await tco('show', parentId, '--date', '2026-02-23');
    expect((mon.body.subtasks as Array<{ title: string }>).map(s => s.title)).toEqual(['Z', 'A']);

    // 2026-02-26 is Thursday (4): Z is NOT today -> A before Z
    const thu = await tco('show', parentId, '--date', '2026-02-26');
    expect((thu.body.subtasks as Array<{ title: string }>).map(s => s.title)).toEqual(['A', 'Z']);
  });

  itWithPosixPermissions('Round 2 #4 & #5: overlapping unreadable dir refuses wrong parent while goal-only child stays visible', async () => {
    // #4: TaskChute/Task/Sub/Linker.md -> [[G/H/Deep]] should NOT resolve to TaskChute/Task/G/H/Deep.md when Other/G/H is unreadable
    await box.write('TaskChute/Task/G/H/Deep.md', '---\ntaskId: tc-task-deep-in-task\ntags: [task]\n---\n');
    await box.write('Other/G/H/Deep.md', '# shallower note outside task folder\n');
    await box.write('TaskChute/Task/Sub/Linker.md', '---\ntaskId: tc-task-linker\ntags: [task]\nparent_task: "[[G/H/Deep]]"\n---\n');

    // #5: Goal-only child (no taskId, no tags, no #task, no estimate) with explicit [[TaskChute/Goals/G]] stays in Root subtasks
    await box.write('TaskChute/Goals/G.md', '---\nstatus: todo\n---\n');
    await box.write('TaskChute/Task/GoalRoot.md', '---\ntaskId: tc-task-goal-root\ntags: [task]\n---\n');
    await box.write('TaskChute/Task/GoalOnlyChild.md', [
      '---',
      'goal: "[[TaskChute/Goals/G]]"',
      'parent_task: "[[TaskChute/Task/GoalRoot]]"',
      '---',
      '# GoalOnlyChild',
      '',
    ].join('\n'));

    const unreadableDir = join(box.vault, 'Other/G/H');
    await chmod(unreadableDir, 0o000);
    try {
      const linkerShow = await tco('show', 'tc-task-linker', '--date', DAY);
      expect(linkerShow.exitCode).toBeUndefined();
      expect(linkerShow.body.parent).toBeNull();

      const rootShow = await tco('show', 'tc-task-goal-root', '--date', DAY);
      expect(rootShow.exitCode).toBeUndefined();
      expect(rootShow.body.subtasks).toEqual([
        { taskId: null, title: 'GoalOnlyChild', filePath: 'TaskChute/Task/GoalOnlyChild.md' },
      ]);
    } finally {
      await chmod(unreadableDir, 0o755);
    }
  });

  it('Round 2 #6 & #7: excludes YAML 1.1 merge-only taskId memos symmetrically and ignores merge-only project goals', async () => {
    await box.write('TaskChute/Task/SymRoot.md', '---\ntaskId: tc-task-sym-root\ntags: [task]\n---\n');

    // #6: Memo with taskId ONLY from <<: *base (no tags/#task/estimate/goal)
    await box.write('TaskChute/Task/MergeMemo.md', [
      '---',
      'base: &base',
      '  taskId: tc-task-mergememo',
      '<<: *base',
      'parent_task: "[[SymRoot]]"',
      '---',
      'Plain memo',
      '',
    ].join('\n'));

    // #7: Project MP with goal ONLY from <<: *base, referenced by plain memo
    await box.write('TaskChute/Projects/MP.md', [
      '---',
      'base: &base',
      '  goal: "[[Goal - Alpha]]"',
      '<<: *base',
      'status: in-progress',
      '---',
      '# MP',
      '',
    ].join('\n'));
    await box.write('TaskChute/Task/MemoViaMP.md', [
      '---',
      'project: "[[MP]]"',
      'parent_task: "[[SymRoot]]"',
      '---',
      'Plain memo linked to MP',
      '',
    ].join('\n'));

    const rootShow = await tco('show', 'tc-task-sym-root', '--date', DAY);
    expect(rootShow.exitCode).toBeUndefined();
    expect(rootShow.body.subtasks).toEqual([]);

    const memoShow = await tco('show', 'tc-task-mergememo', '--date', DAY);
    expect(memoShow.exitCode).toBeUndefined();
    expect(memoShow.body.parent).toBeNull();
    expect(memoShow.body.subtasks).toEqual([]);
  });

  it('Round 3 #1: rejects parent_goal hijacking identically when goalsFolder is a symlink inside the vault', async () => {
    await box.write('TaskChute/Task/SymGoalParent.md', [
      '---',
      'taskId: tc-task-symgoal-p',
      `target_date: ${DAY}`,
      'tags: [task]',
      'goal: "[[TaskChute/Goals/G]]"',
      '---',
      '',
    ].join('\n'));

    // 1. Normal goalsFolder
    await box.write('TaskChute/Goals/Nested/TopG.md', '---\nstatus: todo\n---\n');
    await box.write('TaskChute/Goals/G.md', '---\nstatus: todo\nparent_goal: "[[TopG]]"\n---\n');

    const normalRes = await tco('add', 'TopG', '--date', DAY, '--parent', 'tc-task-symgoal-p');
    expect(normalRes.exitCode).toBe(1);
    expect(normalRes.body.code).toBe('conflict');
    expect(normalRes.body.error).toContain('hijack the parent_goal link of goal');

    // 2. Replace TaskChute/Goals with an in-vault symlink to Storage/LongPath/Subfolder/Goals
    await rm(join(box.vault, 'TaskChute/Goals'), { recursive: true, force: true });
    await box.write('Storage/LongPath/Subfolder/Goals/Nested/TopG.md', '---\nstatus: todo\n---\n');
    await box.write('Storage/LongPath/Subfolder/Goals/G.md', '---\nstatus: todo\nparent_goal: "[[TopG]]"\n---\n');
    await symlink(
      join(box.vault, 'Storage/LongPath/Subfolder/Goals'),
      join(box.vault, 'TaskChute/Goals'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );

    const goalShow = await tco('goal', 'show', 'G');
    expect(goalShow.exitCode).toBeUndefined();
    expect((goalShow.body.goal as { parent: unknown }).parent).toEqual({
      path: 'TaskChute/Goals/Nested/TopG.md',
      name: 'TopG',
    });

    const beforeTaskFiles = await readdir(join(box.vault, 'TaskChute/Task'));
    const symlinkRes = await tco('add', 'TopG', '--date', DAY, '--parent', 'tc-task-symgoal-p');
    expect(symlinkRes.exitCode).toBe(1);
    expect(symlinkRes.body.code).toBe('conflict');
    expect(symlinkRes.body.error).toContain('hijack the parent_goal link of goal');

    // Also verify refusal happens before draining stdin
    const services = await createServices(box.vault);
    const readStdin = jest.fn(async () => 'prompt\n');
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);
    log.mockClear();
    exit.mockClear();
    await addCommand(
      services,
      'TopG',
      { json: true, date: DAY, ai: true, promptFile: '-', parent: 'tc-task-symgoal-p' },
      readStdin,
    );
    expect(exit).toHaveBeenCalledWith(1);
    expect(JSON.parse(log.mock.calls.at(-1)![0] as string)).toMatchObject({ success: false, code: 'conflict' });
    expect(readStdin).not.toHaveBeenCalled();
    expect(await readdir(join(box.vault, 'TaskChute/Task'))).toEqual(beforeTaskFiles);
  });

  itWithPosixPermissions('Round 3 #2: does not fall back from unreadable project_path to stale project, while honoring deleted file and direct own goal', async () => {
    await box.write('TaskChute/Goals/G.md', '---\nstatus: todo\n---\n');
    await box.write('TaskChute/Projects/Stale.md', '---\nstatus: in-progress\ngoal: "[[TaskChute/Goals/G]]"\n---\n');
    await box.write('Secret/Real.md', '---\nstatus: in-progress\n---\n');
    await box.write('TaskChute/Task/FallbackRoot.md', '---\ntaskId: tc-task-fb-root\ntags: [task]\n---\n');
    await box.write('TaskChute/Task/Memo.md', [
      '---',
      'project_path: Secret/Real.md',
      'project: "[[TaskChute/Projects/Stale]]"',
      'parent_task: "[[TaskChute/Task/FallbackRoot]]"',
      '---',
      '# Memo',
      '',
    ].join('\n'));
    await box.write('TaskChute/Task/MemoOwnGoal.md', [
      '---',
      'project_path: Secret/Real.md',
      'project: "[[TaskChute/Projects/Stale]]"',
      'goal: "[[TaskChute/Goals/G]]"',
      'parent_task: "[[TaskChute/Task/FallbackRoot]]"',
      '---',
      '# MemoOwnGoal',
      '',
    ].join('\n'));

    // 1. Secret readable & Real.md exists -> Memo excluded, MemoOwnGoal included
    const readable = await tco('show', 'tc-task-fb-root', '--date', DAY);
    expect(readable.exitCode).toBeUndefined();
    expect((readable.body.subtasks as Array<{ title: string }>).map(s => s.title)).toEqual(['MemoOwnGoal']);

    // 2 & 3. Secret unreadable -> Memo STILL excluded (no fallback to Stale), MemoOwnGoal STILL included (own direct goal)
    const secretDir = join(box.vault, 'Secret');
    await chmod(secretDir, 0o000);
    try {
      const unreadable = await tco('show', 'tc-task-fb-root', '--date', DAY);
      expect(unreadable.exitCode).toBeUndefined();
      expect((unreadable.body.subtasks as Array<{ title: string }>).map(s => s.title)).toEqual(['MemoOwnGoal']);
    } finally {
      await chmod(secretDir, 0o755);
    }

    // 4. Secret readable & Real.md deleted -> absence certain -> Memo falls back to Stale.md -> included
    await rm(join(box.vault, 'Secret/Real.md'));
    const deleted = await tco('show', 'tc-task-fb-root', '--date', DAY);
    expect(deleted.exitCode).toBeUndefined();
    expect((deleted.body.subtasks as Array<{ title: string }>).map(s => s.title)).toEqual(['Memo', 'MemoOwnGoal']);
  });

  it('Round 3 #3: add --parent rejects unresolved relative parent project that resolves at child path (before stdin), while copying unresolved plain strings', async () => {
    await box.write('TaskChute/Projects/Launch.md', '---\nstatus: in-progress\ngoal: "[[Goal - Beta]]"\n---\n');
    await box.write('TaskChute/Task/Sub/RelParent.md', [
      '---',
      'taskId: tc-task-rel-parent',
      `target_date: ${DAY}`,
      'tags: [task]',
      'project: "[[../Projects/Launch]]"',
      '---',
      '',
    ].join('\n'));
    await box.write('TaskChute/Task/Sub/PlainParent.md', [
      '---',
      'taskId: tc-task-plain-parent',
      `target_date: ${DAY}`,
      'tags: [task]',
      'project: "UnresolvedPlain"',
      '---',
      '',
    ].join('\n'));

    const beforeFiles = await box.files();
    const services = await createServices(box.vault);
    const readStdin = jest.fn(async () => 'prompt\n');
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);
    log.mockClear();
    exit.mockClear();

    await addCommand(
      services,
      'Kid',
      { json: true, date: DAY, ai: true, promptFile: '-', parent: 'tc-task-rel-parent' },
      readStdin,
    );
    expect(exit).toHaveBeenCalledWith(1);
    expect(JSON.parse(log.mock.calls.at(-1)![0] as string)).toMatchObject({
      success: false,
      code: 'conflict',
    });
    expect(readStdin).not.toHaveBeenCalled();
    expect(await box.files()).toEqual(beforeFiles);

    // Explicit --project bypasses implicit inheritance and succeeds
    const explicit = await tco('add', 'KidExplicit', '--date', DAY, '--parent', 'tc-task-rel-parent', '--project', 'Custom');
    expect(explicit.exitCode).toBeUndefined();
    expect(await box.readText(explicit.body.filePath as string)).toContain('project: Custom');

    // Unresolved plain string project on parent is still copied to child
    const plainChild = await tco('add', 'KidPlain', '--date', DAY, '--parent', 'tc-task-plain-parent');
    expect(plainChild.exitCode).toBeUndefined();
    expect(await box.readText(plainChild.body.filePath as string)).toContain('project: UnresolvedPlain');
  });

  itWithPosixPermissions('Round 4 #1: suppresses stale project fallback when an ancestor of symlinked projectsFolder is unreadable', async () => {
    await rm(join(box.vault, 'TaskChute/Projects'), { recursive: true, force: true });
    await box.write('TaskChute/Goals/G.md', '---\nstatus: todo\n---\n');
    await box.write('Stale.md', '---\nstatus: in-progress\ngoal: "[[TaskChute/Goals/G]]"\n---\n');
    await box.write('Storage/LongPath/Subfolder/Projects/Real.md', '---\nstatus: in-progress\n---\n');
    await symlink(
      join(box.vault, 'Storage/LongPath/Subfolder/Projects'),
      join(box.vault, 'TaskChute/Projects'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    await box.write(SETTINGS, JSON.stringify({
      locationMode: 'vaultRoot',
      goalFeatureEnabled: true,
      goalsFolder: 'TaskChute/Goals',
      projectsFolder: 'TaskChute/Projects',
    }));
    await box.write('TaskChute/Task/SymProjRoot.md', '---\ntaskId: tc-task-symproj-root\ntags: [task]\n---\n');
    await box.write('TaskChute/Task/Memo.md', [
      '---',
      'project_path: TaskChute/Projects/Real.md',
      'project: "[[Stale]]"',
      'parent_task: "[[TaskChute/Task/SymProjRoot]]"',
      '---',
      '# Memo',
      '',
    ].join('\n'));

    // 1. Normal: Real.md exists (no goal) -> subtasks empty
    const normal = await tco('show', 'tc-task-symproj-root', '--date', DAY);
    expect(normal.exitCode).toBeUndefined();
    expect(normal.body.subtasks).toEqual([]);

    // 2. Ancestor Subfolder unreadable -> logical TaskChute/Projects recorded as unreadable -> NO fallback to Stale
    const ancestorDir = join(box.vault, 'Storage/LongPath/Subfolder');
    await chmod(ancestorDir, 0o000);
    try {
      const unreadable = await tco('show', 'tc-task-symproj-root', '--date', DAY);
      expect(unreadable.exitCode).toBeUndefined();
      expect(unreadable.body.subtasks).toEqual([]);
    } finally {
      await chmod(ancestorDir, 0o755);
    }

    // 3. Restored permissions -> still empty
    const restored = await tco('show', 'tc-task-symproj-root', '--date', DAY);
    expect(restored.exitCode).toBeUndefined();
    expect(restored.body.subtasks).toEqual([]);

    // 4. Actual Real.md deleted -> absence certain -> falls back to Stale -> Memo appears
    await rm(join(box.vault, 'Storage/LongPath/Subfolder/Projects/Real.md'));
    const deleted = await tco('show', 'tc-task-symproj-root', '--date', DAY);
    expect(deleted.exitCode).toBeUndefined();
    expect((deleted.body.subtasks as Array<{ title: string }>).map(s => s.title)).toEqual(['Memo']);
  });

  it('Round 4 #2: normalizes U+0020, U+00A0, and U+202F in explicit project_path for add --parent inheritance and hijack detection', async () => {
    await box.write('TaskChute/Goals/G.md', '---\nstatus: todo\n---\n');
    await box.write('TaskChute/Projects/Real Name.md', '---\nstatus: in-progress\ngoal: "[[G]]"\n---\n');
    await box.write('TaskChute/Projects/Stale.md', '---\nstatus: in-progress\n---\n');

    const variants: Array<[string, string]> = [
      ['sp20', ' '],
      ['spa0', '\u00a0'],
      ['sp202f', '\u202f'],
    ];
    for (const [tag, space] of variants) {
      const parentId = `tc-task-nbsp-${tag}`;
      await box.write(`TaskChute/Task/Parent-${tag}.md`, [
        '---',
        `taskId: ${parentId}`,
        `target_date: ${DAY}`,
        'tags: [task]',
        `project_path: "TaskChute/Projects/Real${space}Name.md"`,
        'project: "[[TaskChute/Projects/Stale]]"',
        '---',
        '',
      ].join('\n'));

      // 1. Inheritance picks Real Name (not Stale)
      const child = await tco('add', `Child-${tag}`, '--date', DAY, '--parent', parentId);
      expect(child.exitCode).toBeUndefined();
      const raw = await box.readText(child.body.filePath as string);
      expect(raw).toContain('project: \'[[Real Name]]\'');
      expect(raw).not.toContain('Stale');

      // 2. Adding G hijacks Real Name.md's goal [[G]] -> conflict
      const hijack = await tco('add', 'G', '--date', DAY, '--parent', parentId);
      expect(hijack.exitCode).toBe(1);
      expect(hijack.body.code).toBe('conflict');
      expect(hijack.body.error).toContain('hijack the goal link of project');
    }
  });

  itWithPosixPermissions('Round 4 #2: show normalizes narrow spaces in project_path for both readable and unreadable Secret Dir', async () => {
    await box.write('TaskChute/Goals/G.md', '---\nstatus: todo\n---\n');
    await box.write('TaskChute/Projects/Stale.md', '---\nstatus: in-progress\ngoal: "[[TaskChute/Goals/G]]"\n---\n');
    await box.write('Secret Dir/Real.md', '---\nstatus: in-progress\n---\n');
    await box.write('TaskChute/Task/NbspShowRoot.md', '---\ntaskId: tc-task-nbsp-root\ntags: [task]\n---\n');

    for (const [tag, space] of [['20', ' '], ['A0', '\u00a0'], ['202F', '\u202f']] as const) {
      await box.write(`TaskChute/Task/Memo-${tag}.md`, [
        '---',
        `project_path: "Secret${space}Dir/Real.md"`,
        'project: "[[TaskChute/Projects/Stale]]"',
        'parent_task: "[[TaskChute/Task/NbspShowRoot]]"',
        '---',
        `# Memo-${tag}`,
        '',
      ].join('\n'));
    }

    // Readable: all 3 resolve to Secret Dir/Real.md (no goal) -> subtasks empty
    const readable = await tco('show', 'tc-task-nbsp-root', '--date', DAY);
    expect(readable.exitCode).toBeUndefined();
    expect(readable.body.subtasks).toEqual([]);

    // Unreadable Secret Dir: all 3 match unreadable Secret Dir -> NO fallback to Stale -> subtasks empty
    const secretDir = join(box.vault, 'Secret Dir');
    await chmod(secretDir, 0o000);
    try {
      const unreadable = await tco('show', 'tc-task-nbsp-root', '--date', DAY);
      expect(unreadable.exitCode).toBeUndefined();
      expect(unreadable.body.subtasks).toEqual([]);
    } finally {
      await chmod(secretDir, 0o755);
    }
  });

  it('Round 5: keeps valid parent/subtask links when an unrelated self-referential symlink sits at vault root', async () => {
    await box.write('TaskChute/Task/LoopRoot.md', [
      '---',
      'taskId: tc-task-loop-root',
      `target_date: ${DAY}`,
      'tags: [task]',
      '---',
      '',
    ].join('\n'));
    await box.write('TaskChute/Task/Sub/LoopChild.md', [
      '---',
      'taskId: tc-task-loop-child',
      `target_date: ${DAY}`,
      'tags: [task]',
      'parent_task: "[[LoopRoot]]"',
      '---',
      '',
    ].join('\n'));

    await symlink('Unrelated', join(box.vault, 'Unrelated'));

    const childShow = await tco('show', 'tc-task-loop-child', '--date', DAY);
    expect(childShow.exitCode).toBeUndefined();
    expect(childShow.body.parent).toEqual({
      taskId: 'tc-task-loop-root',
      title: 'LoopRoot',
      filePath: 'TaskChute/Task/LoopRoot.md',
    });

    const rootShow = await tco('show', 'tc-task-loop-root', '--date', DAY);
    expect(rootShow.exitCode).toBeUndefined();
    expect(rootShow.body.subtasks).toEqual([
      {
        taskId: 'tc-task-loop-child',
        title: 'LoopChild',
        filePath: 'TaskChute/Task/Sub/LoopChild.md',
      },
    ]);
  });
});
