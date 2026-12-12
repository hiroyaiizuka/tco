import { runCli } from '../../src/cli';
import { aiScheduleCommand } from '../../src/commands/aiSchedule';
import { ExecutionSandbox, at } from './execution-sandbox';

const AI = 'tc-task-ai-001';
const AI_PATH = 'TaskChute/Task/inbox-digest.md';
const DAY = '2026-02-26'; // a Thursday
const NOTE = 'If Obsidian is open and Pro is enabled, the plugin starts it within 60 seconds, once a day. tco does not start it.';
const ROUTINE_WARNING = 'This time becomes the routine\'s time on every day it is due, not only today.';
const ROUTINE = ['isRoutine: true', 'routine_type: "daily"', 'routine_start: "2026-01-01"', 'target_date: "2026-01-01"', 'scheduled_time: "08:00"'];

/**
 * An AI task note as the plugin and a person leave it: an unquoted date, a comment,
 * a block sequence, a blank line, and the AI keys of the plugin's add-task modal.
 */
function aiNote(frontmatter: string[] = ['target_date: 2026-02-20', 'scheduled_time: "08:00"']): string {
  return [
    '---',
    `taskId: "${AI}"`,
    '# a comment the plugin keeps',
    ...frontmatter,
    'tags:',
    '  - task',
    '',
    'title: Inbox digest',
    'ai_task: true',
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

describe('tco ai schedule', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
  });
  afterEach(async () => {
    delete process.env.TCO_READONLY;
    await box.tearDown();
  });

  async function refused(taskId: string, error: string, code: string, now = at(DAY, '09:30:00'), time?: string): Promise<void> {
    const before = await box.files();

    const run = await box.aiSchedule(taskId, now, time);

    expect(run.exitCode).toBe(1);
    expect(run.body).toEqual({ success: false, error, code });
    expect(await box.files()).toEqual(before);
  }

  describe('writes the note', () => {
    it('sets scheduled_time and moves target_date to today, line by line, leaving every other line as written', async () => {
      await box.write(AI_PATH, aiNote());

      const run = await box.aiSchedule(AI, at(DAY, '09:30:00'), '10:15');

      expect(run.exitCode).toBeUndefined();
      expect(run.body).toEqual({
        success: true, action: 'ai-schedule', taskId: AI, date: DAY, scheduledTime: '10:15', changed: true, note: NOTE,
      });
      expect(await box.readText(AI_PATH)).toBe(aiNote(['target_date: \'2026-02-26\'', 'scheduled_time: \'10:15\'']));
    });

    it('adds the keys after the last line when the note has neither, and the task joins today\'s list', async () => {
      await box.write(AI_PATH, aiNote([]));

      await box.aiSchedule(AI, at(DAY, '09:30:00'), '10:15');

      const text = await box.readText(AI_PATH);
      expect(text).toBe(aiNote([]).replace('ai_task_host: claude\n', 'ai_task_host: claude\nscheduled_time: \'10:15\'\ntarget_date: \'2026-02-26\'\n'));
      const row = (await box.list(DAY)).find(task => task.taskId === AI);
      expect(row).toMatchObject({ state: 'idle', scheduledTime: '10:15', isAiTask: true });
    });

    it('without --at takes the current minute (seconds dropped)', async () => {
      await box.write(AI_PATH, aiNote());

      const run = await box.aiSchedule(AI, at(DAY, '09:07:59'));

      expect(run.body.scheduledTime).toBe('09:07');
      expect(await box.readText(AI_PATH)).toContain('scheduled_time: \'09:07\'\n');
    });

    it('writes --at as HH:mm (9:05 is 09:05)', async () => {
      await box.write(AI_PATH, aiNote());

      const run = await box.aiSchedule(AI, at(DAY, '08:00:00'), '9:05');

      expect(run.body.scheduledTime).toBe('09:05');
    });

    it('is idempotent: the same time again rewrites nothing and says changed: false', async () => {
      await box.write(AI_PATH, aiNote());
      await box.aiSchedule(AI, at(DAY, '09:30:00'), '10:15');
      const before = await box.files();

      const run = await box.aiSchedule(AI, at(DAY, '09:45:00'), '10:15');

      expect(run.exitCode).toBeUndefined();
      expect(run.body).toMatchObject({ success: true, scheduledTime: '10:15', changed: false });
      expect(await box.files()).toEqual(before);
    });

    it('on a routine with --at, writes only scheduled_time (target_date stays) and warns the time holds on every due day', async () => {
      await box.write(AI_PATH, aiNote(ROUTINE));

      const run = await box.aiSchedule(AI, at(DAY, '09:30:00'), '10:15');

      expect(run.exitCode).toBeUndefined();
      expect(run.body).toEqual({
        success: true, action: 'ai-schedule', taskId: AI, date: DAY, scheduledTime: '10:15', changed: true, note: NOTE, warning: ROUTINE_WARNING,
      });
      expect(await box.readText(AI_PATH)).toBe(aiNote(ROUTINE.map(line => (line.startsWith('scheduled_time') ? 'scheduled_time: \'10:15\'' : line))));
      const human = await box.text(services => aiScheduleCommand(services, AI, { json: false, at: '10:20' }, at(DAY, '09:30:00')));
      expect(human.stdout).toBe(`Scheduled Inbox digest for today (${DAY}) at 10:20.\nWarning: ${ROUTINE_WARNING}\n${NOTE}`);
    });

    it('has no warning for a task that is not a routine', async () => {
      await box.write(AI_PATH, aiNote());

      const run = await box.aiSchedule(AI, at(DAY, '09:30:00'), '10:15');

      expect(run.body).not.toHaveProperty('warning');
    });

    it('writes nothing to the day state, the running timers or the logs', async () => {
      await box.write(AI_PATH, aiNote());
      const before = await box.files();

      await box.aiSchedule(AI, at(DAY, '09:30:00'), '10:15');

      const after = await box.files();
      const changed = [...after.keys()].filter(key => after.get(key)?.content !== before.get(key)?.content);
      expect(changed).toEqual([`vault/${AI_PATH}`]);
    });

    it('says the time and the one line in human output', async () => {
      await box.write(AI_PATH, aiNote());

      const first = await box.text(services => aiScheduleCommand(services, AI, { json: false, at: '10:15' }, at(DAY, '09:30:00')));
      const again = await box.text(services => aiScheduleCommand(services, AI, { json: false, at: '10:15' }, at(DAY, '09:30:00')));

      expect(first).toEqual({ stdout: `Scheduled Inbox digest for today (${DAY}) at 10:15.\n${NOTE}`, stderr: '' });
      expect(again.stdout).toBe(`Inbox digest is already scheduled for today (${DAY}) at 10:15.\n${NOTE}`);
    });
  });

  describe('refuses, writing nothing', () => {
    it('a task that is not an AI task', async () => {
      await refused('tc-task-daily-001', 'daily-task is not an AI task.', 'ai_task');
    });

    it('a note whose ai_task is the string "true" (a human task to the plugin)', async () => {
      await box.write(AI_PATH, aiNote().replace('ai_task: true', 'ai_task: "true"'));

      await refused(AI, 'Inbox digest is not an AI task.', 'ai_task');
    });

    it('an AI task linked to a human task (obsidian_sync enabled)', async () => {
      await box.write(AI_PATH, aiNote(['obsidian_sync:', '  enabled: true', '  taskTitle: Write', '  matchType: exact']));

      await refused(AI, 'Inbox digest is linked to a human task (obsidian_sync); the plugin starts it when that task starts, not by schedule.', 'conflict');
    });

    it('but schedules one whose link is turned off', async () => {
      await box.write(AI_PATH, aiNote(['obsidian_sync:', '  enabled: false', '  taskTitle: Write', '  matchType: exact']));

      const run = await box.aiSchedule(AI, at(DAY, '09:30:00'), '10:15');

      expect(run.body).toMatchObject({ success: true, changed: true });
    });

    it('a task that is running today', async () => {
      await box.write(AI_PATH, aiNote([`target_date: ${DAY}`]));
      await box.start(AI, at(DAY, '09:00:00'), undefined, undefined, true);

      await refused(AI, 'Inbox digest already has a run today; the plugin starts a scheduled AI task once a day.', 'conflict');
    });

    it('a task that is done today', async () => {
      await box.write(AI_PATH, aiNote([`target_date: ${DAY}`]));
      await box.start(AI, at(DAY, '09:00:00'), undefined, undefined, true);
      await box.stop(AI, at(DAY, '09:10:00'));

      await refused(AI, 'Inbox digest already has a run today; the plugin starts a scheduled AI task once a day.', 'conflict', at(DAY, '09:30:00'));
    });

    it('a routine without --at: its time would change on every day it is due', async () => {
      await box.write(AI_PATH, aiNote(ROUTINE));

      await refused(AI, 'Inbox digest is a routine; pass --at HH:mm because the time becomes the routine\'s daily time, not just today\'s.', 'invalid_argument');
    });

    it('a routine that is not due today, or a disabled one', async () => {
      await box.write(AI_PATH, aiNote(['isRoutine: true', 'routine_type: "weekly"', 'routine_weekday: 4', 'routine_start: "2026-01-01"']));
      await refused(AI, 'Inbox digest is a routine that is not due today.', 'conflict', at('2026-02-25', '09:30:00'));

      await box.write(AI_PATH, aiNote(['isRoutine: true', 'routine_type: "daily"', 'routine_enabled: false', `target_date: ${DAY}`]));
      await refused(AI, 'Inbox digest is a routine that is not due today.', 'conflict');
    });

    it('a task taken off today\'s list (the plugin counts it as run)', async () => {
      await box.write(AI_PATH, aiNote([`target_date: ${DAY}`]));
      await box.delete(AI, DAY);

      await refused(AI, 'Inbox digest was deleted or hidden from today\'s list, so the plugin counts it as run today. ' +
      `\`tco restore ${AI}\` brings back one deleted for the day (not a permanent deletion).`, 'conflict');
    });

    it.each(['25:00', '10:60', '1015', 'now', ''])('--at %j', async time => {
      await box.write(AI_PATH, aiNote());

      await refused(AI, `Invalid time format: "${time}". Use HH:mm (0-23 hours, 0-59 minutes).`, 'invalid_argument', at(DAY, '09:30:00'), time);
    });

    it('a taskId that is not there', async () => {
      await refused('tc-task-nope', 'Task not found: tc-task-nope', 'not_found');
    });
  });

  describe('through the CLI', () => {
    async function tco(args: string[]): Promise<{ exitCode: number | undefined; body: Record<string, unknown> }> {
      const log = jest.mocked(console.log);
      const exit = jest.mocked(process.exit);
      log.mockClear();
      exit.mockClear();
      await runCli(['node', 'tco', ...args, '--vault', box.vault, '--json']);
      const printed = log.mock.calls.at(-1)?.[0] as string;
      return { exitCode: (exit.mock.calls[0] as [number] | undefined)?.[0], body: JSON.parse(printed) as Record<string, unknown> };
    }

    beforeEach(async () => {
      await box.write(AI_PATH, aiNote());
    });

    it('--dry-run reports the same output with the note as its one planned write', async () => {
      const before = await box.files();

      const run = await tco(['ai', 'schedule', AI, '--at', '10:15', '--dry-run']);

      expect(run.exitCode).toBeUndefined();
      expect(run.body).toMatchObject({ success: true, action: 'ai-schedule', scheduledTime: '10:15', changed: true, note: NOTE, dryRun: true });
      expect(run.body.plannedWrites).toEqual([{ op: 'write', path: box.path(AI_PATH), bytes: expect.any(Number) }]);
      expect(await box.files()).toEqual(before);
    });

    it('TCO_READONLY=1 refuses with exit 1', async () => {
      process.env.TCO_READONLY = '1';
      const before = await box.files();

      const run = await tco(['ai', 'schedule', AI, '--at', '10:15']);

      expect(run.exitCode).toBe(1);
      expect(run.body).toMatchObject({ success: false, error: 'TCO_READONLY is set; refusing to write' });
      expect(await box.files()).toEqual(before);
    });
  });
});
