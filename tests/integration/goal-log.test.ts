import { runCli } from '../../src/cli';
import { goalLogCommand } from '../../src/commands/goalLog';
import { VaultService } from '../../src/services/VaultService';
import { at, ExecutionSandbox } from './execution-sandbox';

const SETTINGS = '.obsidian/plugins/taskchute-plus/data.json';
const GOALS = 'TaskChute/Goals';

describe('tco goal log (LEV-486)', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
  });

  afterEach(async () => {
    delete process.env.TCO_READONLY;
    await box.tearDown();
  });

  async function tco(...args: string[]): Promise<{ exitCode: number | undefined; body: Record<string, unknown> }> {
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);
    log.mockClear();
    exit.mockClear();
    await runCli(['node', 'tco', ...args, '--vault', box.vault, '--json']);
    const printed = log.mock.calls.at(-1)?.[0] as string | undefined;
    return {
      exitCode: (exit.mock.calls[0] as [number] | undefined)?.[0],
      body: printed ? JSON.parse(printed) as Record<string, unknown> : {},
    };
  }

  async function enableGoals(extra: Record<string, unknown> = {}): Promise<void> {
    await box.writeJson(SETTINGS, {
      locationMode: 'vaultRoot',
      goalFeatureEnabled: true,
      goalsFolder: GOALS,
      ...extra,
    });
  }

  it('appends a dated log entry, collapses newlines, adds ## メモ when needed, and formats human output', async () => {
    await enableGoals();
    await box.write(`${GOALS}/Goal - 講座で見せる.md`, [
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

    const fixedNow = at('2026-12-12', '10:30');
    const services = await box.services();
    const logSpy = jest.mocked(console.log);
    const exitSpy = jest.mocked(process.exit);
    logSpy.mockClear();
    exitSpy.mockClear();

    await goalLogCommand(services, '講座で見せる', '対象は初心者に\n絞る', { json: true }, fixedNow);
    expect(exitSpy).not.toHaveBeenCalled();
    expect(JSON.parse(logSpy.mock.calls.at(-1)?.[0] as string)).toEqual({
      success: true,
      action: 'goal-log',
      goal: {
        path: `${GOALS}/Goal - 講座で見せる.md`,
        name: '講座で見せる',
      },
      date: '2026-12-12',
      text: '対象は初心者に 絞る',
      line: '- 2026-12-12 対象は初心者に 絞る',
      task: null,
      addedNotesHeading: true,
      warnings: [],
    });

    // Human output on a second append does not add another heading.
    const human = await box.text(s => goalLogCommand(s, '講座で見せる', '資料をレビューした', { json: false }, at('2026-12-13', '09:00')));
    expect(human.stdout).toBe([
      `Logged to 講座で見せる (${GOALS}/Goal - 講座で見せる.md):`,
      '  - 2026-12-13 資料をレビューした',
    ].join('\n'));

    expect(await box.readText(`${GOALS}/Goal - 講座で見せる.md`)).toBe([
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
      '## メモ',
      '',
      '- 2026-12-12 対象は初心者に 絞る',
      '',
      '- 2026-12-13 資料をレビューした',
      '',
    ].join('\n'));
  });

  it('supports --task with taskId, custom title alias, duplicate basename, running, and title:<name>', async () => {
    await enableGoals();
    await tco('goal', 'add', '講座で見せる');

    const slide = await tco('add', 'スライドを作る', '--date', '2026-12-12');
    const slideId = slide.body.taskId as string;

    const renamed = await tco('add', 'task-file-name');
    const renamedId = renamed.body.taskId as string;
    await tco('edit', renamedId, '--title', '告知文を書く');

    const dupTask = await tco('add', '重複タスク');
    const dupTaskId = dupTask.body.taskId as string;
    await box.write('Archive/重複タスク.md', '# archived copy\n');

    const fixedNow = at('2026-12-12', '11:00');
    const runJson = async (taskSelector: string, text: string): Promise<Record<string, unknown>> => {
      const logSpy = jest.mocked(console.log);
      const exitSpy = jest.mocked(process.exit);
      logSpy.mockClear();
      exitSpy.mockClear();
      await goalLogCommand(await box.services(), '講座で見せる', text, { json: true, task: taskSelector }, fixedNow);
      expect(exitSpy).not.toHaveBeenCalled();
      return JSON.parse(logSpy.mock.calls.at(-1)?.[0] as string) as Record<string, unknown>;
    };

    // 1. Plain taskId with matching filename and display title -> [[スライドを作る]]
    const r1 = await runJson(slideId, '初稿を作成した');
    expect(r1).toMatchObject({
      success: true,
      action: 'goal-log',
      line: '- 2026-12-12 初稿を作成した（[[スライドを作る]]）',
      task: {
        taskId: slideId,
        path: 'TaskChute/Task/スライドを作る.md',
        title: 'スライドを作る',
        wikilink: '[[スライドを作る]]',
      },
      addedNotesHeading: false,
    });

    // 2. title:<displayName> resolving renamed task -> [[task-file-name|告知文を書く]]
    const r2 = await runJson('title:告知文を書く', 'LP 文言を仕上げた');
    expect(r2).toMatchObject({
      line: '- 2026-12-12 LP 文言を仕上げた（[[task-file-name|告知文を書く]]）',
      task: {
        taskId: renamedId,
        path: 'TaskChute/Task/task-file-name.md',
        title: '告知文を書く',
        wikilink: '[[task-file-name|告知文を書く]]',
      },
    });

    // 3. Duplicate note name in vault -> [[TaskChute/Task/重複タスク|重複タスク]]
    const r3 = await runJson(dupTaskId, '重複確認済み');
    expect(r3).toMatchObject({
      line: '- 2026-12-12 重複確認済み（[[TaskChute/Task/重複タスク|重複タスク]]）',
      task: {
        taskId: dupTaskId,
        path: 'TaskChute/Task/重複タスク.md',
        title: '重複タスク',
        wikilink: '[[TaskChute/Task/重複タスク|重複タスク]]',
      },
    });

    // 4. --task running when one task is running
    await box.start(slideId, fixedNow);
    const r4 = await runJson('running', 'デモを録画した');
    expect(r4).toMatchObject({
      line: '- 2026-12-12 デモを録画した（[[スライドを作る]]）',
      task: { taskId: slideId, wikilink: '[[スライドを作る]]' },
    });
  });

  it('surfaces relevant goal warnings in JSON output', async () => {
    await enableGoals();
    await box.write(`${GOALS}/Goal - Orphan.md`, '---\nparent_goal: "[[Goal - Missing]]"\nstatus: todo\n---\n## メモ\n\n');

    const res = await tco('goal', 'log', 'Orphan', '作業を進めた');
    expect(res.exitCode).toBeUndefined();
    expect(res.body.warnings).toEqual([
      expect.objectContaining({ code: 'parent-not-found', path: `${GOALS}/Goal - Orphan.md` }),
    ]);
  });

  it('refuses concurrent edits with conflict and leaves the other writer\'s changes untouched', async () => {
    await enableGoals();
    const goalPath = `${GOALS}/Goal - Race.md`;
    await box.write(goalPath, '---\nstatus: todo\n---\n## メモ\n\n');

    const realReadSnap = VaultService.prototype.readFileWithSnapshot;
    const spy = jest.spyOn(VaultService.prototype, 'readFileWithSnapshot').mockImplementationOnce(async function (this: VaultService, p: string) {
      const snap = await realReadSnap.call(this, p);
      await box.write(goalPath, `${snap.content}- 2026-12-12 Obsidian edit\n`);
      return snap;
    });

    const failed = await tco('goal', 'log', 'Race', 'tco edit');
    spy.mockRestore();

    expect(failed.exitCode).toBe(1);
    expect(failed.body).toEqual({
      success: false,
      error: `${goalPath} was changed, moved or removed while tco was updating it, so tco did not write it. Look at the note as it is now before you run the command again.`,
      code: 'conflict',
      reason: 'note_changed',
    });
    expect(await box.readText(goalPath)).toContain('- 2026-12-12 Obsidian edit\n');
    expect(await box.readText(goalPath)).not.toContain('tco edit');
  });

  it('refuses all error cases without writing a single byte to vault or HOME', async () => {
    // 1. Goal feature off
    await box.writeJson(SETTINGS, { locationMode: 'vaultRoot', goalFeatureEnabled: false, goalsFolder: GOALS });
    const beforeOff = await box.files();
    const off = await tco('goal', 'log', 'Any', '進めた');
    expect(off.exitCode).toBe(1);
    expect(off.body).toEqual({
      success: false,
      error: 'Goal feature is off (goalFeatureEnabled is not enabled in plugin settings).',
      code: 'goal_feature_off',
    });
    expect(await box.files()).toEqual(beforeOff);

    // 2. goalsFolder unset
    await box.writeJson(SETTINGS, { locationMode: 'vaultRoot', goalFeatureEnabled: true });
    const beforeUnset = await box.files();
    const unset = await tco('goal', 'log', 'Any', '進めた');
    expect(unset.exitCode).toBe(1);
    expect(unset.body).toEqual({
      success: false,
      error: 'Goals folder is not configured (goalsFolder is not set in .obsidian/plugins/taskchute-plus/data.json).',
      code: 'goal_feature_off',
    });
    expect(await box.files()).toEqual(beforeUnset);

    // 3. Enabled goals with ambiguous goals, normal goal, and unlinkable task
    await enableGoals();
    await box.write(`${GOALS}/A/Goal - Twin.md`, '---\nstatus: todo\n---\n');
    await box.write(`${GOALS}/B/Goal - Twin.md`, '---\nstatus: todo\n---\n');
    await box.write(`${GOALS}/Goal - Target.md`, '---\nstatus: todo\n---\n## メモ\n\n');
    await box.write('TaskChute/Task/Bad#Task.md', '---\ntaskId: tc-task-badhash\ntags:\n  - task\n---\n');
    const before = await box.files();

    // Missing goal
    const missing = await tco('goal', 'log', 'NoSuchGoal', '進めた');
    expect(missing.exitCode).toBe(1);
    expect(missing.body.code).toBe('not_found');

    // Ambiguous goal
    const ambig = await tco('goal', 'log', 'Twin', '進めた');
    expect(ambig.exitCode).toBe(1);
    expect(ambig.body.code).toBe('ambiguous');
    expect(ambig.body.candidates).toEqual([
      { path: `${GOALS}/A/Goal - Twin.md`, name: 'Twin' },
      { path: `${GOALS}/B/Goal - Twin.md`, name: 'Twin' },
    ]);

    // Missing taskId
    const missingTask = await tco('goal', 'log', 'Target', '進めた', '--task', 'tc-task-missing');
    expect(missingTask.exitCode).toBe(1);
    expect(missingTask.body.code).toBe('not_found');

    // --task running when nothing is running
    const noRunning = await tco('goal', 'log', 'Target', '進めた', '--task', 'running');
    expect(noRunning.exitCode).toBe(1);
    expect(noRunning.body.code).toBe('not_found');

    // Unlinkable task filename
    const badTaskLink = await tco('goal', 'log', 'Target', '進めた', '--task', 'tc-task-badhash');
    expect(badTaskLink.exitCode).toBe(1);
    expect(badTaskLink.body.code).toBe('conflict');

    // Empty / control-char text & invalid selector
    for (const args of [
      ['goal', 'log', 'Target', '   '],
      ['goal', 'log', 'Target', 'bad\0text'],
      ['goal', 'log', 'Target', 'bad\x07text'],
      ['goal', 'log', 'Target', 'ok', '--task', 'not-a-valid-selector'],
    ]) {
      const bad = await tco(...args);
      expect(bad.exitCode).toBe(1);
      expect(bad.body.code).toBe('invalid_argument');
    }

    // TCO_READONLY=1
    process.env.TCO_READONLY = '1';
    const readonly = await tco('goal', 'log', 'Target', '進めた');
    expect(readonly.exitCode).toBe(1);
    expect(readonly.body).toMatchObject({
      success: false,
      code: 'readonly',
      plannedWrites: [{ op: 'write', path: box.path(`${GOALS}/Goal - Target.md`), bytes: expect.any(Number) }],
    });

    expect(await box.files()).toEqual(before);
  });
});
