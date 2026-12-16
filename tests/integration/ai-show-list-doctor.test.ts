import { chmod, mkdir, unlink } from 'node:fs/promises';
import { runCli } from '../../src/cli';
import { listCommand } from '../../src/commands/list';
import { doctorCommand } from '../../src/commands/doctor';
import { ExecutionSandbox, at } from './execution-sandbox';
import { itWithPosixPermissions } from '../permissions';

const DAY = '2026-02-26';
const NOW = at(DAY, '10:00:00');
const AI = 'tc-task-ai-show';
const AI_PATH = 'TaskChute/Task/ai-digest.md';
const LOGS = 'TaskChute/AI/Logs';
const START = '<!-- taskchute-ai-prompt:start -->';
const END = '<!-- taskchute-ai-prompt:end -->';

function aiNote(taskId: string, extra: string[], body: string[]): string {
  return ['---', `target_date: "${DAY}"`, `taskId: "${taskId}"`, 'ai_task: true', ...extra, '---', '', ...body, ''].join('\n');
}

const DIGEST = aiNote(AI, [
  'ai_task_host: codex',
  'ai_task_args:',
  '  - "--model"',
  '  - "o 3"',
  'ai_task_cwd: "repo"',
  'recipe: "[[TaskChute/Recipes/digest]]"',
  'obsidian_sync:',
  '  enabled: true',
  '  taskTitle: " Inbox zero "',
  '  matchType: contains',
], ['# ai-digest', '', '## Prompt', '', START, '\\# Goal', 'one', 'two', 'three', 'four', 'five', 'six', END]);

function runLog(fields: Record<string, string | number>): string {
  return ['---', ...Object.entries(fields).map(([key, value]) => `${key}: ${typeof value === 'string' ? JSON.stringify(value) : value}`),
    '---', '', '## Transcript', ''].join('\n');
}

describe('AI tasks in tco show, list and doctor (reads only)', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
    await box.write(AI_PATH, DIGEST);
  });
  afterEach(() => box.tearDown());

  async function show(taskId = AI): Promise<Record<string, unknown>> {
    return (await box.show(taskId, NOW, DAY)).body;
  }

  async function writeLogs(): Promise<void> {
    await box.write(`${LOGS}/2026-01/20260115-090000-ai-digest.md`,
      runLog({ task_path: AI_PATH, task_name: 'ai-digest', host: 'codex', status: 'succeeded', started_at: '2026-01-15T00:00:00.000Z' }));
    await box.write(`${LOGS}/2026-02/20260220-090000-ai-digest.md`, runLog({
      task_path: AI_PATH, task_name: 'ai-digest', host: 'codex', status: 'failed', mode: 'terminal',
      recipe_path: 'TaskChute/Recipes/digest.md', recipe_version: 2, started_at: '2026-02-20T00:00:00.000Z',
      ended_at: '2026-02-20T00:05:00.000Z', exit_code: 1, cost_usd: 0.12, num_turns: 3, error: 'boom',
    }));
    // Named later, started earlier: the order is started_at's, not the file name's.
    await box.write(`${LOGS}/2026-02/20260225-090000-ai-digest.md`,
      runLog({ task_path: AI_PATH, task_name: 'ai-digest', host: 'codex', status: 'succeeded', started_at: '2026-02-10T00:00:00.000Z' }));
    // The same name in another folder is another note.
    await box.write(`${LOGS}/2026-02/20260221-090000-ai-digest.md`,
      runLog({ task_path: 'Other/ai-digest.md', task_name: 'ai-digest', host: 'claude', status: 'running', started_at: '2026-02-21T00:00:00.000Z' }));
    await box.write(`${LOGS}/2026-02/20260222-090000-ai-digest.md`,
      `---\ntask_path: "${AI_PATH}"\nstatus: [running\nstarted_at: "2026-02-22T00:00:00.000Z"\n---\n`);
    await box.write(`${LOGS}/2026-02/20260223-090000-ai-digest.md`, 'no frontmatter at all\n');
    await box.write(`${LOGS}/2026-02/20260224-090000-ai-digest.md`, runLog({ task_path: AI_PATH, status: 'failed', started_at: 'yesterday' }));
    await mkdir(box.path(`${LOGS}/2026-03`), { recursive: true });
    await box.write(`${LOGS}/archive/20270101-090000-ai-digest.md`,
      runLog({ task_path: AI_PATH, status: 'succeeded', started_at: '2027-01-01T00:00:00.000Z' }));
  }

  describe('show', () => {
    it('reads the AI task as the plugin does, with null for a human task', async () => {
      expect((await show()).ai).toEqual({
        host: 'codex',
        args: ['--model', 'o 3'],
        cwd: 'repo',
        recipe: 'TaskChute/Recipes/digest.md',
        prompt: '# Goal\none\ntwo\nthree\nfour\nfive\nsix',
        promptMarkers: true,
        linked: { enabled: true, taskTitle: 'Inbox zero', matchType: 'contains' },
      });
      expect(await show('tc-task-daily-001')).toMatchObject({ isAiTask: false, ai: null, lastAiRun: null });

      await box.write('TaskChute/Task/ai-antigravity.md', aiNote('tc-task-ai-ag', ['ai_task_host: antigravity'], ['# ai-antigravity']));
      expect((await show('tc-task-ai-ag')).ai).toMatchObject({ host: 'antigravity' });
    });

    it('has lastAiRun null when the plugin has not run it', async () => {
      expect((await show()).lastAiRun).toBeNull();
    });

    it('takes the run that started last in the newest month that has one, skipping logs it cannot read', async () => {
      await writeLogs();

      expect((await show()).lastAiRun).toEqual({
        logPath: `${LOGS}/2026-02/20260220-090000-ai-digest.md`,
        status: 'failed',
        mode: 'terminal',
        startedAt: '2026-02-20T00:00:00.000Z',
        endedAt: '2026-02-20T00:05:00.000Z',
        exitCode: 1,
        costUsd: 0.12,
        numTurns: 3,
        error: 'boom',
        runId: null,
        outcome: null,
        summary: null,
        artifacts: [],
      });
    });

    it('falls back to an older month, and reads a log without mode as headless', async () => {
      await box.write(`${LOGS}/2026-01/20260115-090000-ai-digest.md`,
        runLog({ task_path: AI_PATH, task_name: 'ai-digest', host: 'codex', status: 'succeeded', started_at: '2026-01-15T00:00:00.000Z' }));
      await box.write(`${LOGS}/2026-02/20260221-090000-ai-digest.md`,
        runLog({ task_path: 'Other/ai-digest.md', task_name: 'ai-digest', status: 'running', started_at: '2026-02-21T00:00:00.000Z' }));

      expect((await show()).lastAiRun).toEqual({
        logPath: `${LOGS}/2026-01/20260115-090000-ai-digest.md`,
        status: 'succeeded',
        mode: 'headless',
        startedAt: '2026-01-15T00:00:00.000Z',
        endedAt: null,
        exitCode: null,
        costUsd: null,
        numTurns: null,
        error: null,
        runId: null,
        outcome: null,
        summary: null,
        artifacts: [],
      });
    });

    it('matches a log without task_path by task_name', async () => {
      await box.write(`${LOGS}/2026-02/20260220-090000-ai-digest.md`, runLog({ task_name: 'ai-digest', status: 'stopped', started_at: '2026-02-20T00:00:00Z' }));
      await box.write(`${LOGS}/2026-02/20260221-090000-other.md`, runLog({ task_name: 'other', status: 'failed', started_at: '2026-02-21T00:00:00Z' }));

      expect((await show()).lastAiRun).toMatchObject({ status: 'stopped', logPath: `${LOGS}/2026-02/20260220-090000-ai-digest.md` });
    });

    it('stops at the newest month with a run and reads no older month', async () => {
      await writeLogs();
      const services = await box.services();
      const read = jest.spyOn(services.vault, 'readFile');

      await services.aiRunLogService.latestEntry({ filePath: AI_PATH, name: 'ai-digest' });

      expect(read.mock.calls.map(([path]) => path).filter(path => path.includes('/2026-01/'))).toEqual([]);
      expect(read.mock.calls.length).toBeGreaterThan(0);
    });

    it('reads only the logs named after the note as the plugin names them, a taken name\'s -2 included', async () => {
      const path = 'TaskChute/Task/AI #1  digest.md';
      await box.write(path, aiNote('tc-task-ai-named', [], ['# x']));
      await box.write(`${LOGS}/2026-02/20260220-090000-AI-1-digest.md`,
        runLog({ task_path: path, status: 'succeeded', started_at: '2026-02-20T00:00:00Z' }));
      await box.write(`${LOGS}/2026-02/20260220-090000-AI-1-digest-2.md`,
        runLog({ task_path: path, status: 'failed', started_at: '2026-02-20T00:00:01Z' }));
      await box.write(`${LOGS}/2026-02/20260221-090000-AI-1-digest-old.md`,
        runLog({ task_path: path, status: 'stopped', started_at: '2026-02-21T00:00:00Z' }));
      const services = await box.services();
      const read = jest.spyOn(services.vault, 'readFile');

      const entry = await services.aiRunLogService.latestEntry({ filePath: path, name: 'AI #1  digest' });

      expect(entry?.run).toMatchObject({ status: 'failed', logPath: `${LOGS}/2026-02/20260220-090000-AI-1-digest-2.md` });
      expect(read.mock.calls.map(([read]) => read).sort()).toEqual([
        `${LOGS}/2026-02/20260220-090000-AI-1-digest-2.md`,
        `${LOGS}/2026-02/20260220-090000-AI-1-digest.md`,
      ]);
    });

    it('finds the runs of a note whose name is NFD on disk, as Obsidian names it in NFC', async () => {
      const nfd = 'ブログ'.normalize('NFD');
      await box.write(`TaskChute/Task/${nfd}.md`, aiNote('tc-task-ai-nfd', [], ['# x']));
      await box.write(`${LOGS}/2026-02/20260220-090000-${'ブログ'.normalize('NFC')}.md`,
        runLog({ task_path: 'TaskChute/Task/ブログ.md'.normalize('NFC'), status: 'succeeded', started_at: '2026-02-20T00:00:00Z' }));

      expect((await show('tc-task-ai-nfd')).lastAiRun).toMatchObject({ status: 'succeeded' });
    });

    it('finds the runs of a long name whose 60-unit cut splits an emoji, stored on disk with U+FFFD', async () => {
      const name = `${'あ'.repeat(59)}😀`;
      await box.write(`TaskChute/Task/${name}.md`, aiNote('tc-task-ai-long', [], ['# x']));
      await box.write(`${LOGS}/2026-02/20260220-090000-${'あ'.repeat(59)}�.md`,
        runLog({ task_path: `TaskChute/Task/${name}.md`, status: 'succeeded', started_at: '2026-02-20T00:00:00Z' }));

      expect((await show('tc-task-ai-long')).lastAiRun).toMatchObject({ status: 'succeeded' });
    });

    itWithPosixPermissions('still shows the task, with lastAiRun null, when the log folder cannot be listed', async () => {
      await writeLogs();
      await chmod(box.path(LOGS), 0o000);
      try {
        const run = await box.show(AI, NOW, DAY);

        expect(run.exitCode).toBeUndefined();
        expect(run.body).toMatchObject({ success: true, taskId: AI, lastAiRun: null, ai: expect.objectContaining({ host: 'codex' }) });
        expect(jest.mocked(console.error)).toHaveBeenCalledWith(
          expect.stringMatching(/^Warning: cannot read the AI run logs in TaskChute\/AI\/Logs, so lastAiRun is null: /));
      } finally {
        await chmod(box.path(LOGS), 0o755);
      }
    });

    it('prints the host, cwd, link, last run and the prompt\'s first five lines', async () => {
      await writeLogs();

      const text = await box.showText(AI, NOW, DAY);

      expect(text).toContain([
        '',
        'AI task (run by the plugin; tco does not start it):',
        '  host       codex',
        '  cwd        repo',
        '  linked     "Inbox zero" (contains)',
      ].join('\n'));
      expect(text).toMatch(/\n {2}last run {3}failed, 2026-02-20 \d\d:\d\d - 2026-02-20 \d\d:\d\d \(TaskChute\/AI\/Logs\/2026-02\/20260220-090000-ai-digest\.md\)\n/);
      expect(text).toContain(['  prompt:', '    # Goal', '    one', '    two', '    three', '    four', '    … (+2 lines)', '', 'On '].join('\n'));
    });

    it('prints no AI part for a human task, and "none" for an AI task never run', async () => {
      expect(await box.showText('tc-task-daily-001', NOW, DAY)).not.toContain('AI task');
      expect(await box.showText(AI, NOW, DAY)).toContain('  last run   none\n');
    });
  });

  describe('list', () => {
    async function rows(view: { ai?: boolean; human?: boolean } = {}): Promise<Array<Record<string, unknown>>> {
      const { stdout } = await box.text(services => listCommand(services, DAY, { json: true, ...view }));
      return (JSON.parse(stdout) as { tasks: Array<Record<string, unknown>> }).tasks;
    }

    it('--ai lists only AI tasks, --human only the others, and the default all of them', async () => {
      await box.write('TaskChute/Task/ai-antigravity.md', aiNote('tc-task-ai-ag', ['ai_task_host: antigravity'], ['# x']));
      await box.write('TaskChute/Task/ai-unknown-host.md', aiNote('tc-task-ai-unknown', ['ai_task_host: gemini'], ['# x']));
      await box.write('TaskChute/Task/ai-string.md', aiNote('tc-task-ai-string', [], ['# x']).replace('ai_task: true', 'ai_task: "true"'));

      const all = await rows();
      const ai = await rows({ ai: true });
      const human = await rows({ human: true });

      expect(ai.map(row => [row.taskId, row.aiHost])).toEqual([['tc-task-ai-ag', 'antigravity'], [AI, 'codex'], ['tc-task-ai-unknown', 'claude']]);
      expect(human.map(row => row.taskId)).toEqual(all.filter(row => row.isAiTask === false).map(row => row.taskId));
      expect(human.map(row => row.taskId)).toContain('tc-task-ai-string');
      expect(human.every(row => !('aiHost' in row))).toBe(true);
      expect(all).toHaveLength(ai.length + human.length);
      expect(await rows({ ai: false, human: false })).toEqual(all);
    });

    it('refuses --ai with --human: exit 1 and a JSON error', async () => {
      const log = jest.mocked(console.log);
      log.mockClear();

      await runCli(['node', 'tco', '--vault', box.vault, '--json', 'list', DAY, '--ai', '--human']);

      expect(jest.mocked(process.exit)).toHaveBeenCalledWith(1);
      expect(JSON.parse(log.mock.calls[0][0] as string)).toEqual({
        success: false, error: 'option \'--ai\' cannot be used with option \'--human\'', code: 'invalid_argument',
      });
    });
  });

  describe('doctor', () => {
    async function aiChecks(): Promise<Array<{ id: string; ok: boolean; message: string }>> {
      const { stdout } = await box.text(() => doctorCommand({ json: true, vault: box.vault }, NOW));
      return (JSON.parse(stdout) as { checks: Array<{ id: string; ok: boolean; message: string }> }).checks.filter(c => c.id.startsWith('ai-'));
    }

    it('counts the AI notes, their links and schedules, broken markers and unknown hosts, and the run logs', async () => {
      await box.writeJson('.obsidian/plugins/taskchute-plus/data.json', { locationMode: 'vaultRoot', aiTaskEnabled: true });
      await box.write('TaskChute/Task/ai-scheduled.md', aiNote('tc-task-ai-2', ['ai_task_host: claude', 'scheduled_time: "09:30"'],
        ['## Prompt', START, 'x', END]));
      await box.write('TaskChute/Task/ai-linked-scheduled.md', aiNote('tc-task-ai-3', ['ai_task_host: cursor', 'scheduled_time: "09:30"',
        'obsidian_sync:', '  enabled: true', '  taskTitle: Inbox', '  matchType: exact'], ['## Prompt', START, 'x', END]));
      await box.write('TaskChute/Task/ai-antigravity.md', aiNote('tc-task-ai-ag', ['ai_task_host: antigravity'],
        ['## Prompt', START, 'x', END]));
      await box.write('TaskChute/Task/ai-broken.md', aiNote('tc-task-ai-4', ['ai_task_host: gemini', '開始時刻: "25:00"'],
        ['## Prompt', START, 'no end']));
      await box.write('TaskChute/Task/ai-reversed.md', aiNote('tc-task-ai-5', [], ['## Prompt', END, 'x', START]));
      await box.write('TaskChute/Task/human-with-markers.md', '---\ntaskId: "tc-task-h"\n---\n\n## Prompt\n' + START + '\n');
      await writeLogs();

      expect(await aiChecks()).toEqual([
        {
          id: 'ai-setting',
          ok: true,
          message: 'aiTaskEnabled is on in .obsidian/plugins/taskchute-plus/data.json. ' +
            'AI tasks run only in the plugin, with its Pro AI setting on; tco never starts them',
        },
        { id: 'ai-logs', ok: true, message: `${LOGS}: 3 month folder(s), 7 run note(s)` },
        {
          id: 'ai-tasks',
          ok: true,
          message: '6 AI task note(s): 2 linked to a task by obsidian_sync, 1 with a scheduled_time and no link ' +
            '(the plugin\'s automatic run may start these)',
        },
        {
          id: 'ai-prompt-markers',
          ok: false,
          message: '2 AI task note(s) have a prompt start marker with no end marker after it, or an end marker with no start marker before it; ' +
            'the plugin refuses to edit their prompt: TaskChute/Task/ai-broken.md, TaskChute/Task/ai-reversed.md',
        },
        {
          id: 'ai-host',
          ok: true,
          message: '2 AI task note(s) have no ai_task_host or one other than claude/codex/cursor/antigravity; ' +
            'the plugin runs them with claude: TaskChute/Task/ai-broken.md, TaskChute/Task/ai-reversed.md',
        },
      ]);
    });

    it('reports aiTaskEnabled off, and a broken marker fails no fatal check', async () => {
      await box.writeJson('.obsidian/plugins/taskchute-plus/data.json', { aiTaskEnabled: false });
      await box.write('TaskChute/Task/ai-broken.md', aiNote('tc-task-ai-4', [], ['## Prompt', START]));

      const { stdout } = await box.text(() => doctorCommand({ json: true, vault: box.vault }, NOW));
      const body = JSON.parse(stdout) as { success: boolean; checks: Array<{ id: string; ok: boolean; message: string }> };

      expect(body.success).toBe(true);
      expect(jest.mocked(process.exit)).not.toHaveBeenCalled();
      expect(body.checks.find(c => c.id === 'ai-setting')?.message).toMatch(/^aiTaskEnabled is off in /);
    });

    it('says aiTaskEnabled is unknown when data.json does not parse, and not set when there is none', async () => {
      const setting = async (): Promise<string | undefined> => (await aiChecks()).find(c => c.id === 'ai-setting')?.message;

      await box.write('.obsidian/plugins/taskchute-plus/data.json', '{ "aiTaskEnabled": true,');
      expect(await setting()).toMatch(/^aiTaskEnabled is unknown \(\.obsidian\/plugins\/taskchute-plus\/data\.json does not parse; see plugin-settings\)\. /);

      await unlink(box.path('.obsidian/plugins/taskchute-plus/data.json'));
      expect(await setting()).toMatch(/^aiTaskEnabled is not set \(no \.obsidian\/plugins\/taskchute-plus\/data\.json; the plugin's default is off\)\. /);
    });
  });

  it('show, list and doctor write nothing, and issue no deviceId', async () => {
    await writeLogs();
    const before = await box.files();

    await show();
    await box.showText(AI, NOW, DAY);
    await box.text(services => listCommand(services, DAY, { json: true, ai: true }));
    await box.text(services => listCommand(services, DAY, { json: false, human: true }));
    await box.text(() => doctorCommand({ json: true, vault: box.vault }, NOW));
    await box.text(() => doctorCommand({ json: false, vault: box.vault }, NOW));

    expect(await box.files()).toEqual(before);
    expect(box.exists('../home/.tcorc')).toBe(false);
  });
});
