import { readdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { runCli } from '../../src/cli';
import { addCommand } from '../../src/commands/add';
import { editCommand } from '../../src/commands/edit';
import { VaultService } from '../../src/services/VaultService';
import { ExecutionSandbox } from './execution-sandbox';

const DAY = '2026-02-26';
const SETTINGS = '.obsidian/plugins/taskchute-plus/data.json';
const BETA = 'TaskChute/Goals/Goal - Beta.md';
const ALPHA = 'TaskChute/Goals/Goal - Alpha.md';
const LAUNCH = 'TaskChute/Projects/Project - Launch.md';

describe('tco add / edit --goal, --no-goal (LEV-468)', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
    await box.write(SETTINGS, JSON.stringify({ locationMode: 'vaultRoot', goalFeatureEnabled: true, goalsFolder: 'TaskChute/Goals' }));
    await box.write(BETA, '---\nstatus: in-progress\n---\n## 目的\n');
    await box.write(ALPHA, '---\nstatus: todo\n---\n');
    await box.write(LAUNCH, '---\nstatus: in-progress\ngoal: "[[Goal - Beta]]"\n---\n# Launch\n');
  });
  afterEach(async () => {
    await box.tearDown();
  });

  async function tco(...args: string[]): Promise<{ exitCode: number | undefined; body: Record<string, unknown> }> {
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);
    log.mockClear();
    exit.mockClear();
    await runCli(['node', 'tco', ...args, '--vault', box.vault, '--json']);
    const printed = log.mock.calls.at(-1)?.[0] as string | undefined;
    return { exitCode: (exit.mock.calls[0] as [number] | undefined)?.[0], body: printed ? JSON.parse(printed) as Record<string, unknown> : {} };
  }

  async function add(name: string, ...args: string[]): Promise<{ taskId: string; path: string; body: Record<string, unknown> }> {
    const added = await tco('add', name, '--date', DAY, ...args);
    expect(added.exitCode).toBeUndefined();
    return { taskId: added.body.taskId as string, path: added.body.filePath as string, body: added.body };
  }

  async function taskNotes(): Promise<string[]> {
    return (await readdir(join(box.vault, 'TaskChute/Task'))).sort();
  }

  it('add --goal <display name> writes goal: "[[<note name>]]" last, and goal show lists the task as its own', async () => {
    const { taskId, path, body } = await add('Write the outline', '--goal', 'Beta');

    expect(body).toMatchObject({ success: true, goal: { path: BETA, name: 'Beta' }, warnings: [] });
    expect(await box.readText(path)).toBe([
      '---',
      `target_date: '${DAY}'`,
      `taskId: ${taskId}`,
      'tags:',
      '  - task',
      'goal: "[[Goal - Beta]]"',
      '---',
      '',
      '# Write the outline',
      '',
    ].join('\n'));
    const show = await tco('goal', 'show', 'Beta');
    expect(show.body.tasks).toEqual([{ taskId, path, name: 'Write the outline', source: 'task', projectPath: null }]);
  });

  it('writes the vault path (no .md) when another note in the vault has the goal\'s note name', async () => {
    await box.write('Archive/goal - beta.md', '# an old note\n');

    const { path, body } = await add('Dup', '--goal', BETA);

    expect(body.goal).toEqual({ path: BETA, name: 'Beta' });
    expect(await box.readText(path)).toContain('\ngoal: "[[TaskChute/Goals/Goal - Beta]]"\n---\n');
  });

  it('counts the new task\'s own note: a task named like the goal note gets the vault path', async () => {
    const { path } = await add('Goal - Alpha', '--goal', 'Alpha');

    expect(path).toBe('TaskChute/Task/Goal - Alpha.md');
    expect(await box.readText(path)).toContain('\ngoal: "[[TaskChute/Goals/Goal - Alpha]]"\n---\n');
  });

  it('refuses a goal that is missing, named twice, or whose name a link cannot hold, and writes nothing', async () => {
    await box.write('TaskChute/Goals/A/Goal - Twin.md', '---\n---\n');
    await box.write('TaskChute/Goals/B/Goal - Twin.md', '---\n---\n');
    await box.write('TaskChute/Goals/Goal - C#.md', '---\n---\n');
    const notes = await taskNotes();

    const missing = await tco('add', 'x', '--goal', 'Nope');
    expect(missing).toEqual({ exitCode: 1, body: { success: false, error: 'Goal not found: "Nope"', code: 'not_found' } });

    const twice = await tco('add', 'x', '--goal', 'Twin');
    expect(twice.exitCode).toBe(1);
    expect(twice.body.candidates).toEqual([
      { path: 'TaskChute/Goals/A/Goal - Twin.md', name: 'Twin' },
      { path: 'TaskChute/Goals/B/Goal - Twin.md', name: 'Twin' },
    ]);

    const hash = await tco('add', 'x', '--goal', 'C#');
    expect(hash.exitCode).toBe(1);
    expect(hash.body.error).toMatch(/^A link to TaskChute\/Goals\/Goal - C#\.md would not lead back to it/);

    expect(await tco('add', 'x', '--goal', ' ')).toEqual({ exitCode: 1, body: { success: false, error: '--goal must not be empty.', code: 'invalid_argument' } });

    expect(await taskNotes()).toEqual(notes);
  });

  it('spells the link from the vault as it is once stdin is read, for add and edit', async () => {
    const services = await box.services();
    const twinWhileReading = (twin: string, text: string) => async () => {
      await box.write(twin, '---\n---\n');
      return text;
    };
    const log = jest.mocked(console.log);

    const readPrompt = twinWhileReading('Archive/Goal - Beta.md', 'Write it.\n');
    await addCommand(services, 'Late', { json: true, date: DAY, ai: true, promptFile: '-', goal: 'Beta' }, readPrompt);
    const added = JSON.parse(log.mock.calls.at(-1)?.[0] as string) as { filePath: string };
    expect(await box.readText(added.filePath)).toContain('\ngoal: "[[TaskChute/Goals/Goal - Beta]]"\n');

    const { taskId, path } = await add('Later');
    const readBody = twinWhileReading('Archive/Goal - Alpha.md', 'New body.\n');
    await editCommand(services, taskId, { json: true, goal: 'Alpha', bodyFile: '-' }, readBody);
    expect(await box.readText(path)).toContain('\ngoal: "[[TaskChute/Goals/Goal - Alpha]]"\n');
  });

  it('chooses the goal again before naming the note, so a note made meanwhile does not take the name', async () => {
    const services = await box.services();
    const load = services.goalService.loadGoalNotes.bind(services.goalService);
    let loads = 0;
    services.goalService.loadGoalNotes = async () => {
      loads += 1;
      if (loads === 2) await box.write('TaskChute/Task/Raced.md', '---\ntags:\n  - task\n---\n');
      return load();
    };
    const log = jest.mocked(console.log);

    await addCommand(services, 'Raced', { json: true, date: DAY, ai: true, promptFile: '-', goal: 'Beta' }, async () => 'Do it.\n');
    expect(loads).toBe(2);
    expect(JSON.parse(log.mock.calls.at(-1)?.[0] as string)).toMatchObject({ success: true, filePath: 'TaskChute/Task/Raced (1).md' });
  });

  it('links goals in a symlinked goals folder, which the vault-wide walk skips, as Obsidian sees them', async () => {
    for (const goal of ['Goal - Far.md', 'A/Goal - Twin.md', 'B/Goal - Twin.md']) {
      await box.write(`.store/goals/${goal}`, '---\nstatus: todo\n---\n');
    }
    await symlink(join(box.vault, '.store/goals'), join(box.vault, 'Linked'));
    await box.write(SETTINGS, JSON.stringify({ locationMode: 'vaultRoot', goalFeatureEnabled: true, goalsFolder: 'Linked' }));
    await box.write('TaskChute/Projects/Project - Remote.md', '---\nstatus: todo\ngoal: "[[Goal - Far]]"\n---\n');

    const far = await add('Far', '--goal', 'Far');
    expect(far.body.goal).toEqual({ path: 'Linked/Goal - Far.md', name: 'Far' });
    expect(await box.readText(far.path)).toContain('\ngoal: "[[Goal - Far]]"\n');

    const twin = await add('Twin', '--goal', 'Linked/B/Goal - Twin.md');
    expect(await box.readText(twin.path)).toContain('\ngoal: "[[Linked/B/Goal - Twin]]"\n');

    const carried = await add('Carried', '--project', 'Project - Remote', '--goal', 'Far');
    expect(await box.readText(carried.path)).not.toContain('\ngoal:');
    const show = await tco('goal', 'show', 'Far');
    expect(show.body.tasks).toEqual([
      expect.objectContaining({ path: far.path, source: 'task' }),
      expect.objectContaining({ path: carried.path, source: 'project' }),
    ]);
  });

  it('finds a goal by a vault path longer than a task name may be', async () => {
    const deep = `TaskChute/Goals/${'深い階層/'.repeat(60)}Goal - Deep.md`;
    await box.write(deep, '---\n---\n');
    const { path } = await add('Deep', '--goal', deep);
    expect(await box.readText(path)).toContain('\ngoal: "[[Goal - Deep]]"\n');
  });

  it('refuses --goal and --no-goal while the goal feature is off, writing nothing', async () => {
    const { taskId, path } = await add('Plain');
    const before = await box.readText(path);
    await box.write(SETTINGS, JSON.stringify({ locationMode: 'vaultRoot' }));
    const notes = await taskNotes();
    const off = { success: false, error: 'Goal feature is off (goalFeatureEnabled is not enabled in plugin settings).', code: 'goal_feature_off' };

    expect(await tco('add', 'x', '--goal', 'Beta')).toEqual({ exitCode: 1, body: off });
    expect(await tco('edit', taskId, '--goal', 'Beta')).toEqual({ exitCode: 1, body: off });
    expect(await tco('edit', taskId, '--no-goal')).toEqual({ exitCode: 1, body: off });
    expect(await taskNotes()).toEqual(notes);
    expect(await box.readText(path)).toBe(before);
  });

  it('edit --goal changes only the goal line, a second run writes nothing, and --no-goal removes only that line', async () => {
    const { taskId, path } = await add('Edit me', '--time', '09:00', '--goal', 'Alpha');
    const withAlpha = await box.readText(path);

    const moved = await tco('edit', taskId, '--goal', 'Beta');
    expect(moved.body).toMatchObject({
      success: true,
      changed: ['goal'],
      before: { goal: '[[Goal - Alpha]]' },
      after: { goal: '[[Goal - Beta]]' },
      goal: { path: BETA, name: 'Beta' },
      warnings: [],
    });
    const withBeta = await box.readText(path);
    expect(withBeta).toBe(withAlpha.replace('goal: "[[Goal - Alpha]]"', 'goal: "[[Goal - Beta]]"'));

    const again = await tco('edit', taskId, '--goal', BETA);
    expect(again.body).toMatchObject({ success: true, changed: [], goal: { path: BETA, name: 'Beta' } });
    expect(await box.readText(path)).toBe(withBeta);

    const removed = await tco('edit', taskId, '--no-goal');
    expect(removed.body).toMatchObject({ success: true, changed: ['goal'], after: { goal: null }, goal: null, warnings: [] });
    expect(await box.readText(path)).toBe(withBeta.replace('goal: "[[Goal - Beta]]"\n', ''));

    const none = await tco('edit', taskId, '--no-goal');
    expect(none.body).toMatchObject({ success: true, changed: [], goal: null });
  });

  it('keeps a goal line that already leads to the goal, however it is spelled', async () => {
    const { taskId, path } = await add('Spelled');
    await box.write(path, (await box.readText(path)).replace('---\n\n#', 'goal: \'[[TaskChute/Goals/Goal - Beta|B]]\'\n---\n\n#'));
    const before = await box.readText(path);

    const edited = await tco('edit', taskId, '--goal', 'Beta');

    expect(edited.body).toMatchObject({ success: true, changed: [], goal: { path: BETA, name: 'Beta' } });
    expect(await box.readText(path)).toBe(before);
  });

  it('warns of the project\'s goal and then of a target_date written to keep the task on its day (LEV-534)', async () => {
    const { taskId, path } = await add('Undated', '--project', 'Project - Launch');
    await box.write(path, (await box.readText(path)).replace(/^target_date: .*\n/mu, ''));
    jest.spyOn(VaultService.prototype, 'birthtimeMs').mockResolvedValue(new Date(2026, 1, 20, 12).getTime());
    const real = process.platform;
    Object.defineProperty(process, 'platform', { value: 'linux' });

    const edited = await tco('edit', taskId, '--goal', 'Alpha').finally(() => Object.defineProperty(process, 'platform', { value: real }));

    expect(edited.body).toMatchObject({
      changed: ['goal', 'target_date'],
      warnings: [{ code: 'project-goal-not-inherited' }, { code: 'target-date-written', path, targetDate: '2026-02-20' }],
    });
  });

  it('warns when the task\'s project gives it a different goal, and still writes', async () => {
    const added = await add('Overrides', '--project', 'Project - Launch', '--goal', 'Alpha');
    const warning = {
      code: 'project-goal-not-inherited',
      path: LAUNCH,
      message: `This task's own goal "Alpha" overrides the goal "Beta" of its project ${LAUNCH}, so the task does not inherit that goal.`,
    };
    expect(added.body).toMatchObject({ goal: { path: ALPHA, name: 'Alpha' }, warnings: [warning] });
    expect(await box.readText(added.path)).toContain('\nproject: Project - Launch\ngoal: "[[Goal - Alpha]]"\n---\n');

    const plain = await add('Later');
    const edited = await tco('edit', plain.taskId, '--project', 'Project - Launch', '--goal', 'Alpha');
    expect(edited.body).toMatchObject({ changed: ['project', 'goal'], warnings: [warning] });
  });

  it('add leaves the goal to the project when the project already has it, as the plugin\'s add-task modal does', async () => {
    const { path, body } = await add('Carried', '--project', 'Project - Launch', '--goal', 'Beta');

    expect(body).toMatchObject({ goal: { path: BETA, name: 'Beta' }, warnings: [] });
    expect(await box.readText(path)).not.toContain('goal:');
    const show = await tco('goal', 'show', 'Beta');
    expect(show.body.tasks).toMatchObject([{ path, source: 'project', projectPath: LAUNCH }]);
  });

  it('edit --goal writes the task\'s own goal even when its project has the same one, as the plugin\'s goal picker does', async () => {
    const { taskId, path } = await add('Picked', '--project', 'Project - Launch');

    const edited = await tco('edit', taskId, '--goal', 'Beta');

    expect(edited.body).toMatchObject({ changed: ['goal'], warnings: [] });
    expect(await box.readText(path)).toContain('\ngoal: "[[Goal - Beta]]"\n---\n');
  });

  it('names the goal, how the task gets it, and each warning in human output', async () => {
    const log = jest.mocked(console.log);
    const printed = async (...args: string[]): Promise<string[]> => {
      log.mockClear();
      await runCli(['node', 'tco', 'add', ...args, '--date', DAY, '--vault', box.vault]);
      return log.mock.calls.map(call => String(call[0])).filter(line => /Goal|Warning/.test(line));
    };

    expect(await printed('Own', '--goal', 'Alpha')).toEqual([`  Goal: Alpha (${ALPHA})`]);
    expect(await printed('Carried', '--project', 'Project - Launch', '--goal', 'Beta')).toEqual([`  Goal: Beta (${BETA}, through its project)`]);
    expect(await printed('Overrides', '--project', 'Project - Launch', '--goal', 'Alpha')).toEqual([
      `  Goal: Alpha (${ALPHA})`,
      `Warning: This task's own goal "Alpha" overrides the goal "Beta" of its project ${LAUNCH}, so the task does not inherit that goal.`,
    ]);
  });

  it('refuses --goal together with --no-goal', async () => {
    const { taskId } = await add('Both');

    expect(await tco('edit', taskId, '--goal', 'Beta', '--no-goal')).toEqual({
      exitCode: 1, body: { success: false, error: '--goal and --no-goal cannot be used together.', code: 'invalid_argument' },
    });
  });
});
