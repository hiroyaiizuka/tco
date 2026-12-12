import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import matter from 'gray-matter';
import { runCli } from '../../src/cli';
import { editCommand, type EditOptions } from '../../src/commands/edit';
import { ExecutionSandbox } from './execution-sandbox';
import { extractPromptSection, readAiTaskConfig } from './plugin-ai-task';

const DAY = '2026-02-26';
const NOTE = 'TaskChute/Task/Digest.md';

describe('tco edit, AI-task options, through the command line', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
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

  async function addHuman(): Promise<string> {
    const added = await tco('add', 'Digest', '--date', DAY);
    return added.body.taskId as string;
  }

  it('--ai --host --args --prompt makes a human task an AI task the plugin reads back, and show --json has its ai', async () => {
    const taskId = await addHuman();

    const edited = await tco('edit', taskId, '--ai', '--host', 'codex', '--args', '--model "o 3"', '--prompt', '# Goal\nDo it');

    expect(edited.exitCode).toBeUndefined();
    const ai = { host: 'codex', args: ['--model', 'o 3'], cwd: null, recipe: null, promptLength: 12 };
    expect(edited.body).toMatchObject({ success: true, changed: ['ai_task', 'ai_task_host', 'ai_task_args', 'body'], ai });
    const note = await box.readText(NOTE);
    expect(readAiTaskConfig(matter(note).data)).toEqual({ host: 'codex', args: ['--model', 'o 3'], cwd: undefined });
    expect(extractPromptSection(note)).toBe('# Goal\nDo it');
    expect((await tco('show', taskId, '--date', DAY)).body).toMatchObject({
      isAiTask: true, ai: { host: 'codex', args: ['--model', 'o 3'], cwd: null, recipe: null, prompt: '# Goal\nDo it', promptMarkers: true },
    });

    const toAntigravity = await tco('edit', taskId, '--host', 'antigravity');
    expect(toAntigravity.exitCode).toBeUndefined();
    expect(toAntigravity.body).toMatchObject({
      success: true,
      changed: ['ai_task_host'],
      ai: { host: 'antigravity', args: ['--model', 'o 3'], cwd: null, recipe: null, promptLength: 12 },
    });
    expect(readAiTaskConfig(matter(await box.readText(NOTE)).data)).toEqual({ host: 'antigravity', args: ['--model', 'o 3'], cwd: undefined });
    expect((await tco('show', taskId, '--date', DAY)).body).toMatchObject({
      isAiTask: true, ai: { host: 'antigravity' },
    });
  });

  it('--prompt-file reads the prompt from a file', async () => {
    const taskId = await addHuman();
    await tco('edit', taskId, '--ai');
    const file = join(box.workDir, 'prompt.md');
    await writeFile(file, 'From a file\n');

    const edited = await tco('edit', taskId, '--prompt-file', file);

    expect(edited.body).toMatchObject({ changed: ['body'], before: { promptLength: 0 }, after: { promptLength: 11 } });
    expect(extractPromptSection(await box.readText(NOTE))).toBe('From a file');
  });

  it('--no-ai turns it back: show\'s ai is null and the body keeps its Prompt section', async () => {
    const taskId = await addHuman();
    await tco('edit', taskId, '--ai', '--prompt', 'p', '--cwd', 'work');
    const body = (await box.readText(NOTE)).split('\n---\n')[1];

    const edited = await tco('edit', taskId, '--no-ai');

    expect(edited.body).toMatchObject({ changed: ['ai_task', 'ai_task_host', 'ai_task_cwd'], ai: null });
    expect((await box.readText(NOTE)).split('\n---\n')[1]).toBe(body);
    expect((await tco('show', taskId, '--date', DAY)).body).toMatchObject({ isAiTask: false, ai: null });
    expect((await tco('edit', taskId, '--no-ai')).body).toMatchObject({ success: true, changed: [] });
  });

  it('--dry-run returns before and after as for real and writes nothing', async () => {
    const taskId = await addHuman();
    const before = await box.readText(NOTE);

    const run = await tco('edit', taskId, '--ai', '--prompt', 'p', '--dry-run');

    expect(run.body).toMatchObject({
      success: true, dryRun: true, changed: ['ai_task', 'ai_task_host', 'body'], before: { promptLength: 0 }, after: { promptLength: 1 },
      ai: { host: 'claude', promptLength: 1 },
    });
    expect(await box.readText(NOTE)).toBe(before);
  });

  it('refuses an AI option on a human task, --ai with --no-ai, and --no-ai with an AI option, writing nothing', async () => {
    const taskId = await addHuman();
    const before = await box.readText(NOTE);

    const cases: Array<[string[], string, string]> = [
      [['--host', 'codex'], 'The note is not an AI task (ai_task: true); add --ai to make it one.', 'ai_task'],
      [['--ai', '--no-ai'], '--ai and --no-ai cannot be used together.', 'invalid_argument'],
      [['--no-ai', '--cwd', 'x'], '--no-ai cannot be used with --cwd.', 'invalid_argument'],
    ];
    for (const [args, error, code] of cases) {
      expect(await tco('edit', taskId, ...args)).toEqual({ exitCode: 1, body: { success: false, error, code } });
    }
    expect(await box.readText(NOTE)).toBe(before);
  });

  describe('warning: the plugin\'s automatic run of a task --ai made an AI task', () => {
    const at = (time: string): Date => new Date(`${DAY}T${time}:00`);

    async function toAi(addArgs: string[], now: Date, editOptions: Omit<EditOptions, 'json'> = {}): Promise<Record<string, unknown>> {
      const taskId = (await tco('add', 'Digest', ...addArgs)).body.taskId as string;
      const log = jest.mocked(console.log);
      log.mockClear();
      await editCommand(await box.services(), taskId, { json: true, ai: true, ...editOptions }, async () => '', now);
      return JSON.parse(log.mock.calls.at(-1)?.[0] as string) as Record<string, unknown>;
    }

    it('says the plugin may start it within 60 seconds when its time today has passed', async () => {
      const body = await toAi(['--date', DAY, '--time', '09:00'], at('09:00'));

      expect(body).toMatchObject({ success: true, changed: ['ai_task', 'ai_task_host', 'body'] });
      expect(body.warning).toBe('This task has scheduled_time 09:00 earlier than now; if Obsidian is open and Pro is enabled, ' +
        'the plugin may start the AI run within 60 seconds. Clear the time with --no-time or move it with --time HH:mm now to avoid it.');
    });

    it('says when it will start when its time is later today', async () => {
      const body = await toAi(['--date', DAY, '--time', '18:30'], at('09:00'));

      expect(body.warning).toBe('This task has scheduled_time 18:30 later today; if Obsidian is open and Pro is enabled, ' +
        'the plugin will start the AI run at 18:30. Clear the time with --no-time or move it with --time HH:mm now to avoid it.');
    });

    it('says nothing for a task not on today\'s board, without a time, cleared with --no-time, or already an AI task', async () => {
      expect(await toAi(['--date', '2026-02-27', '--time', '09:00'], at('10:00'))).not.toHaveProperty('warning');
      expect(await toAi(['--date', DAY], at('10:00'))).not.toHaveProperty('warning');
      expect(await toAi(['--date', DAY, '--time', '09:00'], at('10:00'), { time: false })).not.toHaveProperty('warning');
      const finished = (await tco('add', 'Finished', '--date', DAY, '--time', '09:00')).body.taskId as string;
      jest.mocked(console.log).mockClear();
      await box.start(finished, at('09:30'));
      await box.stop(finished, at('09:40'));
      const log = jest.mocked(console.log);
      log.mockClear();
      await editCommand(await box.services(), finished, { json: true, ai: true }, async () => '', at('10:00'));
      const done = JSON.parse(log.mock.calls.at(-1)?.[0] as string) as Record<string, unknown>;
      expect(done).toMatchObject({ success: true, changed: ['ai_task', 'ai_task_host', 'body'] });
      expect(done).not.toHaveProperty('warning');
      const again = await toAi(['--date', DAY, '--time', '09:00', '--ai'], at('10:00'));
      expect(again).toMatchObject({ changed: [] });
      expect(again).not.toHaveProperty('warning');
    });

    it('still reports the written edit when today\'s board cannot be read, with a warning that says so', async () => {
      const taskId = (await tco('add', 'Digest', '--date', DAY, '--time', '9:05')).body.taskId as string;
      const services = await box.services();
      jest.spyOn(services.taskLoaderService, 'loadTasksForDate').mockRejectedValue(new Error('Failed to parse day state file'));
      const log = jest.mocked(console.log);
      log.mockClear();

      await editCommand(services, taskId, { json: true, ai: true }, async () => '', at('10:00'));

      const body = JSON.parse(log.mock.calls.at(-1)?.[0] as string) as Record<string, unknown>;
      expect(body).toMatchObject({ success: true, changed: ['ai_task', 'ai_task_host', 'body'] });
      expect(body.warning).toMatch(/^tco could not read today's board; if this task is on today and its scheduled_time 09:05 has passed/);
    });

    it('prints the same line after Warning: in human output', async () => {
      const taskId = (await tco('add', 'Digest', '--date', DAY, '--time', '09:00')).body.taskId as string;
      const log = jest.mocked(console.log);
      log.mockClear();

      await editCommand(await box.services(), taskId, { json: false, ai: true }, async () => '', at('09:30'));

      expect(log.mock.calls[0][0]).toMatch(/\nWarning: This task has scheduled_time 09:00 earlier than now; .* within 60 seconds\. Clear the time/);
    });
  });

  it('leaves the AI part alone when no AI option is given', async () => {
    const taskId = await addHuman();

    const edited = await tco('edit', taskId, '--title', 'Shown');

    expect(edited.body).toMatchObject({ success: true, changed: ['title'], ai: null });
  });
});
