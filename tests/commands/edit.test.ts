import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { editCommand, type EditOptions } from '../../src/commands/edit';
import type { ServiceContainer } from '../../src/cli';
import type { GoalNote, GoalNotesResult } from '../../src/services/GoalService';
import type { EditResult, NoteFields } from '../../src/services/TaskEditService';

const TASK_ID = 'tc-task-edit-001';
const NOTE_TEXT = `---\ntaskId: ${TASK_ID}\ntags: [task]\n---\n`;
/** The task as the command finds it, which edit writes over. */
const FOUND = {
  taskId: TASK_ID, filePath: 'TaskChute/Task/old.md', frontmatter: { taskId: TASK_ID }, read: { content: NOTE_TEXT, mtimeMs: 1, sha256: 'read' },
};
const FIELDS: NoteFields = {
  title: null, scheduledTime: '09:00', estimatedMinutes: null, project: null, goal: null, parentTask: null, actions: [], bodyLength: 14, bodyHead: ['# Old'], promptLength: 0,
};

const BETA: GoalNote = { path: 'Goals/Goal - Beta.md', name: 'Beta', parent: null, status: 'todo', due: null, order: null };
const TWIN = (folder: string): GoalNote => ({ ...BETA, path: `Goals/${folder}/Goal - T.md`, name: 'T' });
const GOALS: GoalNotesResult = {
  goalFeature: 'on', goalsFolder: 'Goals', goals: [BETA, TWIN('A'), TWIN('B')], warnings: [], vaultFiles: [], linkedParents: new Map(),
};

function services(result?: Partial<EditResult>, goalsOn = true) {
  const edit = jest.fn().mockResolvedValue({
    taskId: TASK_ID, filePath: 'TaskChute/Task/old.md', changed: [], before: FIELDS, after: FIELDS, ai: null, ...result,
  });
  const loadDay = jest.fn().mockResolvedValue({ instances: [], othersRanAt: new Set() });
  const goalService = { isEnabled: () => goalsOn, loadGoalNotes: async () => GOALS };
  const taskMutationService = {
    findTaskByTaskId: jest.fn(async (id: string) => (id === TASK_ID ? FOUND : null)),
  };
  const vault = {
    readFile: jest.fn(async () => NOTE_TEXT),
    assertUnchanged: jest.fn(async () => undefined),
  };
  return {
    container: {
      taskEditService: { edit },
      taskLoaderService: { loadDay },
      goalService,
      taskMutationService,
      vault,
    } as unknown as ServiceContainer,
    edit,
  };
}

describe('editCommand', () => {
  let exit: jest.SpyInstance;
  let log: jest.SpyInstance;
  let error: jest.SpyInstance;
  let dir: string;

  beforeEach(() => {
    exit = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    log = jest.spyOn(console, 'log').mockImplementation(() => {});
    error = jest.spyOn(console, 'error').mockImplementation(() => {});
    dir = mkdtempSync(join(tmpdir(), 'tco-edit-'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  async function run(options: Omit<EditOptions, 'json'>, json = true, stdin = '') {
    const { container, edit } = services();
    await editCommand(container, TASK_ID, { json, ...options }, async () => stdin);
    return edit;
  }

  function jsonError(): string {
    expect(exit).toHaveBeenCalledWith(1);
    const out = JSON.parse(log.mock.calls[0][0] as string) as { success: boolean; error: string };
    expect(out.success).toBe(false);
    return out.error;
  }

  it.each([
    ['time', { time: false as const, given: new Set(['time', 'no-time']) }],
    ['estimate', { estimate: false as const, given: new Set(['estimate', 'no-estimate']) }],
    ['project', { project: false as const, given: new Set(['project', 'no-project']) }],
    ['goal', { goal: false as const, given: new Set(['goal', 'no-goal']) }],
    ['parent', { parent: 'tc-task-p1', noParent: true, given: new Set(['parent', 'no-parent']) }],
  ])('refuses --%s with its --no- form and reads nothing', async (name, options) => {
    const edit = await run(options);

    expect(jsonError()).toBe(`--${name} and --no-${name} cannot be used together.`);
    expect(edit).not.toHaveBeenCalled();
  });

  it('refuses no field at all, and shows the help in human output', async () => {
    const edit = await run({ help: 'Usage: tco edit [options] <taskId>' }, false);

    expect(exit).toHaveBeenCalledWith(1);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('Nothing to edit'));
    expect(error).toHaveBeenCalledWith('\nUsage: tco edit [options] <taskId>');
    expect(edit).not.toHaveBeenCalled();
  });

  it.each([
    [{ title: '  ' }, '--title must not be empty.'],
    [{ title: 'a\u0007b' }, '--title must not contain control characters.'],
    [{ project: '' }, '--project must not be empty.'],
    [{ time: '24:00' }, 'Invalid time format: "24:00"'],
    [{ estimate: '0' }, 'Invalid estimate value: "0"'],
    [{ estimate: '30m' }, 'Invalid estimate value: "30m"'],
    [{ estimate: '1441' }, 'Invalid estimate value: "1441"'],
    [{ body: 'a', bodyFile: '-' }, '--body and --body-file cannot be used together.'],
    [{ body: 'a\0b' }, 'The body must not contain null bytes.'],
    [{ bodyFile: '-' }, '--body-file got nothing on stdin; use --body \'\' to clear the body.'],
  ])('refuses %j and reads nothing', async (options, message) => {
    const edit = await run(options);

    expect(jsonError()).toContain(message);
    expect(edit).not.toHaveBeenCalled();
  });

  it.each([
    [{ ai: true, given: new Set(['ai', 'no-ai']) }, '--ai and --no-ai cannot be used together.'],
    [{ ai: false, host: 'codex', prompt: 'p' }, '--no-ai cannot be used with --host, --prompt.'],
    [{ ai: false, args: '', cwd: '', promptFile: '-' }, '--no-ai cannot be used with --args, --cwd, --prompt-file.'],
    [{ prompt: 'a', promptFile: '-' }, '--prompt and --prompt-file cannot be used together.'],
    [{ bodyFile: '-', promptFile: '-' }, '--body-file - and --prompt-file - cannot both read stdin.'],
    [{ host: 'gpt' }, 'Invalid --host "gpt". Use one of: claude, codex, cursor, antigravity.'],
    [{ cwd: 'a\u0007b' }, '--cwd must not contain control characters.'],
    [{ cwd: '  ' }, '--cwd is blank; use --cwd \'\' to remove the folder.'],
    [{ args: ' \t' }, '--args is blank; use --args \'\' to remove the arguments.'],
    [{ args: '--model\0x' }, '--args must not contain null bytes.'],
    [{ prompt: 'a\0b' }, 'The prompt must not contain null bytes.'],
    [{ promptFile: '-' }, '--prompt-file got no text on stdin; use --prompt \'\' to clear the prompt.'],
  ])('refuses the AI options %j and reads nothing', async (options, message) => {
    const edit = await run(options);

    expect(jsonError()).toBe(message);
    expect(edit).not.toHaveBeenCalled();
  });

  it('refuses a wrong AI option before --body-file - reads stdin', async () => {
    const readStdin = jest.fn(async () => 'body\n');
    const { container, edit } = services();
    await editCommand(container, TASK_ID, { json: true, bodyFile: '-', ai: false, cwd: 'x' }, readStdin);

    expect(jsonError()).toBe('--no-ai cannot be used with --cwd.');
    expect(readStdin).not.toHaveBeenCalled();
    expect(edit).not.toHaveBeenCalled();
  });

  it('passes the AI options: --args as argv tokens, a trimmed --cwd, \'\' as a removal, --ai and --no-ai', async () => {
    expect(await run({ ai: true, host: 'codex', args: '--model "o 3" \'\'', cwd: ' ./sub ', prompt: '# P' })).toHaveBeenCalledWith(FOUND, {
      ai: { kind: 'set', toAi: true, host: 'codex', args: ['--model', 'o 3', ''], cwd: './sub', prompt: '# P' },
    });
    expect(await run({ host: 'antigravity' })).toHaveBeenCalledWith(FOUND, {
      ai: { kind: 'set', toAi: false, host: 'antigravity' },
    });
    expect(await run({ args: '', cwd: '', prompt: '' })).toHaveBeenCalledWith(FOUND, {
      ai: { kind: 'set', toAi: false, args: null, cwd: null, prompt: '' },
    });
    expect(await run({ ai: false, title: 'T' })).toHaveBeenCalledWith(FOUND, { title: 'T', ai: { kind: 'to-human' } });
    expect(await run({ ai: true })).toHaveBeenCalledWith(FOUND, { ai: { kind: 'set', toAi: true } });
  });

  it('refuses a --prompt-file holding only a line break or spaces, which would clear the prompt', async () => {
    const file = join(dir, 'blank.md');
    writeFileSync(file, ' \n');

    expect(await run({ promptFile: '-' }, true, '\n')).not.toHaveBeenCalled();
    expect(jsonError()).toBe('--prompt-file got no text on stdin; use --prompt \'\' to clear the prompt.');
    log.mockClear();
    expect(await run({ promptFile: file })).not.toHaveBeenCalled();
    expect(jsonError()).toBe(`--prompt-file "${file}" has no text; use --prompt '' to clear the prompt.`);
  });

  it('reads --prompt-file from a file and from stdin, without the line break that ends it', async () => {
    const file = join(dir, 'prompt.md');
    writeFileSync(file, '\uFEFF# Goal\r\nstep\r\n');

    expect(await run({ promptFile: file })).toHaveBeenCalledWith(FOUND, { ai: { kind: 'set', toAi: false, prompt: '# Goal\r\nstep' } });
    expect(await run({ promptFile: '-' }, true, 'piped\n\n')).toHaveBeenCalledWith(FOUND, { ai: { kind: 'set', toAi: false, prompt: 'piped\n' } });
  });

  it('refuses a malformed taskId', async () => {
    const { container, edit } = services();
    await editCommand(container, 'bad-id', { json: true, title: 'x' });

    expect(jsonError()).toContain('Invalid taskId format');
    expect(edit).not.toHaveBeenCalled();
  });

  it('passes each field: a padded time, a clear as null, a body ending in a newline', async () => {
    const edit = await run({ title: '表示名', time: '9:05', estimate: false, project: 'P', body: 'one line' });

    expect(edit).toHaveBeenCalledWith(FOUND, { title: '表示名', scheduledTime: '09:05', estimatedMinutes: null, project: 'P', body: 'one line\n' });
  });

  it('reads --body-file from a file, and from stdin with "-"', async () => {
    const file = join(dir, 'body.md');
    writeFileSync(file, '\uFEFF# From file\n\ntext\n');

    expect(await run({ bodyFile: file })).toHaveBeenCalledWith(FOUND, { body: '# From file\n\ntext\n' });
    expect(await run({ bodyFile: '-' }, true, 'piped\n')).toHaveBeenCalledWith(FOUND, { body: 'piped\n' });
    expect(await run({ body: '' })).toHaveBeenCalledWith(FOUND, { body: '' });
  });

  it.each([
    ['a missing file', (d: string) => join(d, 'missing.md'), 'Cannot read --body-file'],
    ['a folder', (d: string) => d, 'not a regular file'],
    ['a file over 1 MiB', (d: string) => {
      writeFileSync(join(d, 'big.md'), 'x'.repeat(1024 * 1024 + 1));
      return join(d, 'big.md');
    }, 'larger than'],
    ['not UTF-8', (d: string) => {
      writeFileSync(join(d, 'sjis.md'), Buffer.from([0x82, 0xa0, 0x0a]));
      return join(d, 'sjis.md');
    }, 'is not UTF-8 text.'],
  ])('refuses a --body-file that is %s', async (_, path, message) => {
    const edit = await run({ bodyFile: path(dir) });

    expect(jsonError()).toContain(message);
    expect(edit).not.toHaveBeenCalled();
  });

  it('prints the result with action "edit" after success', async () => {
    const after = { ...FIELDS, title: 'New' };
    const { container } = services({ changed: ['title'], after });
    await editCommand(container, TASK_ID, { json: true, title: 'New' });

    const out = JSON.parse(log.mock.calls[0][0] as string) as Record<string, unknown>;
    expect(Object.keys(out)).toEqual(['success', 'action', 'taskId', 'filePath', 'changed', 'before', 'after', 'ai']);
    expect(out).toMatchObject({ success: true, action: 'edit', changed: ['title'], before: FIELDS, after });
    expect(exit).not.toHaveBeenCalled();
  });

  it('passes the goal --goal names, and no goal for --no-goal', async () => {
    expect(await run({ goal: 'Beta' })).toHaveBeenCalledWith(FOUND, { goal: { goal: BETA, goalsFolder: 'Goals', loaded: GOALS } });
    expect(await run({ goal: false })).toHaveBeenCalledWith(FOUND, { goal: { goal: null } });
  });

  it('refuses a taskId no note has before reading the body from stdin', async () => {
    const { container, edit } = services();
    const readStdin = jest.fn(async () => 'new body\n');
    await editCommand(container, 'tc-task-missing', { json: true, bodyFile: '-' }, readStdin);

    expect(jsonError()).toBe('Task not found: tc-task-missing');
    expect([readStdin, edit].map(mock => mock.mock.calls.length)).toEqual([0, 0]);
  });

  it('refuses --goal while goals are off before reading the body from stdin', async () => {
    const { container, edit } = services(undefined, false);
    const readStdin = jest.fn(async () => 'new body\n');
    await editCommand(container, TASK_ID, { json: true, goal: 'Beta', bodyFile: '-' }, readStdin);

    expect(jsonError()).toBe('Goal feature is off (goalFeatureEnabled is not enabled in plugin settings).');
    expect(readStdin).not.toHaveBeenCalled();
    expect(edit).not.toHaveBeenCalled();
  });

  it('refuses a blank --goal and reads nothing', async () => {
    const blank = await run({ goal: ' ' });
    expect(jsonError()).toBe('--goal must not be empty.');
    expect(blank).not.toHaveBeenCalled();
  });

  it('prints the goal line old → new and each goal warning in human output', async () => {
    const warning = { code: 'project-goal-not-inherited' as const, path: 'P.md', message: 'Not inherited any more.' };
    const { container } = services({
      changed: ['goal'],
      before: { ...FIELDS, goal: '[[Goal - A]]' },
      after: { ...FIELDS, goal: '[[Goal - B]]' },
      goal: { path: 'Goals/Goal - B.md', name: 'B' },
      warnings: [warning],
    });
    await editCommand(container, TASK_ID, { json: false, goal: 'Beta' });

    expect(log).toHaveBeenCalledWith([
      `Edited ${TASK_ID} (TaskChute/Task/old.md)`,
      '  goal: [[Goal - A]] → [[Goal - B]]',
      'Warning: Not inherited any more.',
    ].join('\n'));
  });

  it('prints the candidates of a goal named twice with the error', async () => {
    const { container, edit } = services();
    await editCommand(container, TASK_ID, { json: true, goal: 'T' });

    expect(exit).toHaveBeenCalledWith(1);
    expect(JSON.parse(log.mock.calls[0][0] as string)).toEqual({
      success: false,
      error: '"T" matches 2 goals; pass one of their paths: Goals/A/Goal - T.md, Goals/B/Goal - T.md',
      code: 'ambiguous',
      candidates: [{ path: 'Goals/A/Goal - T.md', name: 'T' }, { path: 'Goals/B/Goal - T.md', name: 'T' }],
    });
    expect(edit).not.toHaveBeenCalled();
  });

  it('prints old → new per field in human output, lengths for the body', async () => {
    const after = { ...FIELDS, scheduledTime: null, bodyLength: 340, bodyHead: ['new'] };
    const { container } = services({ changed: ['scheduled_time', '開始時刻', 'body'], after });
    await editCommand(container, TASK_ID, { json: false, time: false, body: 'new' });

    expect(log).toHaveBeenCalledWith([
      `Edited ${TASK_ID} (TaskChute/Task/old.md)`,
      '  scheduled_time: 09:00 → (none)',
      '  開始時刻: removed',
      '  body: 14 chars → 340 chars',
    ].join('\n'));
  });

  it('prints the AI keys\' values after the edit, the prompt\'s lengths, and the switch of type', async () => {
    const ai = { host: 'codex' as const, args: ['-v'], cwd: null, recipe: null, promptLength: 12 };
    const toAi = services({ changed: ['ai_task', 'ai_task_host', 'ai_task_args', 'body'], after: { ...FIELDS, promptLength: 12 }, ai });
    await editCommand(toAi.container, TASK_ID, { json: false, ai: true });
    const toHuman = services({ changed: ['ai_task', 'ai_task_host'] });
    await editCommand(toHuman.container, TASK_ID, { json: false, ai: false });

    expect(log.mock.calls.map(call => call[0] as string)).toEqual([
      [
        `Edited ${TASK_ID} (TaskChute/Task/old.md)`,
        '  ai_task: true',
        '  ai_task_host: codex',
        '  ai_task_args: ["-v"]',
        '  body: 14 chars → 14 chars',
        '  prompt: 0 chars → 12 chars',
        '  AI task (codex): tco does not start it. Run it with ▶ in TaskChute in Obsidian (turn on AI tasks in the Pro settings), ' +
        'or the plugin runs it at 09:00 while Obsidian is open.',
      ].join('\n'),
      [
        `Edited ${TASK_ID} (TaskChute/Task/old.md)`,
        '  ai_task: removed',
        '  ai_task_host: removed',
        '  Now a human task; the body, its Prompt section included, stays.',
      ].join('\n'),
    ]);
  });

  it('refuses --no-action with --action-url, --open-in, or --action-ai and reads nothing', async () => {
    const cases: Array<Omit<EditOptions, 'json'>> = [
      { noAction: true, actionUrl: ['https://example.com'] },
      { noAction: true, openIn: ['browser'] },
      { noAction: true, actionAi: ['tc-task-ai-1'] },
    ];
    for (const options of cases) {
      log.mockClear();
      exit.mockClear();
      const edit = await run(options);
      expect(jsonError()).toBe('--no-action cannot be used with --action-url, --open-in, or --action-ai.');
      expect(edit).not.toHaveBeenCalled();
    }
  });

  it('passes parsed URL actions and --no-action to TaskEditService', async () => {
    expect(await run({
      actionTokens: [
        { kind: 'url', value: 'https://zoom.us/j/1' },
        { kind: 'open-in', value: 'browser' },
        { kind: 'url', value: 'https://example.com/doc' },
      ],
    })).toHaveBeenCalledWith(FOUND, {
      actions: [
        { type: 'open_url', url: 'https://zoom.us/j/1', openIn: 'browser' },
        { type: 'open_url', url: 'https://example.com/doc', openIn: 'obsidian' },
      ],
    });
    expect(await run({ noAction: true })).toHaveBeenCalledWith(FOUND, { actions: [] });
  });

  it('prints task_actions changes and removals in human output', async () => {
    const urlAction = { type: 'open_url' as const, url: 'https://zoom.us/j/1', openIn: 'browser' as const };
    const added = services({ changed: ['task_actions'], after: { ...FIELDS, actions: [urlAction] }, actions: [urlAction] });
    await editCommand(added.container, TASK_ID, { json: false, actionUrl: ['https://zoom.us/j/1'], openIn: ['browser'] });
    const cleared = services({ changed: ['task_actions'], before: { ...FIELDS, actions: [urlAction] }, after: FIELDS, actions: [] });
    await editCommand(cleared.container, TASK_ID, { json: false, noAction: true });

    expect(log.mock.calls.map(call => call[0] as string)).toEqual([
      [
        `Edited ${TASK_ID} (TaskChute/Task/old.md)`,
        '  task_actions: (none) → open_url https://zoom.us/j/1 (browser)',
      ].join('\n'),
      [
        `Edited ${TASK_ID} (TaskChute/Task/old.md)`,
        '  task_actions: open_url https://zoom.us/j/1 (browser) → (none)',
      ].join('\n'),
    ]);
  });

  it('refuses --parent with --no-parent and malformed --parent without reading stdin', async () => {
    const readStdin = jest.fn(async () => 'body\n');
    const { container, edit } = services();

    await editCommand(container, TASK_ID, { json: true, parent: 'tc-task-p1', noParent: true, bodyFile: '-' }, readStdin);
    expect(jsonError()).toBe('--parent and --no-parent cannot be used together.');
    expect(readStdin).not.toHaveBeenCalled();
    expect(edit).not.toHaveBeenCalled();

    log.mockClear();
    exit.mockClear();
    await editCommand(container, TASK_ID, { json: true, parent: 'bad-selector', bodyFile: '-' }, readStdin);
    expect(jsonError()).toContain('Invalid taskId format');
    expect(readStdin).not.toHaveBeenCalled();
    expect(edit).not.toHaveBeenCalled();
  });

  it('passes --no-parent and formats parent_task changes in human output', async () => {
    expect(await run({ noParent: true })).toHaveBeenCalledWith(FOUND, { parent: { parent: null } });

    log.mockClear();
    const linked = services({
      changed: ['parent_task'],
      after: { ...FIELDS, parentTask: '[[Parent]]' },
      parent: { taskId: 'tc-task-p1', title: 'Parent', filePath: 'TaskChute/Task/Parent.md' },
    });
    await editCommand(linked.container, TASK_ID, { json: false, noParent: true });

    const removedMalformed = services({
      changed: ['parent_task'],
      before: { ...FIELDS, parentTask: null },
      after: { ...FIELDS, parentTask: null },
      parent: null,
    });
    await editCommand(removedMalformed.container, TASK_ID, { json: false, noParent: true });

    expect(log.mock.calls.map(call => call[0] as string)).toEqual([
      [
        `Edited ${TASK_ID} (TaskChute/Task/old.md)`,
        '  parent_task: (none) → [[Parent]]',
      ].join('\n'),
      [
        `Edited ${TASK_ID} (TaskChute/Task/old.md)`,
        '  parent_task: removed',
      ].join('\n'),
    ]);
  });
});
