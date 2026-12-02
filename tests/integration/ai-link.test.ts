import { runCli } from '../../src/cli';
import { aiUnlinkCommand } from '../../src/commands/aiUnlink';
import { ExecutionSandbox, at } from './execution-sandbox';

const DAY = '2026-02-26';
const NOW = at(DAY, '10:00:00');
const AI = 'tc-task-ai-link';
const AI_PATH = 'TaskChute/Task/ai-review.md';

/** An AI routine note as the plugin writes one, with `extra` frontmatter lines after its own. */
function aiNote(extra: string[] = [], eol = '\n'): string {
  return ['---', `target_date: "${DAY}"`, `taskId: "${AI}"`, 'isRoutine: true', 'routine_type: "daily"', 'ai_task: true',
    'ai_task_host: claude', ...extra, '---', '', '# ai-review', '', '## Prompt', '', 'Review', ''].join(eol);
}

const LINK_LINES = (title: string, matchType = 'exact'): string[] =>
  ['obsidian_sync:', '  enabled: true', `  taskTitle: ${title}`, `  matchType: ${matchType}`];

interface Run {
  exitCode: number | undefined;
  body: Record<string, unknown>;
}

describe('tco ai link / ai unlink', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
    await box.write(AI_PATH, aiNote());
  });
  afterEach(() => box.tearDown());

  async function tco(...args: string[]): Promise<Run> {
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);
    log.mockClear();
    exit.mockClear();
    await runCli(['node', 'tco', ...args, '--vault', box.vault, '--json']);
    const printed = log.mock.calls.at(-1)?.[0] as string | undefined;
    return { exitCode: (exit.mock.calls[0] as [number] | undefined)?.[0], body: printed ? JSON.parse(printed) as Record<string, unknown> : {} };
  }

  async function linkedInShow(): Promise<unknown> {
    return ((await box.show(AI, NOW, DAY)).body.ai as { linked: unknown }).linked;
  }

  describe('link', () => {
    it('writes obsidian_sync as a nested block after the other lines, which show reads back as linked', async () => {
      const run = await tco('ai', 'link', AI, '--to', '  Daily Task  ');

      const linked = { enabled: true, taskTitle: 'Daily Task', matchType: 'exact' };
      expect(run).toEqual({ exitCode: undefined, body: {
        success: true, action: 'ai-link', taskId: AI, linked, matchedHumanTasks: [], changed: true,
        warning: 'No human task matches "Daily Task" (exact): no task in the task folder is named it yet. ' +
          'The plugin starts this task when such a task starts.',
      } });
      expect(await box.readText(AI_PATH)).toBe(aiNote(LINK_LINES('Daily Task')));
      expect(await linkedInShow()).toEqual(linked);
    });

    it('replaces an existing obsidian_sync in place, line by line, and keeps every other line as written (CRLF too)', async () => {
      const before = aiNote([
        'obsidian_sync: {enabled: false, taskTitle: old, matchType: contains, extra: 1}',
        '# a comment of the user',
        'custom:  "kept as written"',
      ], '\r\n');
      await box.write(AI_PATH, before);

      const run = await tco('ai', 'link', AI, '--to', 'routine-task', '--match', 'contains');

      expect(run.body).toMatchObject({
        success: true, changed: true, linked: { enabled: true, taskTitle: 'routine-task', matchType: 'contains' },
        warning: 'Replaced the earlier link to "old" (contains, disabled).',
      });
      expect(await box.readText(AI_PATH)).toBe(before.replace(
        'obsidian_sync: {enabled: false, taskTitle: old, matchType: contains, extra: 1}',
        LINK_LINES('routine-task', 'contains').join('\r\n'),
      ));
    });

    it('writes nothing when the note already holds the link (changed: false)', async () => {
      await tco('ai', 'link', AI, '--to', 'daily-task');
      const written = await box.readText(AI_PATH);

      const again = await tco('ai', 'link', AI, '--to', 'daily-task');

      expect(again.body).toMatchObject({ success: true, changed: false });
      expect(await box.readText(AI_PATH)).toBe(written);
    });

    it('lists the human tasks whose display name matches, as the plugin matches them, and warns when more than one does', async () => {
      await box.write('TaskChute/Task/titled.md', '---\ntaskId: "tc-task-titled"\ntitle: "  Daily review  "\ntags:\n  - task\n---\n');
      await box.write('TaskChute/Task/other-ai.md', '---\ntaskId: "tc-task-other-ai"\nai_task: true\ntitle: "Daily AI"\n---\n');

      const exact = await tco('ai', 'link', AI, '--to', 'Daily review');
      expect(exact.body).toMatchObject({ matchedHumanTasks: [{ taskId: 'tc-task-titled', title: 'Daily review' }] });
      expect(exact.body).not.toHaveProperty('warning');

      // exact is case-sensitive; a file name counts only when the note has no title.
      expect((await tco('ai', 'link', AI, '--to', 'daily review')).body.matchedHumanTasks).toEqual([]);
      expect((await tco('ai', 'link', AI, '--to', 'titled')).body.matchedHumanTasks).toEqual([]);

      // contains is one way (the task's name holds the text); AI notes are never the human side.
      const contains = await tco('ai', 'link', AI, '--to', 'Daily', '--match', 'contains');
      expect(contains.body).toMatchObject({
        matchedHumanTasks: [{ taskId: 'tc-task-titled', title: 'Daily review' }],
      });
      // A note the plugin does not take as a task (no #task, `task` tag or estimate) is never the human side.
      await box.write('TaskChute/Task/Daily memo.md', '---\ntaskId: "tc-task-memo"\n---\nnotes\n');
      expect((await tco('ai', 'link', AI, '--to', 'Daily memo')).body.matchedHumanTasks).toEqual([]);
      // An unquoted date title is the title as written, as Obsidian reads it.
      await box.write('TaskChute/Task/dated.md', '---\ntaskId: "tc-task-dated"\ntitle: 2026-03-01\nestimatedMinutes: 5\n---\n');
      expect((await tco('ai', 'link', AI, '--to', '2026-03-01')).body.matchedHumanTasks).toEqual([{ taskId: 'tc-task-dated', title: '2026-03-01' }]);

      const many = await tco('ai', 'link', AI, '--to', 'task', '--match', 'contains');
      expect((many.body.matchedHumanTasks as unknown[]).length).toBe(5);
      expect(many.body.warning).toBe('Replaced the earlier link to "2026-03-01" (exact). 5 human tasks match "task" (contains). ' +
        'Starting any of them starts this task; the plugin keeps it in step with the first of them in the day\'s list.');
    });

    it('warns that the plugin starts only an enabled AI routine from a link, and still writes it', async () => {
      await box.write(AI_PATH, aiNote(['routine_enabled: false']));
      const disabled = await tco('ai', 'link', AI, '--to', 'daily-task');
      expect(disabled.body).toMatchObject({ success: true, changed: true,
        warning: 'ai-review is a disabled routine. The plugin starts only an enabled AI routine from a linked human task.' });

      await box.write(AI_PATH, aiNote(['scheduled_time: "07:00"']));
      const timed = await tco('ai', 'link', AI, '--to', 'daily-task');
      expect(timed.body.warning).toBe('ai-review has scheduled_time 07:00. The plugin leaves linked notes out of its automatic run, ' +
        'so it no longer starts at that time, only when the human task starts.');

      await box.write(AI_PATH, aiNote().replace('isRoutine: true\n', ''));
      const once = await tco('ai', 'link', AI, '--to', 'daily-task');
      expect(once.body.warning).toBe('ai-review is not a routine. The plugin starts only an AI routine from a linked human task, ' +
        'and leaves linked notes out of its automatic run, so this task now runs only with ▶ in Obsidian.');
      expect(await linkedInShow()).toEqual({ enabled: true, taskTitle: 'daily-task', matchType: 'exact' });
    });

    it('warns when another enabled AI routine is already linked to a matching human task', async () => {
      await box.write('TaskChute/Task/other-ai.md', ['---', 'taskId: "tc-task-other-ai"', 'isRoutine: true', 'ai_task: true',
        ...LINK_LINES('daily', 'contains'), '---', ''].join('\n'));
      await box.write('TaskChute/Task/off-ai.md', ['---', 'taskId: "tc-task-off-ai"', 'isRoutine: true', 'routine_enabled: false',
        'ai_task: true', ...LINK_LINES('daily-task'), '---', ''].join('\n'));

      const run = await tco('ai', 'link', AI, '--to', 'daily-task');

      expect(run.body.warning).toBe('other-ai is also linked to a matching human task. ' +
        'The plugin starts only the first matching AI routine in the day\'s list.');
    });

    it.each([
      [['tc-task-daily-001', '--to', 'x'], 'daily-task is not an AI task.'],
      [[AI, '--to', '   '], '--to must name the human task (its display name); it must not be empty.'],
      [[AI, '--to', 'a\tb'], '--to must not contain control characters.'],
      [[AI, '--to', 'x', '--match', 'Exact'], 'Invalid --match: "Exact". Use exact or contains.'],
      [['tc-task-missing', '--to', 'x'], 'Task not found: tc-task-missing'],
      [['nope', '--to', 'x'], 'Invalid taskId format: "nope". Expected "tc-task-<id>".'],
    ])('refuses %j with exit 1 and writes nothing', async (args, error) => {
      const before = await box.files();

      expect(await tco('ai', 'link', ...args)).toEqual({ exitCode: 1, body: { success: false, error } });
      expect(await box.files()).toEqual(before);
    });

    it('--dry-run reports the link and the planned write, and leaves the note as it was', async () => {
      const before = await box.files();

      const run = await tco('ai', 'link', AI, '--to', 'daily-task', '--dry-run');

      expect(run.body).toMatchObject({
        success: true, action: 'ai-link', changed: true, dryRun: true,
        linked: { enabled: true, taskTitle: 'daily-task', matchType: 'exact' },
        matchedHumanTasks: [{ taskId: 'tc-task-daily-001', title: 'daily-task' }],
        plannedWrites: [{ op: 'write', path: box.path(AI_PATH) }],
      });
      expect(await box.files()).toEqual(before);
    });
  });

  describe('unlink', () => {
    it('removes the whole obsidian_sync block, keeps every other line, and a second run changes nothing', async () => {
      const linked = aiNote([...LINK_LINES('Daily Task'), '  # under the block', 'custom: 1']);
      await box.write(AI_PATH, linked);

      const run = await tco('ai', 'unlink', AI);

      expect(run).toEqual({ exitCode: undefined, body: {
        success: true, action: 'ai-unlink', taskId: AI, linked: null, matchedHumanTasks: [], changed: true,
      } });
      expect(await box.readText(AI_PATH)).toBe(aiNote(['custom: 1']));
      expect(await linkedInShow()).toBeNull();

      const before = await box.files();
      expect((await tco('ai', 'unlink', AI)).body).toMatchObject({ success: true, changed: false, linked: null });
      expect(await box.files()).toEqual(before);
    });

    it('says in its human output which link it removed, read as the plugin reads it', async () => {
      await box.write(AI_PATH, aiNote(LINK_LINES('2026-03-01')));

      const { stdout } = await box.text(async services => aiUnlinkCommand(services, AI, { json: false }));

      expect(stdout).toBe('Unlinked ai-review from the human task "2026-03-01".');
    });

    it('removes an obsidian_sync the plugin cannot read as a link', async () => {
      await box.write(AI_PATH, aiNote(['obsidian_sync: true']));

      expect((await tco('ai', 'unlink', AI)).body).toMatchObject({ success: true, changed: true, linked: null });
      expect(await box.readText(AI_PATH)).toBe(aiNote());
    });

    it('refuses a human task with exit 1', async () => {
      expect(await tco('ai', 'unlink', 'tc-task-daily-001')).toEqual({
        exitCode: 1, body: { success: false, error: 'daily-task is not an AI task.' },
      });
    });
  });

  it('tco ai --json without a subcommand names the ones there are', async () => {
    expect(await tco('ai')).toEqual({
      exitCode: 1, body: { success: false, error: 'Missing subcommand for "tco ai". Use one of: schedule, link, unlink.' },
    });
  });
});
