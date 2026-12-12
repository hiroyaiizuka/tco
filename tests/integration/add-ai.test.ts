import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import matter from 'gray-matter';
import { runCli } from '../../src/cli';
import { addCommand, type AddOptions } from '../../src/commands/add';
import { ExecutionSandbox } from './execution-sandbox';
import { extractPromptSection, pluginTaskFile, readAiTaskConfig, type PluginAiTaskOptions } from './plugin-ai-task';

const DAY = '2026-02-26';
const RECIPE = 'TaskChute/Recipes/Weekly review.md';
const NEL = String.fromCharCode(0x85);
const DEL = String.fromCharCode(0x7f);

interface Added {
  exitCode: number | undefined;
  body: Record<string, unknown>;
  stdout: string;
  stderr: string;
  /** The note tco wrote, '' when it wrote none. */
  note: string;
}

describe('tco add --ai', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
    await box.write(RECIPE, '# Weekly review\n');
  });
  afterEach(async () => {
    await box.tearDown();
  });

  async function add(name: string, options: Omit<AddOptions, 'json'>, json = true, stdin = ''): Promise<Added> {
    const log = jest.mocked(console.log);
    const error = jest.mocked(console.error);
    const exit = jest.mocked(process.exit);
    log.mockClear();
    error.mockClear();
    exit.mockClear();
    await addCommand(await box.services(), name, { json, date: DAY, ...options }, async () => stdin);
    const stdout = log.mock.calls.map(call => String(call[0])).join('\n');
    const body = json && stdout ? JSON.parse(stdout) as Record<string, unknown> : {};
    const filePath = json ? body.filePath : stdout.match(/^ {2}File: (.+)$/m)?.[1];
    return {
      exitCode: (exit.mock.calls[0] as [number] | undefined)?.[0],
      body,
      stdout,
      stderr: error.mock.calls.map(call => String(call[0])).join('\n'),
      note: typeof filePath === 'string' ? await box.readText(filePath) : '',
    };
  }

  /** Through commander, as `tco add … --json` parses its arguments. */
  async function tco(...args: string[]): Promise<{ exitCode: number | undefined; body: Record<string, unknown> }> {
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);
    log.mockClear();
    exit.mockClear();
    await runCli(['node', 'tco', ...args, '--vault', box.vault, '--json']);
    const printed = log.mock.calls.at(-1)?.[0] as string | undefined;
    return { exitCode: (exit.mock.calls[0] as [number] | undefined)?.[0], body: printed ? JSON.parse(printed) as Record<string, unknown> : {} };
  }

  /** From `ai_task: true` to the end: the part of the note the plugin's modal fixes. */
  function aiPart(note: string): string {
    const at = note.indexOf('\nai_task: true\n');
    expect(at).toBeGreaterThan(0);
    return note.slice(at + 1);
  }

  function pluginAiPart(name: string, aiTask: PluginAiTaskOptions): string {
    return aiPart(pluginTaskFile(name, DAY, 'tc-task-plugin', undefined, { aiTask }));
  }

  function readBack(note: string): { config: ReturnType<typeof readAiTaskConfig>; prompt: string | null } {
    return { config: readAiTaskConfig(matter(note).data), prompt: extractPromptSection(note) };
  }

  describe('writes the AI part byte for byte as the plugin\'s add-task modal, and the plugin reads it back as given', () => {
    const prompts: Array<[string, string, string | null]> = [
      ['empty', '', null],
      ['only whitespace', '  \n \t', null],
      ['one line', 'Summarize the inbox', 'Summarize the inbox'],
      ['several lines with blank ones, also first and last', '\nfirst\n\n\nlast\n', '\nfirst\n\n\nlast\n'],
      ['lines that start with #', '# Overview\n## Steps\n### h3\n#tag\n\\#escaped\n\\\\## twice\n  # indented\n   ## three\n    # four is code\n\t# tab',
        '# Overview\n## Steps\n### h3\n#tag\n\\#escaped\n\\\\## twice\n  # indented\n   ## three\n    # four is code\n\t# tab'],
      ['CRLF line ends', 'a\r\n# b\r\n\r\nc', 'a\n# b\n\nc'],
      ['quotes and backslashes', 'say "hi" and \'bye\'\nC:\\path\\n `code`', 'say "hi" and \'bye\'\nC:\\path\\n `code`'],
      ['the markers and a ## Prompt heading inside', '## Prompt\n<!-- taskchute-ai-prompt:end -->\n<!-- taskchute-ai-prompt:start -->\n---',
        '## Prompt\n<!-- taskchute-ai-prompt:end -->\n<!-- taskchute-ai-prompt:start -->\n---'],
    ];

    it.each(prompts)('prompt: %s', async (_label, prompt, readBackAs) => {
      const run = await add('Inbox digest', { ai: true, prompt });

      expect(run.exitCode).toBeUndefined();
      expect(aiPart(run.note)).toBe(pluginAiPart('Inbox digest', { host: 'claude', prompt }));
      expect(readBack(run.note)).toEqual({ config: { host: 'claude', args: [], cwd: undefined }, prompt: readBackAs });
      expect(run.body.ai).toMatchObject({ promptLength: (readBackAs ?? '').length });
    });

    const combos = (['claude', 'codex', 'cursor', 'antigravity'] as const).flatMap(host =>
      [false, true].flatMap(args => [false, true].flatMap(cwd => [false, true].map(recipe => ({ host, args, cwd, recipe })))));

    it.each(combos)('host $host, args $args, cwd $cwd, recipe $recipe', async ({ host, args, cwd, recipe }) => {
      const argString = `--model 'gpt 5' --flag "" -c 'say "hi"' x${NEL}y${DEL}`;
      const tokens = ['--model', 'gpt 5', '--flag', '', '-c', 'say "hi"', `x${NEL}y${DEL}`];
      const prompt = '# Goal\nTidy the inbox';

      const run = await add('Inbox digest', {
        ai: true,
        host,
        prompt,
        ...(args ? { args: argString } : {}),
        ...(cwd ? { cwd: ' /work/my "dir" ' } : {}),
        ...(recipe ? { recipe: 'TaskChute/Recipes/Weekly review' } : {}),
      });

      expect(run.exitCode).toBeUndefined();
      expect(aiPart(run.note)).toBe(pluginAiPart('Inbox digest', {
        host,
        prompt,
        ...(args ? { args: tokens } : {}),
        ...(cwd ? { cwd: ' /work/my "dir" ' } : {}),
        ...(recipe ? { recipePath: RECIPE } : {}),
      }));
      expect(readBack(run.note)).toEqual({
        config: { host, args: args ? tokens : [], cwd: cwd ? '/work/my "dir"' : undefined },
        prompt,
      });
      expect(matter(run.note).data.recipe).toBe(recipe ? `[[${RECIPE}]]` : undefined);
      expect(run.body).toMatchObject({
        success: true,
        isAiTask: true,
        ai: {
          host,
          args: args ? tokens : [],
          cwd: cwd ? '/work/my "dir"' : null,
          recipe: recipe ? RECIPE : null,
          promptLength: prompt.length,
        },
      });
    });
  });

  it('puts the AI keys after the keys tco add writes, which stay as without --ai', async () => {
    const options = { time: '10:00', estimate: 30, project: 'Ops', remind: 10 };
    const plain = await add('Plain', options);
    const ai = await add('Plain', { ...options, ai: true, prompt: 'go' });

    const head = ai.note.slice(0, ai.note.indexOf('ai_task: true\n'));
    expect(head.replace(/tc-task-[\w-]+/, 'ID')).toBe(plain.note.slice(0, plain.note.indexOf('---\n', 4)).replace(/tc-task-[\w-]+/, 'ID'));
    expect(Object.keys(matter(ai.note).data)).toEqual([
      'target_date', 'taskId', 'tags', 'scheduled_time', 'estimatedMinutes', 'project', 'reminder_time', 'ai_task', 'ai_task_host',
    ]);
  });

  it('leaves tco add without --ai as it was: the note, the JSON and the human lines', async () => {
    const json = await add('Plain task', { time: '09:00', estimate: 15, project: 'P', remind: 5 });

    expect(json.note).toBe([
      '---',
      'target_date: \'2026-02-26\'',
      `taskId: ${String(json.body.taskId)}`,
      'tags:',
      '  - task',
      'scheduled_time: \'09:00\'',
      'estimatedMinutes: 15',
      'project: P',
      'reminder_time: \'08:55\'',
      '---',
      '',
      '# Plain task',
      '',
    ].join('\n'));
    expect(Object.keys(json.body)).toEqual(['success', 'taskId', 'name', 'filePath', 'date', 'scheduledTime', 'reminderTime']);

    const human = await add('Plain task', { time: '09:00', remind: 5 }, false);
    expect(human.stdout.split('\n')).toEqual([
      'Created task: Plain task',
      expect.stringMatching(/^ {2}ID: tc-task-[\w-]+$/),
      '  Date: 2026-02-26',
      '  File: TaskChute/Task/Plain task (1).md',
      '  Time: 09:00',
      '  Reminder: 08:55',
    ]);
  });

  it('says once, in human output, that tco does not start the task and how it runs', async () => {
    const run = await add('Inbox digest', { ai: true, host: 'codex', time: '07:30' }, false);

    expect(run.stdout.split('\n').at(-1)).toBe('  AI task (codex): tco does not start it. Run it with ▶ in TaskChute in Obsidian ' +
      '(turn on AI tasks in the Pro settings), or the plugin runs it at 07:30 while Obsidian is open.');
    const untimed = await add('Inbox digest', { ai: true }, false);
    expect(untimed.stdout.split('\n').at(-1)).toBe('  AI task (claude): tco does not start it. Run it with ▶ in TaskChute in Obsidian ' +
      '(turn on AI tasks in the Pro settings).');
  });

  describe('the prompt from --prompt-file', () => {
    it('reads a file, dropping the BOM and the line break that ends it', async () => {
      const file = join(box.workDir, 'prompt.md');
      await writeFile(file, '\uFEFF# Goal\r\nTidy "the" inbox\r\n');

      const run = await add('From file', { ai: true, promptFile: file });

      expect(run.exitCode).toBeUndefined();
      expect(readBack(run.note).prompt).toBe('# Goal\nTidy "the" inbox');
      expect(aiPart(run.note)).toBe(pluginAiPart('From file', { host: 'claude', prompt: '# Goal\r\nTidy "the" inbox' }));
    });

    it('reads stdin for "-"', async () => {
      const run = await add('From stdin', { ai: true, promptFile: '-' }, true, 'line one\n\nline two\n');

      expect(run.exitCode).toBeUndefined();
      expect(readBack(run.note).prompt).toBe('line one\n\nline two');
      expect(run.body.ai).toMatchObject({ promptLength: 'line one\n\nline two'.length });
    });

    it.each<[string, { prompt?: string; promptFile?: string }, string, RegExp, string]>([
      ['an empty file', { promptFile: 'EMPTY' }, '', /--prompt-file ".*empty\.md" is empty; leave out --prompt-file/, 'invalid_argument'],
      ['an empty stdin', { promptFile: '-' }, '', /--prompt-file got nothing on stdin/, 'invalid_argument'],
      ['a missing file', { promptFile: 'MISSING' }, '', /Cannot read --prompt-file ".*missing\.md"/, 'not_found'],
      ['--prompt and --prompt-file together', { prompt: 'a', promptFile: '-' }, 'b', /--prompt and --prompt-file cannot be used together/, 'invalid_argument'],
      ['a null byte', { prompt: 'a\0b' }, '', /The prompt must not contain null bytes/, 'invalid_argument'],
    ])('refuses %s with exit 1 and writes nothing', async (_label, options, stdin, error, code) => {
      await writeFile(join(box.workDir, 'empty.md'), '');
      const promptFile = options.promptFile?.replace('EMPTY', join(box.workDir, 'empty.md')).replace('MISSING', join(box.workDir, 'missing.md'));
      const before = await box.files();

      const run = await add('Refused', { ai: true, ...options, promptFile }, true, stdin);

      expect(run.exitCode).toBe(1);
      expect(run.body).toEqual({ success: false, error: expect.stringMatching(error), code });
      expect(await box.files()).toEqual(before);
    });
  });

  describe('refuses with exit 1 and writes nothing', () => {
    it.each([
      ['--host', { host: 'claude' }],
      ['--prompt', { prompt: 'x' }],
      ['--prompt-file', { promptFile: '-' }],
      ['--args', { args: '--model x' }],
      ['--cwd', { cwd: '/tmp' }],
      ['--recipe', { recipe: RECIPE }],
    ])('%s without --ai', async (option, options) => {
      const before = await box.files();

      const run = await add('No ai', options);

      expect(run.exitCode).toBe(1);
      expect(run.body).toEqual({ success: false, error: `${option} requires --ai.`, code: 'invalid_argument' });
      expect(await box.files()).toEqual(before);
    });

    it.each([
      ['an unknown --host', { host: 'gemini' }, 'Invalid --host "gemini". Use one of: claude, codex, cursor, antigravity.', 'invalid_argument'],
      ['an upper-case --host', { host: 'Claude' }, 'Invalid --host "Claude". Use one of: claude, codex, cursor, antigravity.', 'invalid_argument'],
      ['a blank --cwd', { cwd: '  ' }, '--cwd must not be empty.', 'invalid_argument'],
      ['a --cwd with a line break', { cwd: '/a\nb' }, '--cwd must not contain control characters.', 'invalid_argument'],
      ['a --recipe that is not there', { recipe: 'TaskChute/Recipes/Nope' },
        '--recipe "TaskChute/Recipes/Nope": no recipe note at TaskChute/Recipes/Nope.md.', 'not_found'],
      ['a --recipe outside the recipe folder', { recipe: 'TaskChute/Task/Weekly review' },
        '--recipe "TaskChute/Task/Weekly review" is outside the recipe folder TaskChute/Recipes/ (TaskChute/Task/Weekly review.md).', 'invalid_argument'],
      ['a --recipe that climbs out of it', { recipe: 'TaskChute/Recipes/../Task/x' },
        '--recipe "TaskChute/Recipes/../Task/x" is outside the recipe folder TaskChute/Recipes/ (TaskChute/Recipes/../Task/x.md).', 'invalid_argument'],
      ['a blank --recipe', { recipe: ' ' }, '--recipe must not be empty.', 'invalid_argument'],
      ['a --recipe in another letter case (macOS would find the file)', { recipe: 'TaskChute/Recipes/weekly Review' },
        '--recipe "TaskChute/Recipes/weekly Review": no recipe note at TaskChute/Recipes/weekly Review.md.', 'not_found'],
      ['a --recipe that is a folder', { recipe: 'TaskChute/Recipes/Folder.md' },
        '--recipe "TaskChute/Recipes/Folder.md": no recipe note at TaskChute/Recipes/Folder.md.', 'not_found'],
    ])('%s', async (_label, options, error, code) => {
      await mkdir(box.path('TaskChute/Recipes/Folder.md'), { recursive: true });
      const before = await box.files();

      const run = await add('Bad ai', { ai: true, ...options });

      expect(run.exitCode).toBe(1);
      expect(run.body).toEqual({ success: false, error, code });
      expect(await box.files()).toEqual(before);
    });
  });

  it('takes a recipe in a folder under the recipe folder', async () => {
    await box.write('TaskChute/Recipes/Daily/Morning.md', '# Morning\n');

    const run = await add('Nested recipe', { ai: true, recipe: 'TaskChute/Recipes/Daily/Morning' });

    expect(run.exitCode).toBeUndefined();
    expect(run.body.ai).toMatchObject({ recipe: 'TaskChute/Recipes/Daily/Morning.md' });
  });

  it('names the note after the prompt is read, so a note made meanwhile gets the next name', async () => {
    const log = jest.mocked(console.log);
    log.mockClear();
    await addCommand(await box.services(), 'Slow pipe', { json: true, date: DAY, ai: true, promptFile: '-' }, async () => {
      await box.write('TaskChute/Task/Slow pipe.md', '---\ntaskId: other\n---\n');
      return 'go\n';
    });

    const body = JSON.parse(String(log.mock.calls.at(-1)?.[0])) as { success: boolean; filePath: string };
    expect(body).toMatchObject({ success: true, filePath: 'TaskChute/Task/Slow pipe (1).md' });
    expect(await box.readText('TaskChute/Task/Slow pipe.md')).toBe('---\ntaskId: other\n---\n');
  });

  it.each([
    ['[[TaskChute/Recipes/Weekly review]]'],
    ['[[TaskChute/Recipes/Weekly review.md|alias]]'],
    [' TaskChute//Recipes/Weekly review.md '],
  ])('takes the recipe as the plugin does: %s', async recipe => {
    const run = await add('Recipe forms', { ai: true, recipe });

    expect(run.exitCode).toBeUndefined();
    expect(run.note).toContain(`\nrecipe: "[[${RECIPE}]]"\n---\n`);
  });

  it('parses the options through the command line, --args with its leading dashes as one value', async () => {
    const run = await tco('add', 'Via cli', '--date', DAY, '--ai', '--host', 'cursor', '--args', '--model "o 3" -v', '--cwd', 'repo', '--prompt', '# hi');

    expect(run.exitCode).toBeUndefined();
    expect(run.body).toMatchObject({ isAiTask: true, ai: { host: 'cursor', args: ['--model', 'o 3', '-v'], cwd: 'repo', recipe: null, promptLength: 4 } });
    const note = await box.readText(run.body.filePath as string);
    expect(readBack(note)).toEqual({ config: { host: 'cursor', args: ['--model', 'o 3', '-v'], cwd: 'repo' }, prompt: '# hi' });
  });

  it('--dry-run writes nothing and lists the note it would create, with the AI fields read back from it', async () => {
    const before = await box.files();

    const run = await tco('add', 'Dry ai', '--date', DAY, '--ai', '--prompt', 'go', '--dry-run');

    expect(run.exitCode).toBeUndefined();
    expect(run.body).toMatchObject({
      success: true,
      dryRun: true,
      isAiTask: true,
      ai: { host: 'claude', args: [], cwd: null, recipe: null, promptLength: 2 },
      plannedWrites: [{ op: 'create', path: box.path('TaskChute/Task/Dry ai.md'), bytes: expect.any(Number) }],
    });
    expect(await box.files()).toEqual(before);
  });
});
