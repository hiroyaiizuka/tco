import matter from 'gray-matter';
import { TaskEditService, type EditRequest } from '../../src/services/TaskEditService';
import type { AiEdit } from '../../src/utils/aiTaskEdit';
import { aiTaskBody } from '../../src/utils/aiTaskNote';
import { extractPromptSection, readAiTaskConfig } from '../integration/plugin-ai-task';

const TASK_ID = 'tc-task-edit-ai';
const PATH = 'TaskChute/Task/digest.md';
const START = '<!-- taskchute-ai-prompt:start -->';
const END = '<!-- taskchute-ai-prompt:end -->';

// An AI task as the plugin writes and later touches it: an unquoted date, routine keys, a recipe,
// obsidian_sync and args in a list, plus keys tco never writes.
const AI_FRONTMATTER = [
  'target_date: 2026-02-26',
  `taskId: ${TASK_ID}`,
  'tags:',
  '  - task',
  'scheduled_time: "10:00"',
  'isRoutine: true',
  'routine_type: daily',
  'ai_task: true',
  'ai_task_host: claude',
  'ai_task_args:',
  '  - "--model"',
  '  - "sonnet"',
  'ai_task_cwd: "~/work"',
  'recipe: "[[TaskChute/Recipes/Weekly.md]]"',
  'obsidian_sync: true',
  'aliases: [a, b]',
];
const AI_BODY = ['', '# digest', '', '## Prompt', '', START, 'Summarize the inbox', END, '', '## Notes', 'keep me', ''];
const AI_NOTE = ['---', ...AI_FRONTMATTER, '---', ...AI_BODY].join('\n');

// A human task as tco add writes it.
const HUMAN_NOTE = ['---', 'target_date: "2026-02-26"', `taskId: ${TASK_ID}`, 'tags:', '  - task', 'scheduled_time: "09:00"', '---', '', '# digest', ''].join('\n');

function setUp(raw: string, running: Array<Record<string, unknown>> = []) {
  const files = new Map([[PATH, raw]]);
  const vault = {
    writeFile: jest.fn(async (path: string, content: string) => {
      files.set(path, content);
    }),
    // Writes nothing over the same text, as the real one.
    writeFileIfUnchanged: async (path: string, content: string, read: { content: string }): Promise<void> => {
      if (content !== read.content) await vault.writeFile(path, content);
    },
  };
  const mutation = { findTaskByTaskId: jest.fn(async (id: string) => (id === TASK_ID ? { filePath: PATH, frontmatter: {}, read: { content: files.get(PATH)!, mtimeMs: 1, sha256: '' } } : null)) };
  const runningTasks = { listAll: jest.fn(async () => running) };
  const service = new TaskEditService(vault as never, mutation as never, runningTasks as never, {} as never);
  const edit = (ai: AiEdit, more: EditRequest = {}) => service.edit(TASK_ID, { ...more, ai });
  return { edit, vault, read: () => files.get(PATH)! };
}

const set = (fields: Omit<Extract<AiEdit, { kind: 'set' }>, 'kind' | 'toAi'> = {}, toAi = false): AiEdit => ({ kind: 'set', toAi, ...fields });

/** What the plugin reads back from the note when it runs the task. */
function readBack(note: string) {
  return { config: readAiTaskConfig(matter(note).data), prompt: extractPromptSection(note) };
}

describe('TaskEditService.edit, AI-task settings', () => {
  describe('--host / --args / --cwd', () => {
    it('rewrites only those keys\' lines, quoted as tco add --ai writes them; every other line stays as written', async () => {
      const { edit, read } = setUp(AI_NOTE);

      const result = await edit(set({ host: 'codex', args: ['--model', 'o 3', ''], cwd: './sub dir' }));

      expect(read()).toBe(AI_NOTE
        .replace('ai_task_host: claude', 'ai_task_host: codex')
        .replace('  - "--model"\n  - "sonnet"', '  - "--model"\n  - "o 3"\n  - ""')
        .replace('ai_task_cwd: "~/work"', 'ai_task_cwd: "./sub dir"'));
      expect(result.changed).toEqual(['ai_task_host', 'ai_task_args', 'ai_task_cwd']);
      expect(result.ai).toEqual({
        host: 'codex', args: ['--model', 'o 3', ''], cwd: './sub dir', recipe: 'TaskChute/Recipes/Weekly.md', promptLength: 19,
      });
      expect(readBack(read()).config).toEqual({ host: 'codex', args: ['--model', 'o 3', ''], cwd: './sub dir' });
    });

    it('rewrites ai_task_host to antigravity and the plugin reads it back as antigravity', async () => {
      const { edit, read } = setUp(AI_NOTE);

      const result = await edit(set({ host: 'antigravity' }));

      expect(read()).toBe(AI_NOTE.replace('ai_task_host: claude', 'ai_task_host: antigravity'));
      expect(result.changed).toEqual(['ai_task_host']);
      expect(result.ai?.host).toBe('antigravity');
      expect(readBack(read()).config).toEqual({ host: 'antigravity', args: ['--model', 'sonnet'], cwd: '~/work' });
    });

    it('removes ai_task_args and ai_task_cwd with null, leaving the lines around them', async () => {
      const { edit, read } = setUp(AI_NOTE);

      const result = await edit(set({ args: null, cwd: null }));

      expect(read()).toBe(AI_NOTE.replace('ai_task_args:\n  - "--model"\n  - "sonnet"\nai_task_cwd: "~/work"\n', ''));
      expect(result.changed).toEqual(['ai_task_args', 'ai_task_cwd']);
      expect(result.ai).toMatchObject({ args: [], cwd: null });
    });

    it('adds a missing key after the last line, and writes a quote or backslash the plugin reads back', async () => {
      const bare = AI_NOTE.replace('ai_task_args:\n  - "--model"\n  - "sonnet"\nai_task_cwd: "~/work"\n', '');
      const { edit, read } = setUp(bare);

      await edit(set({ args: ['--name', 'a "b" \\c'], cwd: 'C:\\work' }));

      expect(read()).toContain('aliases: [a, b]\nai_task_args:\n  - "--name"\n  - "a \\"b\\" \\\\c"\nai_task_cwd: "C:\\\\work"\n---\n');
      expect(readBack(read()).config).toEqual({ host: 'claude', args: ['--name', 'a "b" \\c'], cwd: 'C:\\work' });
    });

    it('writes nothing when every key already holds its value, though written another way', async () => {
      const { edit, vault } = setUp(AI_NOTE.replace('  - "sonnet"', '  - sonnet'));

      const result = await edit(set({ host: 'claude', args: ['--model', 'sonnet'], cwd: '~/work' }));

      expect(vault.writeFile).not.toHaveBeenCalled();
      expect(result.changed).toEqual([]);
    });

    it('refuses on a human task, and writes nothing', async () => {
      const { edit, vault } = setUp(HUMAN_NOTE);

      await expect(edit(set({ host: 'codex' }))).rejects.toThrow('The note is not an AI task (ai_task: true); add --ai to make it one.');
      await expect(edit(set({ prompt: 'x' }))).rejects.toThrow('add --ai');
      // ai_task: "true" (a string) is a human task to the plugin.
      const stringly = setUp(AI_NOTE.replace('ai_task: true', 'ai_task: "true"'));
      await expect(stringly.edit(set({ cwd: null }))).rejects.toThrow('add --ai');
      expect(vault.writeFile).not.toHaveBeenCalled();
      expect(stringly.vault.writeFile).not.toHaveBeenCalled();
    });
  });

  describe('--prompt', () => {
    it('replaces only the text between the markers; the rest of the note stays byte for byte', async () => {
      const { edit, read } = setUp(AI_NOTE);

      const result = await edit(set({ prompt: 'Line one\nLine two' }));

      expect(read()).toBe(AI_NOTE.replace('Summarize the inbox', 'Line one\nLine two'));
      expect(result.changed).toEqual(['body']);
      expect(result.before.promptLength).toBe(19);
      expect(result.after.promptLength).toBe(17);
      expect(result.ai?.promptLength).toBe(17);
      expect(readBack(read()).prompt).toBe('Line one\nLine two');
    });

    it('escapes a line the plugin would read as a heading, and the plugin reads the prompt back as given', async () => {
      const { edit, read } = setUp(AI_NOTE);
      const prompt = '# Overview\n   ## Step\n\\# literal\n    # code';

      await edit(set({ prompt }));

      expect(read()).toContain(`${START}\n\\# Overview\n   \\## Step\n\\\\# literal\n    # code\n${END}`);
      expect(readBack(read()).prompt).toBe(prompt);
    });

    it('keeps a CRLF note\'s line ends, its own and the new lines\'', async () => {
      const crlf = AI_NOTE.replace(/\n/g, '\r\n');
      const { edit, read } = setUp(crlf);

      await edit(set({ prompt: 'a\nb' }));

      expect(read()).toBe(crlf.replace('Summarize the inbox', 'a\r\nb'));
      expect(readBack(read()).prompt).toBe('a\nb');
    });

    it('clears the prompt with \'\' (and with only whitespace), leaving the markers', async () => {
      const { edit, read } = setUp(AI_NOTE);

      expect((await edit(set({ prompt: '' }))).after.promptLength).toBe(0);
      expect(read()).toBe(AI_NOTE.replace('Summarize the inbox\n', ''));
      expect((await edit(set({ prompt: '  \n ' }))).changed).toEqual([]);
    });

    it('in a hand-written Prompt section without markers, puts a marked block under the heading and keeps the old text, as the plugin', async () => {
      const legacy = AI_NOTE.replace(`${START}\nSummarize the inbox\n${END}\n`, 'Old prompt text\n');
      const { edit, read } = setUp(legacy);

      await edit(set({ prompt: 'New prompt' }));

      expect(read()).toBe(legacy.replace('## Prompt\n', `## Prompt\n${START}\nNew prompt\n${END}\n`));
      expect(readBack(read()).prompt).toBe('New prompt');
    });

    it('adds a Prompt section at the end of an AI note that has none, as the plugin', async () => {
      const none = AI_NOTE.split('\n---\n')[0] + '\n---\n\n# digest\n\nnotes\n';
      const { edit, read } = setUp(none);

      await edit(set({ prompt: 'p' }));

      expect(read()).toBe(`${none}\n## Prompt\n\n${START}\np\n${END}\n`);
      expect(readBack(read()).prompt).toBe('p');
    });

    it.each([
      ['only the start marker', AI_NOTE.replace(`${END}\n`, '')],
      ['only the end marker', AI_NOTE.replace(`${START}\n`, '')],
      ['the end before the start', AI_NOTE.replace(START, 'TMP').replace(END, START).replace('TMP', END)],
    ])('refuses %s and writes nothing (the plugin\'s AiTaskPromptMarkersError)', async (_, broken) => {
      const { edit, vault } = setUp(broken);

      await expect(edit(set({ prompt: 'x' }))).rejects.toThrow('prompt markers are incomplete');
      await expect(edit(set({ prompt: 'x', host: 'codex' }), { title: 'T' })).rejects.toThrow('nothing was written');
      expect(vault.writeFile).not.toHaveBeenCalled();
    });

    it('refuses a prompt with a marker line, which the next edit could not replace whole', async () => {
      const { edit, vault } = setUp(AI_NOTE);

      await expect(edit(set({ prompt: `a\n${END}\nb` }))).rejects.toThrow('must not contain a line that is a prompt marker');
      await expect(edit(set({ prompt: `${START}\r\nb` }))).rejects.toThrow('nothing was written');
      expect(vault.writeFile).not.toHaveBeenCalled();
    });

    it('refuses when the markers sit outside the Prompt section, where the plugin would not read the prompt', async () => {
      const elsewhere = AI_NOTE.replace(`${START}\nSummarize the inbox\n${END}\n`, 'old\n').replace('keep me', `${START}\nzz\n${END}`);
      const { edit, vault } = setUp(elsewhere);

      await expect(edit(set({ prompt: 'NEW' }))).rejects.toThrow('prompt markers are not both inside its "## Prompt" section');
      await expect(edit(set({ prompt: '' }))).rejects.toThrow('Nothing was written');
      expect(vault.writeFile).not.toHaveBeenCalled();
    });

    it('refuses a note with two end markers (a prompt line tco add or the plugin wrote as is), saying how to fix it', async () => {
      const twice = AI_NOTE.replace('Summarize the inbox', `x\n${END}\ny`);
      const { edit, vault } = setUp(twice);

      await expect(edit(set({ prompt: 'new' }))).rejects.toThrow(`more than one ${END} line`);
      expect(vault.writeFile).not.toHaveBeenCalled();
    });

    it('refuses an empty prompt when a start marker quoted above the Prompt section would take the heading with it', async () => {
      const quoted = AI_NOTE.replace('# digest\n', `# digest\nThe plugin uses\n${START}\nas its marker.\n`);
      const { edit, vault } = setUp(quoted);

      await expect(edit(set({ prompt: '' }))).rejects.toThrow('not both inside its "## Prompt" section');
      expect(vault.writeFile).not.toHaveBeenCalled();
    });

    it('writes the prompt when another section quotes an end marker, which the plugin does not read', async () => {
      const quoted = AI_NOTE.replace('keep me', END);
      const { edit, read } = setUp(quoted);

      await edit(set({ prompt: 'new' }));

      expect(read()).toBe(quoted.replace('Summarize the inbox', 'new'));
    });

    it('refuses a prompt line ending in a lone carriage return, which would read back without it', async () => {
      const { edit, vault } = setUp(AI_NOTE);

      await expect(edit(set({ prompt: 'foo\r' }))).rejects.toThrow('must not have a line ending in a lone carriage return');
      expect(vault.writeFile).not.toHaveBeenCalled();
    });

    it('writes nothing the second time', async () => {
      const { edit, vault } = setUp(AI_NOTE);

      await edit(set({ prompt: '# A\nB' }));
      const again = await edit(set({ prompt: '# A\nB' }));

      expect(vault.writeFile).toHaveBeenCalledTimes(1);
      expect(again.changed).toEqual([]);
    });

    it('works with --body: the new body first, then the prompt in it', async () => {
      const { edit, read } = setUp(AI_NOTE);

      const result = await edit(set({ prompt: 'p' }), { body: '# fresh\n' });

      expect(read()).toBe(`${AI_NOTE.split('\n---\n')[0]}\n---\n# fresh\n\n## Prompt\n\n${START}\np\n${END}\n`);
      expect(result.changed).toEqual(['body']);
    });
  });

  describe('--ai', () => {
    it('makes a tco add note the very note tco add --ai writes: ai_task and ai_task_host last, the Prompt section after the H1', async () => {
      const { edit, read } = setUp(HUMAN_NOTE);

      const result = await edit(set({ prompt: '# Goal\nDo it' }, true));

      const [frontmatter] = HUMAN_NOTE.split('\n---\n');
      expect(read()).toBe(`${frontmatter}\nai_task: true\nai_task_host: claude\n---\n${aiTaskBody('digest', '# Goal\nDo it')}`);
      expect(result.changed).toEqual(['ai_task', 'ai_task_host', 'body']);
      expect(result.ai).toEqual({ host: 'claude', args: [], cwd: null, recipe: null, promptLength: 12 });
      expect(readBack(read())).toEqual({ config: { host: 'claude', args: [], cwd: undefined }, prompt: '# Goal\nDo it' });
    });

    it('writes --host, --args and --cwd with it, in the plugin\'s order', async () => {
      const { edit, read } = setUp(HUMAN_NOTE);

      await edit(set({ host: 'cursor', args: ['-v'], cwd: 'proj' }, true));

      expect(read()).toContain('scheduled_time: "09:00"\nai_task: true\nai_task_host: cursor\nai_task_args:\n  - "-v"\nai_task_cwd: "proj"\n---\n');
      expect(readBack(read())).toEqual({ config: { host: 'cursor', args: ['-v'], cwd: 'proj' }, prompt: null });
    });

    it('adds the Prompt section at the end of the body, after the text and headings already there, as the plugin', async () => {
      const notes = HUMAN_NOTE.replace('# digest\n', '# digest\n\nmemo\n\n## Log\n- done');
      const { edit, read } = setUp(notes);

      await edit(set({}, true));

      const asAi = notes.replace('scheduled_time: "09:00"\n', 'scheduled_time: "09:00"\nai_task: true\nai_task_host: claude\n');
      expect(read()).toBe(`${asAi}\n\n## Prompt\n\n${START}\n${END}\n`);
      const noH1 = setUp(HUMAN_NOTE.replace('\n# digest\n', ''));
      await noH1.edit(set({}, true));
      expect(noH1.read().split('\n---\n')[1]).toBe(`\n## Prompt\n\n${START}\n${END}\n`);
    });

    it('leaves a Prompt section kept from an earlier time as an AI task as it is', async () => {
      const back = HUMAN_NOTE.replace('# digest\n', `# digest\n\n## Prompt\n\n${START}\nOld\n${END}\n`);
      const { edit, read } = setUp(back);

      const result = await edit(set({}, true));

      expect(read().split('\n---\n')[1]).toBe(back.split('\n---\n')[1]);
      expect(result.changed).toEqual(['ai_task', 'ai_task_host']);
      expect(result.ai?.promptLength).toBe(3);
    });

    it('drops args and cwd left over from a string ai_task, as the plugin\'s save writes only what it was given', async () => {
      const { edit, read } = setUp(AI_NOTE.replace('ai_task: true', 'ai_task: "true"'));

      await edit(set({}, true));

      expect(read()).toContain('routine_type: daily\nai_task: true\nai_task_host: claude\nrecipe:');
    });

    it('does nothing on an AI task, and only the other options change it', async () => {
      const { edit, vault } = setUp(AI_NOTE);

      expect((await edit(set({}, true))).changed).toEqual([]);
      expect(vault.writeFile).not.toHaveBeenCalled();
      expect((await edit(set({ host: 'codex' }, true))).changed).toEqual(['ai_task_host']);
    });

    it('refuses a running task, and a human task with broken markers, writing nothing', async () => {
      const running = setUp(HUMAN_NOTE, [{ taskId: TASK_ID, taskPath: PATH, date: '2026-02-26' }]);
      await expect(running.edit(set({}, true))).rejects.toThrow(`Task ${TASK_ID} is running; stop it before changing its type`);
      expect(running.vault.writeFile).not.toHaveBeenCalled();

      const broken = setUp(HUMAN_NOTE.replace('# digest\n', `# digest\n${START}\n`));
      await expect(broken.edit(set({}, true))).rejects.toThrow('prompt markers are incomplete');
      expect(broken.vault.writeFile).not.toHaveBeenCalled();

      const headless = setUp(HUMAN_NOTE.replace('# digest\n', `# digest\n${START}\nfoo\n${END}\n`));
      await expect(headless.edit(set({}, true))).rejects.toThrow('not both inside its "## Prompt" section');
      expect(headless.vault.writeFile).not.toHaveBeenCalled();
    });
  });

  describe('--no-ai', () => {
    it('removes the AI-only keys and nothing else: scheduled_time, the routine, the recipe and the body stay', async () => {
      const { edit, read } = setUp(AI_NOTE);

      const result = await edit({ kind: 'to-human' });

      expect(read()).toBe(['---', ...AI_FRONTMATTER.filter(line =>
        !/^(ai_task|ai_task_host|ai_task_args|ai_task_cwd|obsidian_sync):/.test(line) && !line.startsWith('  - "')), '---', ...AI_BODY].join('\n'));
      expect(result.changed).toEqual(['ai_task', 'ai_task_host', 'ai_task_args', 'ai_task_cwd', 'obsidian_sync']);
      expect(result.ai).toBeNull();
      expect(result.after.promptLength).toBe(19);
      expect(readBack(read()).config).toBeNull();
    });

    it('does nothing on a human task', async () => {
      const { edit, vault } = setUp(HUMAN_NOTE);

      expect((await edit({ kind: 'to-human' })).changed).toEqual([]);
      expect(vault.writeFile).not.toHaveBeenCalled();
    });

    it('refuses a running task (by taskId, or by path for a record without one), writing nothing', async () => {
      for (const record of [{ taskId: TASK_ID, taskPath: 'elsewhere.md' }, { taskPath: PATH }]) {
        const { edit, vault } = setUp(AI_NOTE, [{ date: '2026-02-25', ...record }]);
        await expect(edit({ kind: 'to-human' })).rejects.toThrow('is running');
        expect(vault.writeFile).not.toHaveBeenCalled();
      }
      const other = setUp(AI_NOTE, [{ taskId: 'tc-task-other', taskPath: 'other.md' }]);
      await other.edit({ kind: 'to-human' });
      expect(other.vault.writeFile).toHaveBeenCalledTimes(1);
    });

    it('is undone by --ai: the frontmatter comes back as the plugin reads it and the body is untouched', async () => {
      const { edit, read } = setUp(AI_NOTE);

      await edit({ kind: 'to-human' });
      await edit(set({ host: 'claude', args: ['--model', 'sonnet'], cwd: '~/work' }, true));

      expect(readBack(read())).toEqual(readBack(AI_NOTE));
      expect(read().split('\n---\n')[1]).toBe(AI_NOTE.split('\n---\n')[1]);
    });
  });
});
