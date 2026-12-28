import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runCli } from '../../src/cli';
import { PlannedVaultService } from '../../src/services/PlannedVaultService';
import type { VaultService } from '../../src/services/VaultService';
import { ExecutionSandbox, at } from './execution-sandbox';
import { showCommand } from '../../src/commands/show';
import { stopCommand } from '../../src/commands/stop';
import { commentCommand } from '../../src/commands/comment';
import { resetCommand } from '../../src/commands/reset';
import { editCommand } from '../../src/commands/edit';
import { contextCommand } from '../../src/commands/context';
import { restoreCommand } from '../../src/commands/restore';
import { deleteCommand } from '../../src/commands/delete';
import { moveCommand } from '../../src/commands/move';
import { routinizeCommand } from '../../src/commands/routinize';
import { remindCommand } from '../../src/commands/remind';
import { duplicateCommand } from '../../src/commands/duplicate';
import { reviewCommand } from '../../src/commands/review';
import { startCommand } from '../../src/commands/start';
import { aiScheduleCommand } from '../../src/commands/aiSchedule';
import { aiLinkCommand } from '../../src/commands/aiLink';
import { aiUnlinkCommand } from '../../src/commands/aiUnlink';
import { aiLogsCommand } from '../../src/commands/aiLogs';

const DAY = '2026-02-26';
const PREV_DAY = '2026-02-25';
const DAILY = 'tc-task-daily-001';
const RUNNING = 'TaskChute/Log/running-task.json';
const SETTINGS = '.obsidian/plugins/taskchute-plus/data.json';

interface JsonRun {
  exitCode: number | undefined;
  body: Record<string, unknown>;
}

describe('task selectors (running, title:) and error codes (LEV-475)', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
  });

  afterEach(async () => {
    delete process.env.TCO_READONLY;
    await box.tearDown();
  });

  async function runJson(fn: (services: Awaited<ReturnType<typeof box.services>>) => Promise<void>): Promise<JsonRun> {
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);
    log.mockClear();
    exit.mockClear();
    await fn(await box.services());
    const printed = log.mock.calls.at(-1)?.[0] as string;
    return {
      exitCode: (exit.mock.calls[0] as [number] | undefined)?.[0],
      body: JSON.parse(printed) as Record<string, unknown>,
    };
  }

  async function cli(...args: string[]): Promise<JsonRun> {
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);
    log.mockClear();
    exit.mockClear();
    await runCli(['node', 'tco', ...args, '--vault', box.vault, '--json']);
    const printed = log.mock.calls.at(-1)?.[0] as string;
    return {
      exitCode: (exit.mock.calls[0] as [number] | undefined)?.[0],
      body: JSON.parse(printed) as Record<string, unknown>,
    };
  }

  describe('running selector', () => {
    it('resolves a single running task for show, edit, context, comment, and stop', async () => {
      await box.start(DAILY, at(DAY, '09:00:00'));

      const shown = await runJson(s => showCommand(s, 'running', { json: true, date: DAY }, at(DAY, '09:05:00')));
      expect(shown.exitCode).toBeUndefined();
      expect(shown.body).toMatchObject({ success: true, taskId: DAILY });

      const edited = await runJson(s => editCommand(s, 'running', { json: true, estimate: '45' }, async () => '', at(DAY, '09:06:00')));
      expect(edited.exitCode).toBeUndefined();
      expect(edited.body).toMatchObject({ success: true, taskId: DAILY, changed: ['estimatedMinutes'] });

      const ctx = await runJson(s => contextCommand(s, 'running', { json: true }, at(DAY, '09:07:00')));
      expect(ctx.exitCode).toBeUndefined();
      expect(ctx.body).toMatchObject({ success: true, task: expect.objectContaining({ taskId: DAILY }) });

      const commented = await runJson(s => commentCommand(s, 'running', ['making', 'progress'], { json: true }, at(DAY, '09:10:00')));
      expect(commented.exitCode).toBeUndefined();
      expect(commented.body).toMatchObject({ success: true, taskId: DAILY, comment: expect.objectContaining({ text: 'making progress' }) });

      const stopped = await runJson(s => stopCommand(s, 'running', { json: true }, at(DAY, '09:30:00')));
      expect(stopped.exitCode).toBeUndefined();
      expect(stopped.body).toMatchObject({ success: true, taskId: DAILY, actualMinutes: 30 });
    });

    it('stops, comments on, and resets a lone running duplicate row without requiring --instance', async () => {
      const dup = await box.duplicate(DAILY, at(DAY, '09:00:00'));
      const dupId = dup.body.instanceId as string;
      await box.start(DAILY, at(DAY, '09:05:00'), DAY, dupId);

      const commented = await runJson(s => commentCommand(s, 'running', ['on', 'dup'], { json: true }, at(DAY, '09:10:00')));
      expect(commented.exitCode).toBeUndefined();
      expect(commented.body).toMatchObject({ success: true, taskId: DAILY, instanceId: dupId });

      const stopped = await runJson(s => stopCommand(s, 'running', { json: true }, at(DAY, '09:20:00')));
      expect(stopped.exitCode).toBeUndefined();
      expect(stopped.body).toMatchObject({ success: true, taskId: DAILY, instanceId: dupId, actualMinutes: 15 });

      // Start another duplicate and reset it with `reset running`
      const dup2 = await box.duplicate(DAILY, at(DAY, '10:00:00'));
      const dup2Id = dup2.body.instanceId as string;
      await box.start(DAILY, at(DAY, '10:05:00'), DAY, dup2Id);
      const reset = await runJson(s => resetCommand(s, 'running', { json: true }, at(DAY, '10:10:00')));
      expect(reset.exitCode).toBeUndefined();
      expect(reset.body).toMatchObject({ success: true, taskId: DAILY, instanceId: dup2Id, was: 'running' });
    });

    it('stops a cross-day running timer started yesterday without requiring --date', async () => {
      await box.writeJson(RUNNING, [{
        date: PREV_DAY,
        taskTitle: 'daily-task',
        taskPath: 'TaskChute/Task/daily-task.md',
        startTime: at(PREV_DAY, '23:50:00').toISOString(),
        slotKey: '16:00-0:00',
        instanceId: `${DAILY}::${PREV_DAY}`,
        isRoutine: false,
        taskId: DAILY,
      }]);

      const stopped = await runJson(s => stopCommand(s, 'running', { json: true }, at(DAY, '00:10:00')));
      expect(stopped.exitCode).toBeUndefined();
      expect(stopped.body).toMatchObject({ success: true, taskId: DAILY, date: PREV_DAY, actualMinutes: 20 });
    });

    it('returns not_found when no task is running', async () => {
      const res = await runJson(s => stopCommand(s, 'running', { json: true }, at(DAY, '10:00:00')));
      expect(res.exitCode).toBe(1);
      expect(res.body).toEqual({
        success: false,
        error: 'No task is currently running.',
        code: 'not_found',
      });

      const scoped = await runJson(s => stopCommand(s, 'running', { json: true, date: DAY }, at(DAY, '10:00:00')));
      expect(scoped.exitCode).toBe(1);
      expect(scoped.body).toEqual({
        success: false,
        error: `No task is running on ${DAY}.`,
        code: 'not_found',
      });
    });

    it('returns ambiguous with candidates when 2 different tasks are running', async () => {
      await box.write('TaskChute/Task/second-task.md', `---\ntarget_date: ${DAY}\ntaskId: tc-task-second-001\ntags:\n  - task\n---\n`);
      await box.start(DAILY, at(DAY, '09:00:00'));
      await box.start('tc-task-second-001', at(DAY, '09:05:00'));

      const stopped = await runJson(s => stopCommand(s, 'running', { json: true }, at(DAY, '09:10:00')));
      expect(stopped.exitCode).toBe(1);
      expect(stopped.body).toEqual({
        success: false,
        error: expect.stringContaining('tc-task-daily-001'),
        code: 'ambiguous',
        candidates: [
          expect.objectContaining({ taskId: DAILY, title: 'daily-task', date: DAY }),
          expect.objectContaining({ taskId: 'tc-task-second-001', title: 'second-task', date: DAY }),
        ],
      });
      expect(stopped.body.error).toContain('tc-task-second-001');
    });

    it('treats 2 running timers of the same task as ambiguous for stop/comment/reset, but unique for show/edit', async () => {
      const dup = await box.duplicate(DAILY, at(DAY, '09:00:00'));
      const dupId = dup.body.instanceId as string;
      await box.start(DAILY, at(DAY, '09:05:00'));
      await box.start(DAILY, at(DAY, '09:06:00'), DAY, dupId);

      // Row-level commands fail with ambiguous + candidates containing instanceId
      const stopped = await runJson(s => stopCommand(s, 'running', { json: true }, at(DAY, '09:10:00')));
      expect(stopped.exitCode).toBe(1);
      expect(stopped.body).toMatchObject({
        success: false,
        code: 'ambiguous',
        candidates: [
          expect.objectContaining({ taskId: DAILY, instanceId: `${DAILY}::${DAY}` }),
          expect.objectContaining({ taskId: DAILY, instanceId: dupId }),
        ],
      });
      expect(stopped.body.error).toContain(dupId);

      // Task-level command resolves uniquely to the single taskId
      const shown = await runJson(s => showCommand(s, 'running', { json: true, date: DAY }, at(DAY, '09:10:00')));
      expect(shown.exitCode).toBeUndefined();
      expect(shown.body).toMatchObject({ success: true, taskId: DAILY });

      // Explicit --instance disambiguates stop running
      const disambiguated = await runJson(s => stopCommand(s, 'running', { json: true, instance: dupId }, at(DAY, '09:15:00')));
      expect(disambiguated.exitCode).toBeUndefined();
      expect(disambiguated.body).toMatchObject({ success: true, taskId: DAILY, instanceId: dupId });
    });
  });

  describe('title:<display name> selector', () => {
    it('resolves by today board row and works across commands including duplicate rows of the same task', async () => {
      // Duplicate the task so today has 2 rows sharing the same taskId
      await box.duplicate(DAILY, at(DAY, '08:00:00'));

      const shown = await runJson(s => showCommand(s, 'title:daily-task', { json: true, date: DAY }, at(DAY, '09:00:00')));
      expect(shown.exitCode).toBeUndefined();
      expect(shown.body).toMatchObject({ success: true, taskId: DAILY });

      const reminded = await runJson(s => remindCommand(s, 'title:daily-task', { json: true, time: '08:50', clear: false }, at(DAY, '09:00:00')));
      expect(reminded.exitCode).toBeUndefined();
      expect(reminded.body).toMatchObject({ success: true, taskId: DAILY, reminderTime: '08:50' });

      const moved = await runJson(s => moveCommand(s, 'title:daily-task', { json: true, from: DAY, slot: '12:00-16:00' }, at(DAY, '09:00:00')));
      expect(moved.exitCode).toBeUndefined();
      expect(moved.body).toMatchObject({ success: true, taskId: DAILY });

      const started = await runJson(s => startCommand(s, 'title:daily-task', { json: true, date: DAY }, at(DAY, '09:00:00')));
      expect(started.exitCode).toBeUndefined();
      expect(started.body).toMatchObject({ success: true, taskId: DAILY });

      const stopped = await runJson(s => stopCommand(s, 'title:daily-task', { json: true, date: DAY }, at(DAY, '09:20:00')));
      expect(stopped.exitCode).toBeUndefined();
      expect(stopped.body).toMatchObject({ success: true, taskId: DAILY });

      const reviewed = await runJson(s => reviewCommand(s, 'title:daily-task', { json: true, date: DAY, focus: '4' }, at(DAY, '09:25:00')));
      expect(reviewed.exitCode).toBeUndefined();
      expect(reviewed.body).toMatchObject({ success: true, taskId: DAILY, focusLevel: 4 });

      const duplicated = await runJson(s => duplicateCommand(s, 'title:daily-task', { json: true, date: DAY }, at(DAY, '09:30:00')));
      expect(duplicated.exitCode).toBeUndefined();
      expect(duplicated.body).toMatchObject({ success: true, taskId: DAILY });

      const routinized = await runJson(s => routinizeCommand(s, 'title:daily-task', { json: true, type: 'daily', interval: 1 }, at(DAY, '09:40:00')));
      expect(routinized.exitCode).toBeUndefined();
      expect(routinized.body).toMatchObject({ success: true, taskId: DAILY });
    });

    it('resolves by updated frontmatter title and falls back to all task notes for deleted/other-day tasks', async () => {
      // Rename display title via frontmatter
      await runJson(s => editCommand(s, DAILY, { json: true, title: '朝の準備' }, async () => '', at(DAY, '09:00:00')));

      // Old filename no longer matches; new frontmatter title matches
      const oldTitle = await runJson(s => showCommand(s, 'title:daily-task', { json: true, date: DAY }, at(DAY, '09:01:00')));
      expect(oldTitle.exitCode).toBe(1);
      expect(oldTitle.body).toEqual({ success: false, error: 'Task not found with title: "daily-task"', code: 'not_found' });

      const newTitle = await runJson(s => showCommand(s, 'title:朝の準備', { json: true, date: DAY }, at(DAY, '09:02:00')));
      expect(newTitle.exitCode).toBeUndefined();
      expect(newTitle.body).toMatchObject({ success: true, taskId: DAILY, title: '朝の準備' });

      // Delete from today, then restore via title: (Stage 2 fallback over day.tasks)
      const deleted = await runJson(s => deleteCommand(s, 'title:朝の準備', { json: true, permanent: false, date: DAY }, at(DAY, '09:03:00')));
      expect(deleted.exitCode).toBeUndefined();
      expect(deleted.body).toMatchObject({ success: true, taskId: DAILY });

      const restored = await runJson(s => restoreCommand(s, 'title:朝の準備', { json: true, date: DAY }, at(DAY, '09:04:00')));
      expect(restored.exitCode).toBeUndefined();
      expect(restored.body).toMatchObject({ success: true, taskId: DAILY, restored: { deletedInstances: 1, hiddenRoutines: 0 } });

      // Other-day task edited via title: (Stage 2 fallback)
      await box.write('TaskChute/Task/future-note.md', '---\ntarget_date: 2026-03-10\ntaskId: tc-task-future-001\ntags:\n  - task\n---\n');
      const editedFuture = await runJson(s => editCommand(s, 'title:future-note', { json: true, estimate: '30' }, async () => '', at(DAY, '09:05:00')));
      expect(editedFuture.exitCode).toBeUndefined();
      expect(editedFuture.body).toMatchObject({ success: true, taskId: 'tc-task-future-001' });
    });

    it('returns ambiguous with candidates when two distinct tasks share a title (Stage 1 and Stage 2)', async () => {
      // Stage 1: two tasks with same title on today's board
      await box.write('TaskChute/Task/twin-a.md', `---\ntarget_date: ${DAY}\ntaskId: tc-task-twin-a\ntitle: 双子タスク\ntags:\n  - task\n---\n`);
      await box.write('TaskChute/Task/twin-b.md', `---\ntarget_date: ${DAY}\ntaskId: tc-task-twin-b\ntitle: 双子タスク\ntags:\n  - task\n---\n`);

      const stage1 = await runJson(s => showCommand(s, 'title:双子タスク', { json: true, date: DAY }, at(DAY, '09:00:00')));
      expect(stage1.exitCode).toBe(1);
      expect(stage1.body).toEqual({
        success: false,
        error: expect.stringContaining('tc-task-twin-a'),
        code: 'ambiguous',
        candidates: [
          { taskId: 'tc-task-twin-a', title: '双子タスク', filePath: 'TaskChute/Task/twin-a.md' },
          { taskId: 'tc-task-twin-b', title: '双子タスク', filePath: 'TaskChute/Task/twin-b.md' },
        ],
      });

      // Stage 2: neither on today's board, both in all task notes
      await box.write('TaskChute/Task/off-a.md', '---\ntarget_date: 2026-03-15\ntaskId: tc-task-off-a\ntitle: 別日双子\ntags:\n  - task\n---\n');
      await box.write('TaskChute/Task/off-b.md', '---\ntarget_date: 2026-03-16\ntaskId: tc-task-off-b\ntitle: 別日双子\ntags:\n  - task\n---\n');

      const stage2 = await runJson(s => showCommand(s, 'title:別日双子', { json: true, date: DAY }, at(DAY, '09:00:00')));
      expect(stage2.exitCode).toBe(1);
      expect(stage2.body).toEqual({
        success: false,
        error: expect.stringContaining('tc-task-off-a'),
        code: 'ambiguous',
        candidates: [
          { taskId: 'tc-task-off-a', title: '別日双子', filePath: 'TaskChute/Task/off-a.md' },
          { taskId: 'tc-task-off-b', title: '別日双子', filePath: 'TaskChute/Task/off-b.md' },
        ],
      });
    });

    it('returns ambiguous when a task of another day has the title too, though one is on the board of the day', async () => {
      await box.write('TaskChute/Task/today-one.md', `---\ntarget_date: ${DAY}\ntaskId: tc-task-today-one\ntitle: 共通名\ntags:\n  - task\n---\n`);
      await box.write('TaskChute/Task/other-one.md', '---\ntarget_date: 2026-03-20\ntaskId: tc-task-other-one\ntitle: 共通名\ntags:\n  - task\n---\n');

      const res = await runJson(s => showCommand(s, 'title:共通名', { json: true, date: DAY }, at(DAY, '09:00:00')));
      expect(res.exitCode).toBe(1);
      expect(res.body).toEqual({
        success: false,
        error: 'Multiple tasks match title "共通名": ' +
          '"共通名" (tc-task-today-one, TaskChute/Task/today-one.md, planned for 2026-02-26), ' +
          '"共通名" (tc-task-other-one, TaskChute/Task/other-one.md, planned for 2026-03-20). Specify a taskId.',
        code: 'ambiguous',
        candidates: [
          { taskId: 'tc-task-today-one', title: '共通名', filePath: 'TaskChute/Task/today-one.md' },
          { taskId: 'tc-task-other-one', title: '共通名', filePath: 'TaskChute/Task/other-one.md' },
        ],
      });
    });

    it('works with ai schedule, ai link, ai unlink, and ai logs --task', async () => {
      await box.write('TaskChute/Task/ai-sel.md', [
        '---',
        `target_date: ${DAY}`,
        'taskId: tc-task-ai-sel',
        'title: AI要約',
        'tags:',
        '  - task',
        'ai_task: true',
        'ai_task_host: claude',
        '---',
        '',
      ].join('\n'));

      const sched = await runJson(s => aiScheduleCommand(s, 'title:AI要約', { json: true, at: '14:00' }, at(DAY, '09:00:00')));
      expect(sched.exitCode).toBeUndefined();
      expect(sched.body).toMatchObject({ success: true, taskId: 'tc-task-ai-sel', scheduledTime: '14:00' });

      const linked = await runJson(s => aiLinkCommand(s, 'title:AI要約', { json: true, to: 'daily-task' }, at(DAY, '09:00:00')));
      expect(linked.exitCode).toBeUndefined();
      expect(linked.body).toMatchObject({ success: true, taskId: 'tc-task-ai-sel' });

      const unlinked = await runJson(s => aiUnlinkCommand(s, 'title:AI要約', { json: true }, at(DAY, '09:00:00')));
      expect(unlinked.exitCode).toBeUndefined();
      expect(unlinked.body).toMatchObject({ success: true, taskId: 'tc-task-ai-sel' });

      const logs = await runJson(s => aiLogsCommand(s, { json: true, task: 'title:AI要約', date: DAY }, at(DAY, '09:00:00')));
      expect(logs.exitCode).toBeUndefined();
      expect(logs.body).toMatchObject({ success: true, count: 0 });
    });

    it('rejects empty title: with invalid_argument', async () => {
      const res = await runJson(s => showCommand(s, 'title:   ', { json: true, date: DAY }, at(DAY, '09:00:00')));
      expect(res.exitCode).toBe(1);
      expect(res.body).toMatchObject({ success: false, code: 'invalid_argument' });
    });
  });

  describe('all 9 ErrorCodes via real CLI commands', () => {
    it('covers not_found, ambiguous, readonly, invalid_argument, ai_task, goal_feature_off, conflict, io_error, and internal_error', async () => {
      // 1. not_found
      expect((await cli('show', 'tc-task-missing')).body).toMatchObject({ success: false, code: 'not_found' });
      expect((await cli('skills', 'get', 'unknown-guide')).body).toMatchObject({ success: false, code: 'not_found', skills: ['tco', 'goals', 'calendar', 'import'] });
      const missingVault = await runJson(async () => {
        await runCli(['node', 'tco', 'doctor', '--vault', join(box.workDir, 'does-not-exist'), '--json']);
      });
      expect(missingVault.exitCode).toBe(1);
      expect(missingVault.body).toMatchObject({ success: false, code: 'not_found' });

      // 2. ambiguous
      await box.write('TaskChute/Task/dup-a.md', `---\ntarget_date: ${DAY}\ntaskId: tc-task-dup-a\ntitle: 重複\ntags:\n  - task\n---\n`);
      await box.write('TaskChute/Task/dup-b.md', `---\ntarget_date: ${DAY}\ntaskId: tc-task-dup-b\ntitle: 重複\ntags:\n  - task\n---\n`);
      const ambig = await cli('show', 'title:重複', '--date', DAY);
      expect(ambig.exitCode).toBe(1);
      expect(ambig.body).toMatchObject({
        success: false,
        code: 'ambiguous',
        candidates: [
          expect.objectContaining({ taskId: 'tc-task-dup-a' }),
          expect.objectContaining({ taskId: 'tc-task-dup-b' }),
        ],
      });

      // 3. readonly
      process.env.TCO_READONLY = '1';
      const ro = await cli('add', 'Blocked');
      expect(ro.exitCode).toBe(1);
      expect(ro.body).toMatchObject({ success: false, code: 'readonly', plannedWrites: expect.any(Array) });
      delete process.env.TCO_READONLY;

      // 4. invalid_argument (commander parse error, bad selector, doctor non-obsidian dir)
      expect((await cli('unknown-subcommand')).body).toMatchObject({ success: false, code: 'invalid_argument' });
      expect((await cli('show', 'title:')).body).toMatchObject({ success: false, code: 'invalid_argument' });
      const plainDir = join(box.workDir, 'not-a-vault');
      mkdirSync(plainDir, { recursive: true });
      const notVault = await runJson(async () => {
        await runCli(['node', 'tco', 'doctor', '--vault', plainDir, '--json']);
      });
      expect(notVault.exitCode).toBe(1);
      expect(notVault.body).toMatchObject({ success: false, code: 'invalid_argument' });

      // 5. ai_task
      await box.write('TaskChute/Task/ai-only.md', [
        '---',
        `target_date: ${DAY}`,
        'taskId: tc-task-ai-only',
        'tags:',
        '  - task',
        'ai_task: true',
        'ai_task_host: claude',
        '---',
        '',
      ].join('\n'));
      const aiStart = await runJson(s => startCommand(s, 'tc-task-ai-only', { json: true, date: DAY }, at(DAY, '09:00:00')));
      expect(aiStart.exitCode).toBe(1);
      expect(aiStart.body).toMatchObject({ success: false, code: 'ai_task', reason: 'ai-task', isAiTask: true });

      // 6. goal_feature_off
      await box.write(SETTINGS, JSON.stringify({ locationMode: 'vaultRoot', goalFeatureEnabled: false }));
      expect((await cli('goal', 'show', 'Any')).body).toMatchObject({ success: false, code: 'goal_feature_off' });

      // 7. conflict
      expect((await cli('stop', DAILY, '--date', DAY)).body).toMatchObject({ success: false, code: 'conflict' });

      // 8. io_error
      await box.write(RUNNING, '{broken json');
      expect((await cli('stop', DAILY, '--date', DAY)).body).toMatchObject({ success: false, code: 'io_error' });

      // 9. internal_error (read-only command attempts a write under --dry-run)
      await box.write(RUNNING, '[]');
      const spy = jest.spyOn(PlannedVaultService.prototype, 'listMarkdownFiles').mockImplementationOnce(async function (this: VaultService) {
        await this.writeFile('TaskChute/Task/leak.md', 'x');
        return [];
      });
      try {
        expect((await cli('list', DAY, '--dry-run')).body).toMatchObject({ success: false, code: 'internal_error' });
      } finally {
        spy.mockRestore();
      }
    });
  });
});
