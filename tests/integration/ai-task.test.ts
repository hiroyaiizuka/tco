import { chmod, unlink } from 'node:fs/promises';
import { runCli } from '../../src/cli';
import { listCommand } from '../../src/commands/list';
import { showCommand } from '../../src/commands/show';
import { startCommand } from '../../src/commands/start';
import { stopCommand } from '../../src/commands/stop';
import { ExecutionSandbox, LOG, at } from './execution-sandbox';
import { itWithPosixPermissions } from '../permissions';

const AI = 'tc-task-ai-001';
const AI_PATH = 'TaskChute/Task/inbox-digest.md';
const DAILY = 'tc-task-daily-001';
const DAY = '2026-02-26';
const RUNNING = `${LOG}/running-task.json`;

const TIMER_ONLY_EFFECT = 'Starting only the timer makes the plugin reset it to idle and skips today\'s automatic run.';
const START_WARNING = `${TIMER_ONLY_EFFECT} Run the AI with ▶ in Obsidian.`;
const STOP_WARNING = 'The AI run (the terminal in the pane) is still running. Stop it with ■ or the tab\'s × in Obsidian.';
const REFUSAL = `Inbox digest is an AI task. ${TIMER_ONLY_EFFECT} Run the AI with ▶ in Obsidian or schedule it with ` +
  '`tco ai schedule <taskId>`. Use --timer-only to start the timer anyway.';

/** A note as the plugin's add-task modal writes an AI task (TaskCreationService.createTaskFile). */
function aiNote(aiTask: string, date = DAY): string {
  return [
    '---',
    `target_date: "${date}"`,
    `taskId: "${AI}"`,
    'tags:',
    '  - task',
    'scheduled_time: "10:00"',
    'title: Inbox digest',
    `ai_task: ${aiTask}`,
    'ai_task_host: claude',
    '---',
    '',
    '# inbox-digest',
    '',
    '## Prompt',
    '',
    '<!-- taskchute-ai-prompt:start -->',
    'Summarize the inbox',
    '<!-- taskchute-ai-prompt:end -->',
    '',
  ].join('\n');
}

describe('AI tasks (ai_task: true) under tco start / stop / list / show', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
    await box.write(AI_PATH, aiNote('true'));
  });
  afterEach(async () => {
    delete process.env.TCO_READONLY;
    await box.tearDown();
  });

  describe('start', () => {
    it('refuses an AI task with exit 1 and writes nothing', async () => {
      const before = await box.files();

      const run = await box.start(AI, at(DAY, '10:00:00'));

      expect(run.exitCode).toBe(1);
      expect(run.body).toEqual({ success: false, error: REFUSAL, code: 'ai_task', reason: 'ai-task', isAiTask: true });
      expect(await box.files()).toEqual(before);
      expect(box.exists(RUNNING)).toBe(false);
    });

    it('refuses it in human output too, on stderr', async () => {
      const out = await box.text(services => startCommand(services, AI, { json: false }, at(DAY, '10:00:00')));

      expect(out).toEqual({ stdout: '', stderr: `Error: ${REFUSAL}` });
    });

    it('refuses it even while its timer already runs, and leaves that timer as it is', async () => {
      await box.start(AI, at(DAY, '10:00:00'), undefined, undefined, true);
      const before = await box.files();

      const run = await box.start(AI, at(DAY, '10:05:00'));

      expect(run.exitCode).toBe(1);
      expect(run.body.reason).toBe('ai-task');
      expect(await box.files()).toEqual(before);
    });

    it('starts the timer with --timer-only as for any task, with timerOnly and the warning', async () => {
      const now = at(DAY, '10:00:00');

      const run = await box.start(AI, now, undefined, undefined, true);

      expect(run.exitCode).toBeUndefined();
      expect(run.body).toEqual({
        success: true,
        action: 'start',
        taskId: AI,
        title: 'Inbox digest',
        instanceId: `${AI}::${DAY}`,
        date: DAY,
        startTime: '10:00:00',
        slotKey: '8:00-12:00',
        alreadyRunning: false,
        timerOnly: true,
        warning: START_WARNING,
      });
      expect(await box.readJson(RUNNING)).toEqual([{
        date: DAY,
        taskTitle: 'inbox-digest',
        taskPath: AI_PATH,
        startTime: now.toISOString(),
        slotKey: '8:00-12:00',
        instanceId: `${AI}::${DAY}`,
        isRoutine: false,
        taskId: AI,
      }]);
    });

    it('prints the warning under the human line with --timer-only', async () => {
      const out = await box.text(services =>
        startCommand(services, AI, { json: false, timerOnly: true }, at(DAY, '10:00:00')));

      expect(out).toEqual({ stdout: `Started Inbox digest at 10:00\nWarning: ${START_WARNING}`, stderr: '' });
    });

    it.each([
      ['the string "true"', '"true"'],
      ['1', '1'],
      ['false', 'false'],
    ])('starts a note whose ai_task is %s as a human task, output unchanged', async (_label, value) => {
      await box.write(AI_PATH, aiNote(value));

      const run = await box.start(AI, at(DAY, '10:00:00'));

      expect(run.exitCode).toBeUndefined();
      expect(run.body).toEqual({
        success: true,
        action: 'start',
        taskId: AI,
        title: 'Inbox digest',
        instanceId: `${AI}::${DAY}`,
        date: DAY,
        startTime: '10:00:00',
        slotKey: '8:00-12:00',
        alreadyRunning: false,
      });
    });

    it.each([
      ['refuses the AI note listed on the day though a human copy is found first', 'false', 'true', 1],
      ['starts the human note listed on the day though an AI copy is found first', 'true', 'false', undefined],
    ])('judges the row it starts, not another note with the taskId: %s', async (_label, copy, listed, exitCode) => {
      // A copy of the note (as Obsidian makes one) keeps the taskId; it sorts first and is on another day.
      await box.write('TaskChute/Task/aaa-copy.md', aiNote(copy, '2026-02-20'));
      await box.write(AI_PATH, aiNote(listed));

      const run = await box.start(AI, at(DAY, '10:00:00'));

      expect(run.exitCode).toBe(exitCode);
      expect(box.exists(RUNNING)).toBe(exitCode === undefined);
    });

    it('refuses a running AI task whose note was renamed, as stop still sees it as one', async () => {
      await box.start(AI, at(DAY, '10:00:00'), undefined, undefined, true);
      await box.write('TaskChute/Task/inbox-digest-renamed.md', await box.readText(AI_PATH));
      await unlink(box.path(AI_PATH));

      const run = await box.start(AI, at(DAY, '10:05:00'));

      expect(run.exitCode).toBe(1);
      expect(run.body).toMatchObject({ reason: 'ai-task', isAiTask: true });
    });

    it('--timer-only on a running AI task reports alreadyRunning, without the timer-only warning', async () => {
      await box.start(AI, at(DAY, '10:00:00'), undefined, undefined, true);

      const run = await box.start(AI, at(DAY, '10:05:00'), undefined, undefined, true);

      expect(run.exitCode).toBeUndefined();
      expect(run.body).toMatchObject({ success: true, alreadyRunning: true, startTime: '10:00:00' });
      expect(run.body).not.toHaveProperty('warning');
      expect(run.body).not.toHaveProperty('timerOnly');
    });

    it('--timer-only on a human task changes nothing in its output', async () => {
      const run = await box.start(DAILY, at(DAY, '09:00:00'), undefined, undefined, true);

      expect(run.body).toEqual({
        success: true,
        action: 'start',
        taskId: DAILY,
        title: 'daily-task',
        instanceId: `${DAILY}::${DAY}`,
        date: DAY,
        startTime: '09:00:00',
        slotKey: '8:00-12:00',
        alreadyRunning: false,
      });
    });
  });

  describe('stop', () => {
    it('stops an AI task\'s timer as usual and warns that the AI run goes on', async () => {
      await box.start(AI, at(DAY, '10:00:00'), undefined, undefined, true);

      const run = await box.stop(AI, at(DAY, '10:30:00'));

      expect(run.exitCode).toBeUndefined();
      expect(run.body).toEqual({
        success: true,
        action: 'stop',
        taskId: AI,
        title: 'Inbox digest',
        instanceId: `${AI}::${DAY}`,
        date: DAY,
        startTime: '10:00:00',
        stopTime: '10:30:00',
        durationSec: 1800,
        actualMinutes: 30,
        executionComment: null,
        focusLevel: null,
        energyLevel: null,
        warning: STOP_WARNING,
      });
      expect(await box.readJson(RUNNING)).toEqual([]);
    });

    it('prints the warning as one more human line', async () => {
      await box.start(AI, at(DAY, '10:00:00'), undefined, undefined, true);

      const out = await box.text(services => stopCommand(services, AI, { json: false }, at(DAY, '10:30:00')));

      expect(out).toEqual({ stdout: `Stopped Inbox digest at 10:30 (30 min)\nWarning: ${STOP_WARNING}`, stderr: '' });
    });

    it('still warns when the AI note was renamed after its timer started', async () => {
      await box.start(AI, at(DAY, '10:00:00'), undefined, undefined, true);
      await box.write('TaskChute/Task/inbox-digest-renamed.md', await box.readText(AI_PATH));
      await unlink(box.path(AI_PATH));

      const run = await box.stop(AI, at(DAY, '10:30:00'));

      expect(run.exitCode).toBeUndefined();
      expect(run.body).toMatchObject({ success: true, warning: STOP_WARNING });
    });

    it('still warns for a renamed AI note whose record carries an empty taskId', async () => {
      await box.start(AI, at(DAY, '10:00:00'), undefined, undefined, true);
      const [record] = await box.readJson<Array<Record<string, unknown>>>(RUNNING);
      await box.writeJson(RUNNING, [{ ...record, taskId: '' }]);
      await box.write('TaskChute/Task/inbox-digest-renamed.md', await box.readText(AI_PATH));
      await unlink(box.path(AI_PATH));

      const run = await box.stop(AI, at(DAY, '10:30:00'));

      expect(run.exitCode).toBeUndefined();
      expect(run.body).toMatchObject({ success: true, warning: STOP_WARNING });
    });

    it('stops a timer whose note is gone and whose record has a taskId tco would not accept', async () => {
      await box.start(AI, at(DAY, '10:00:00'), undefined, undefined, true);
      const [record] = await box.readJson<Array<Record<string, unknown>>>(RUNNING);
      await box.writeJson(RUNNING, [{ ...record, taskId: 'not a task id' }]);
      await unlink(box.path(AI_PATH));

      const run = await box.stop(AI, at(DAY, '10:30:00'));

      expect(run.exitCode).toBeUndefined();
      expect(run.body).toMatchObject({ success: true, title: 'inbox-digest', actualMinutes: 30 });
      expect(run.body).not.toHaveProperty('warning');
    });

    itWithPosixPermissions('stops a timer whose note is gone even when the task folder cannot be read through', async () => {
      await box.start(AI, at(DAY, '10:00:00'), undefined, undefined, true);
      await unlink(box.path(AI_PATH));
      await box.write('TaskChute/Task/locked/other.md', aiNote('false'));
      await chmod(box.path('TaskChute/Task/locked'), 0o000);
      try {
        const run = await box.stop(AI, at(DAY, '10:30:00'));

        expect(run.exitCode).toBeUndefined();
        expect(run.body).toMatchObject({ success: true, actualMinutes: 30 });
      } finally {
        await chmod(box.path('TaskChute/Task/locked'), 0o755);
      }
    });

    it('gives a human task no warning', async () => {
      await box.start(DAILY, at(DAY, '09:00:00'));

      const run = await box.stop(DAILY, at(DAY, '09:30:00'));
      const human = await box.text(services => stopCommand(services, DAILY, { json: false }, at(DAY, '09:30:00')));

      expect(run.body).not.toHaveProperty('warning');
      expect(human.stdout).not.toContain('Warning');
    });
  });

  describe('list and show', () => {
    it('mark each row with isAiTask, and only an ai_task: true note as one', async () => {
      const rows = await box.list(DAY);

      expect(rows.map(row => [row.taskId, row.isAiTask])).toEqual(expect.arrayContaining([[AI, true], [DAILY, false]]));
      expect(rows.filter(row => row.isAiTask === true)).toHaveLength(1);
    });

    it('a string "true" is not an AI task in list', async () => {
      await box.write(AI_PATH, aiNote('"true"'));

      const rows = await box.list(DAY);

      expect(rows.find(row => row.taskId === AI)?.isAiTask).toBe(false);
    });

    it('human list puts 🤖 before an AI task\'s name only', async () => {
      const { stdout } = await box.text(services => listCommand(services, DAY, { json: false }));

      const lines = stdout.split('\n');
      expect(lines.filter(line => line.includes('🤖'))).toEqual([expect.stringContaining('🤖Inbox digest')]);
      expect(lines.find(line => line.includes(DAILY))).toContain(' daily-task');
    });

    it('show --json has isAiTask, on the task and on its rows', async () => {
      const ai = await box.show(AI, at(DAY, '12:00:00'));
      const human = await box.show(DAILY, at(DAY, '12:00:00'));

      expect(ai.body.isAiTask).toBe(true);
      expect((ai.body.instances as Array<Record<string, unknown>>)[0].isAiTask).toBe(true);
      expect(human.body.isAiTask).toBe(false);
    });

    it('show without --json still works for an AI task', async () => {
      const { stdout } = await box.text(services => showCommand(services, AI, { json: false }, at(DAY, '12:00:00')));

      expect(stdout.split('\n')[0]).toBe('Inbox digest');
    });
  });

  describe('under --dry-run and TCO_READONLY', () => {
    beforeEach(() => {
      jest.useFakeTimers({
        now: at(DAY, '12:00:00'),
        doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
      });
    });
    afterEach(() => {
      jest.useRealTimers();
    });

    async function tco(args: string[]): Promise<{ exitCode: number | undefined; body: Record<string, unknown> }> {
      const log = jest.mocked(console.log);
      const exit = jest.mocked(process.exit);
      log.mockClear();
      exit.mockClear();
      await runCli(['node', 'tco', ...args, '--vault', box.vault, '--json']);
      const printed = log.mock.calls.at(-1)?.[0] as string;
      return { exitCode: (exit.mock.calls[0] as [number] | undefined)?.[0], body: JSON.parse(printed) as Record<string, unknown> };
    }

    it.each([
      ['--dry-run', ['start', AI, '--dry-run'], {}],
      ['TCO_READONLY=1', ['start', AI], { TCO_READONLY: '1' }],
    ])('start is refused the same way under %s, writing nothing', async (_label, args, env) => {
      Object.assign(process.env, env);
      const before = await box.files();

      const run = await tco(args);

      expect(run.exitCode).toBe(1);
      expect(run.body).toEqual({ success: false, error: REFUSAL, code: 'ai_task', reason: 'ai-task', isAiTask: true });
      expect(await box.files()).toEqual(before);
    });

    it('start --timer-only --dry-run plans the timer, with timerOnly and the warning', async () => {
      const run = await tco(['start', AI, '--timer-only', '--dry-run']);

      expect(run.exitCode).toBeUndefined();
      expect(run.body).toMatchObject({ success: true, dryRun: true, timerOnly: true, warning: START_WARNING });
      expect(box.exists(RUNNING)).toBe(false);
    });

    it('stop --dry-run gives the same warning', async () => {
      expect((await tco(['start', AI, '--timer-only'])).body.success).toBe(true);

      const run = await tco(['stop', AI, '--dry-run']);

      expect(run.exitCode).toBeUndefined();
      expect(run.body).toMatchObject({ success: true, dryRun: true, warning: STOP_WARNING });
      expect(await box.readJson<unknown[]>(RUNNING)).toHaveLength(1);
    });

    it('list under TCO_READONLY=1 still marks the AI task', async () => {
      process.env.TCO_READONLY = '1';

      const run = await tco(['list']);

      const rows = run.body.tasks as Array<Record<string, unknown>>;
      expect(rows.find(row => row.taskId === AI)?.isAiTask).toBe(true);
    });
  });
});
