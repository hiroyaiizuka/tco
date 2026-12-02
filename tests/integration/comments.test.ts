import { ExecutionSandbox, LOG, at } from './execution-sandbox';

const DAILY = 'tc-task-daily-001';
const DAILY_PATH = 'TaskChute/Task/daily-task.md';
const DAY = '2026-02-26';
const INSTANCE = `${DAILY}::${DAY}`;
const STATE = `${LOG}/2026-02-state.json`;
const SNAPSHOT = `${LOG}/2026-02-tasks.json`;
const COMMENT_ID = /^tc-comment-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type StateFile = { days: Record<string, Record<string, unknown>>; metadata: Record<string, unknown>; [key: string]: unknown };

describe('tco comment / review', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

  async function inboxLines(): Promise<Array<Record<string, unknown>>> {
    const { deviceId } = await box.readTcorc() as { deviceId: string };
    const raw = await box.readText(`${LOG}/inbox/${deviceId}/2026-02.jsonl`);
    return raw.trimEnd().split('\n').map(line => JSON.parse(line) as Record<string, unknown>);
  }

  /** The month file with plugin-only data a tco write must keep. */
  async function seedState(): Promise<StateFile> {
    const state = await box.readJson<StateFile>(STATE);
    state.days[DAY].comments = [
      { id: 'tc-comment-old', at: 1, text: 'earlier', updatedAt: 1 },
      { id: 'tc-comment-gone', at: 2, text: 'deleted', instanceId: INSTANCE, updatedAt: 3, deletedAt: 3 },
    ];
    state.days[DAY].recipeProgress = { r1: { step: 2 } };
    state.days[DAY].futureDayField = { kept: true };
    state.metadata.pluginMeta = 'kept';
    state.futureTopLevel = [1, 2];
    await box.writeJson(STATE, state);
    return state;
  }

  describe('comment on a running task', () => {
    it('appends one comment with the plugin keys and keeps everything else in the month file', async () => {
      const before = await seedState();
      await box.start(DAILY, at(DAY, '09:00:00'));
      const now = at(DAY, '09:10:00');

      const run = await box.comment(DAILY, '  half way  ', now);

      expect(run.exitCode).toBeUndefined();
      expect(run.body).toEqual({
        success: true,
        action: 'comment',
        taskId: DAILY,
        instanceId: INSTANCE,
        date: DAY,
        comment: { id: expect.stringMatching(COMMENT_ID), at: now.getTime(), text: 'half way' },
      });
      const after = await box.readJson<StateFile>(STATE);
      const comments = after.days[DAY].comments as Array<Record<string, unknown>>;
      expect(comments).toHaveLength(3);
      expect(comments.slice(0, 2)).toEqual(before.days[DAY].comments);
      expect(comments[2]).toEqual({
        id: (run.body.comment as { id: string }).id,
        at: now.getTime(),
        text: 'half way',
        instanceId: INSTANCE,
        updatedAt: now.getTime(),
      });
      expect(Object.keys(comments[2])).toEqual(['id', 'at', 'text', 'instanceId', 'updatedAt']);

      expect({ ...after.days[DAY], comments: 'x' }).toEqual({ ...before.days[DAY], comments: 'x' });
      expect(after.futureTopLevel).toEqual([1, 2]);
      expect(after.metadata.pluginMeta).toBe('kept');
      expect(box.exists(SNAPSHOT)).toBe(false);
    });

    it('fails with exit 1 and writes nothing when the task is not running', async () => {
      const before = await seedState();

      const run = await box.comment(DAILY, 'nope', at(DAY, '09:10:00'));

      expect(run.exitCode).toBe(1);
      expect(run.body).toEqual({ success: false, error: `Task ${DAILY} is not running on ${DAY}.` });
      expect(await box.readJson(STATE)).toEqual(before);
    });

    it('refuses a timer whose instance the day deleted, as the plugin shows no row for it', async () => {
      await box.start(DAILY, at(DAY, '09:00:00'));
      const state = await box.readJson<StateFile>(STATE);
      state.days[DAY].deletedInstances = [{ instanceId: INSTANCE, deletionType: 'temporary', deletedAt: 1 }];
      await box.writeJson(STATE, state);

      const run = await box.comment(DAILY, 'lost', at(DAY, '09:10:00'));

      expect(run.exitCode).toBe(1);
      expect(run.body.error).toBe(`Task ${DAILY} is not shown as running on ${DAY} (its timer is hidden or deleted there).`);
      expect(await box.readJson(STATE)).toEqual(state);
    });

    it('refuses a blank comment', async () => {
      await box.start(DAILY, at(DAY, '09:00:00'));

      const run = await box.comment(DAILY, '   ', at(DAY, '09:10:00'));

      expect(run.exitCode).toBe(1);
      expect(run.body.error).toBe('The comment is empty.');
    });

    it('refuses an AI task, which the plugin shows no comments for', async () => {
      const note = await box.readText(DAILY_PATH);
      await box.write(DAILY_PATH, note.replace('tags:', 'ai_task: true\ntags:'));
      await box.start(DAILY, at(DAY, '09:00:00'));

      const run = await box.comment(DAILY, 'hello', at(DAY, '09:10:00'));

      expect(run.exitCode).toBe(1);
      expect(String(run.body.error)).toContain('AI task');
    });
  });

  describe('comment --day', () => {
    it('keeps the comment on the day it is sent, without an instanceId', async () => {
      const now = at('2026-02-27', '00:10:00');

      const run = await box.dayComment('new day', now);

      expect(run.body).toEqual({
        success: true,
        action: 'comment',
        date: '2026-02-27',
        comment: { id: expect.stringMatching(COMMENT_ID), at: now.getTime(), text: 'new day' },
      });
      const state = await box.readJson<StateFile>(STATE);
      expect(state.days['2026-02-27'].comments).toEqual([
        { id: (run.body.comment as { id: string }).id, at: now.getTime(), text: 'new day', updatedAt: now.getTime() },
      ]);
      expect(state.days[DAY].comments).toBeUndefined();
    });

    it('takes --date over the day it is sent', async () => {
      await box.dayComment('for the 26th', at('2026-02-27', '08:00:00'), DAY);

      const state = await box.readJson<StateFile>(STATE);
      expect(state.days[DAY].comments).toEqual([expect.objectContaining({ text: 'for the 26th' })]);
      expect(state.days['2026-02-27']).toBeUndefined();
    });
  });

  describe('list', () => {
    it('shows a task its visible comments and the day its own, oldest first', async () => {
      await seedState();
      await box.start(DAILY, at(DAY, '09:00:00'));
      await box.comment(DAILY, 'first', at(DAY, '09:10:00'));
      await box.comment(DAILY, 'second', at(DAY, '09:20:00'));

      const body = await box.listBody(DAY);

      const row = (body.tasks as Array<Record<string, unknown>>).find(task => task.taskId === DAILY)!;
      expect((row.comments as Array<{ text: string }>).map(comment => comment.text)).toEqual(['first', 'second']);
      expect(Object.keys((row.comments as object[])[0])).toEqual(['id', 'at', 'text']);
      expect(row).toMatchObject({ executionComment: null, focusLevel: null, energyLevel: null });
      expect(body.dayComments).toEqual([{ id: 'tc-comment-old', at: 1, text: 'earlier' }]);
      const others = (body.tasks as Array<Record<string, unknown>>).filter(task => task.taskId !== DAILY);
      expect(others.every(task => Array.isArray(task.comments) && task.comments.length === 0)).toBe(true);
    });
  });

  describe('stop with a review', () => {
    it('writes the comment and levels into the one stop line', async () => {
      await box.start(DAILY, at(DAY, '09:00:00'));

      const run = await box.stop(DAILY, at(DAY, '09:30:00'), undefined, { comment: ' done well ', focus: '4', energy: '3' });

      expect(run.body).toMatchObject({ success: true, executionComment: 'done well', focusLevel: 4, energyLevel: 3 });
      const lines = await inboxLines();
      expect(lines).toHaveLength(1);
      expect(lines[0].payload).toEqual({
        taskTitle: 'daily-task',
        taskPath: DAILY_PATH,
        taskId: DAILY,
        instanceId: INSTANCE,
        slotKey: '8:00-12:00',
        startTime: '09:00:00',
        stopTime: '09:30:00',
        durationSec: 1800,
        deviceId: lines[0].deviceId,
        executionComment: 'done well',
        focusLevel: 4,
        energyLevel: 3,
        isCompleted: true,
      });
      const row = (await box.list(DAY)).find(task => task.taskId === DAILY);
      expect(row).toMatchObject({ state: 'done', executionComment: 'done well', focusLevel: 4, energyLevel: 3 });
    });

    it('shows no review on a row that is running again (stop died before dropping its timer)', async () => {
      await box.start(DAILY, at(DAY, '09:00:00'));
      const timers = await box.readJson(`${LOG}/running-task.json`);
      await box.stop(DAILY, at(DAY, '09:30:00'), undefined, { comment: 'done', focus: '4' });
      await box.writeJson(`${LOG}/running-task.json`, timers);

      const row = (await box.list(DAY)).find(task => task.taskId === DAILY);

      expect(row).toMatchObject({ state: 'running', executionComment: null, focusLevel: null, energyLevel: null });
    });

    it('refuses a level out of range before stopping', async () => {
      await box.start(DAILY, at(DAY, '09:00:00'));

      const run = await box.stop(DAILY, at(DAY, '09:30:00'), undefined, { focus: '6' });

      expect(run.exitCode).toBe(1);
      expect(run.body.error).toBe('--focus must be an integer from 0 to 5 (got "6").');
      expect(await box.readJson(`${LOG}/running-task.json`)).toHaveLength(1);
    });
  });

  describe('review', () => {
    it('resends an inbox-only execution whole, with the new fields, a new entryId and recordedAt', async () => {
      await box.start(DAILY, at(DAY, '09:00:00'));
      await box.stop(DAILY, at(DAY, '09:30:00'), undefined, { focus: '2' });
      const now = at(DAY, '10:00:00');

      const run = await box.review(DAILY, now, { comment: 'looked back', energy: '5' });

      expect(run.body).toEqual({
        success: true,
        action: 'review',
        taskId: DAILY,
        instanceId: INSTANCE,
        date: DAY,
        executionComment: 'looked back',
        focusLevel: 2,
        energyLevel: 5,
      });
      const [first, second] = await inboxLines();
      expect(second).toMatchObject({ op: 'upsert', dateKey: DAY, recordedAt: now.toISOString() });
      expect(second.entryId).not.toBe(first.entryId);
      expect(second.payload).toEqual({
        ...(first.payload as object),
        executionComment: 'looked back',
        energyLevel: 5,
        isCompleted: true,
      });
      const row = (await box.list(DAY)).find(task => task.taskId === DAILY);
      expect(row).toMatchObject({ executionComment: 'looked back', focusLevel: 2, energyLevel: 5 });
    });

    it('keeps every field of a snapshot entry and overwrites only the flags given', async () => {
      const entry = {
        taskTitle: 'daily-task',
        taskName: 'daily-task',
        taskPath: DAILY_PATH,
        taskId: DAILY,
        instanceId: 'obsidian-instance-1',
        slotKey: '8:00-12:00',
        startTime: '09:00:00',
        stopTime: '09:30:00',
        durationSec: 1800,
        duration: 1800,
        executionComment: 'from obsidian',
        focusLevel: 3,
        energyLevel: 1,
        project: '[[Project]]',
        project_path: 'Projects/Project.md',
        deviceId: 'tc-dev-obsidian',
        entryId: 'tc-dev-obsidian:abc:12345678',
        recordedAt: '2026-02-26T00:30:00.000Z',
      };
      await box.writeJson(SNAPSHOT, { taskExecutions: { [DAY]: [entry] }, dailySummary: {}, meta: {} });

      const run = await box.review(DAILY, at(DAY, '12:00:00'), { focus: '5' });

      expect(run.body).toMatchObject({ instanceId: 'obsidian-instance-1', executionComment: 'from obsidian', focusLevel: 5, energyLevel: 1 });
      const [line] = await inboxLines();
      expect(line.payload).toEqual({ ...entry, entryId: undefined, recordedAt: undefined, focusLevel: 5, isCompleted: true });
      expect(line.payload).not.toHaveProperty('entryId');
      expect(line.payload).not.toHaveProperty('recordedAt');
      const row = (await box.list(DAY)).find(task => task.instanceId === 'obsidian-instance-1');
      expect(row).toMatchObject({ focusLevel: 5, energyLevel: 1, executionComment: 'from obsidian' });
    });

    it('picks the execution that stopped last, or the one --instance names', async () => {
      const base = { taskTitle: 'daily-task', taskPath: DAILY_PATH, taskId: DAILY, slotKey: '8:00-12:00' };
      await box.writeJson(SNAPSHOT, {
        taskExecutions: { [DAY]: [
          { ...base, instanceId: 'late', startTime: '13:00:00', stopTime: '13:30:00', durationSec: 1800 },
          { ...base, instanceId: 'early', startTime: '09:00:00', stopTime: '09:30:00', durationSec: 1800 },
        ] },
        dailySummary: {},
        meta: {},
      });

      const latest = await box.review(DAILY, at(DAY, '14:00:00'), { comment: 'a' });
      const named = await box.review(DAILY, at(DAY, '14:01:00'), { comment: 'b', instance: 'early' });

      expect(latest.body.instanceId).toBe('late');
      expect(named.body.instanceId).toBe('early');
    });

    it('finds an execution logged without a taskId by the note\'s path', async () => {
      await box.writeJson(SNAPSHOT, {
        taskExecutions: { [DAY]: [
          { taskTitle: 'daily-task', taskPath: DAILY_PATH, instanceId: 'untagged', startTime: '09:00:00', stopTime: '09:30:00' },
          { taskTitle: 'other', taskPath: 'TaskChute/Task/other.md', instanceId: 'other', startTime: '10:00:00', stopTime: '10:30:00' },
        ] },
        dailySummary: {},
        meta: {},
      });

      const run = await box.review(DAILY, at(DAY, '12:00:00'), { energy: '1' });

      expect(run.body).toMatchObject({ success: true, instanceId: 'untagged', energyLevel: 1 });
    });

    it('skips an execution deleted on the board', async () => {
      const base = { taskTitle: 'daily-task', taskPath: DAILY_PATH, taskId: DAILY, slotKey: '8:00-12:00' };
      await box.writeJson(SNAPSHOT, {
        taskExecutions: { [DAY]: [
          { ...base, instanceId: 'kept', startTime: '09:00:00', stopTime: '09:30:00' },
          { ...base, instanceId: 'deleted', startTime: '13:00:00', stopTime: '13:30:00' },
        ] },
        dailySummary: {},
        meta: {},
      });
      const state = await box.readJson<StateFile>(STATE);
      state.days[DAY].deletedInstances = [{ instanceId: 'deleted', deletionType: 'temporary', deletedAt: 1 }];
      await box.writeJson(STATE, state);

      const run = await box.review(DAILY, at(DAY, '20:00:00'), { focus: '3' });

      expect(run.body).toMatchObject({ success: true, instanceId: 'kept' });
    });

    it('keeps its recordedAt ahead of a stored one from a clock that runs fast', async () => {
      const ahead = '2026-02-26T23:59:00.000Z';
      await box.writeJson(SNAPSHOT, {
        taskExecutions: { [DAY]: [{
          taskTitle: 'daily-task', taskPath: DAILY_PATH, taskId: DAILY, instanceId: INSTANCE,
          startTime: '09:00:00', stopTime: '09:30:00', executionComment: 'old', recordedAt: ahead,
        }] },
        dailySummary: {},
        meta: {},
      });

      await box.review(DAILY, at(DAY, '10:00:00'), { comment: 'new' });

      const [line] = await inboxLines();
      expect(line.recordedAt).toBe('2026-02-26T23:59:01.000Z');
      expect((await box.list(DAY)).find(task => task.instanceId === INSTANCE)).toMatchObject({ executionComment: 'new' });
    });

    it('lists levels from an older 0-10 log as the plugin\'s stars show them', async () => {
      await box.writeJson(SNAPSHOT, {
        taskExecutions: { [DAY]: [{
          taskTitle: 'daily-task', taskPath: DAILY_PATH, taskId: DAILY, instanceId: INSTANCE,
          startTime: '09:00:00', stopTime: '09:30:00', focusLevel: 8, energyLevel: -1,
        }] },
        dailySummary: {},
        meta: {},
      });

      expect((await box.list(DAY)).find(task => task.instanceId === INSTANCE)).toMatchObject({ focusLevel: 4, energyLevel: 0 });
      const run = await box.review(DAILY, at(DAY, '10:00:00'), { comment: 'x' });
      expect(run.body).toMatchObject({ focusLevel: 4, energyLevel: 0 });
    });

    it('stays past a stored recordedAt written without milliseconds', async () => {
      const now = at(DAY, '10:00:00');
      await box.writeJson(SNAPSHOT, {
        taskExecutions: { [DAY]: [{
          taskTitle: 'daily-task', taskPath: DAILY_PATH, taskId: DAILY, instanceId: INSTANCE,
          startTime: '09:00:00', stopTime: '09:30:00', recordedAt: now.toISOString().replace('.000Z', 'Z'),
        }] },
        dailySummary: {},
        meta: {},
      });

      await box.review(DAILY, now, { comment: 'same second' });

      expect((await box.list(DAY)).find(task => task.instanceId === INSTANCE)).toMatchObject({ executionComment: 'same second' });
    });

    it('fails rather than review an older run when the last one has no instanceId', async () => {
      const base = { taskTitle: 'daily-task', taskPath: DAILY_PATH, taskId: DAILY, slotKey: '8:00-12:00' };
      await box.writeJson(SNAPSHOT, {
        taskExecutions: { [DAY]: [
          { ...base, instanceId: 'morning', startTime: '09:00:00', stopTime: '09:30:00' },
          { ...base, startTime: '15:00:00', stopTime: '15:30:00' },
        ] },
        dailySummary: {},
        meta: {},
      });

      const run = await box.review(DAILY, at(DAY, '16:00:00'), { comment: 'x' });

      expect(run.exitCode).toBe(1);
      expect(run.body.error).toBe(`The execution of ${DAILY} on ${DAY} has no instanceId; leave its comment in Obsidian.`);
    });

    it('does not take a legacy run for the tco run whose id it is given', async () => {
      const base = { taskTitle: 'daily-task', taskPath: DAILY_PATH, taskId: DAILY, slotKey: '8:00-12:00' };
      await box.writeJson(SNAPSHOT, {
        taskExecutions: { [DAY]: [
          { ...base, instanceId: INSTANCE, startTime: '09:00:00', stopTime: '09:30:00' },
          { ...base, startTime: '15:00:00', stopTime: '15:30:00' },
        ] },
        dailySummary: {},
        meta: {},
      });

      const run = await box.review(DAILY, at(DAY, '16:00:00'), { comment: 'x' });

      expect(run.exitCode).toBe(1);
      expect(String(run.body.error)).toContain('has no instanceId');
    });

    it('treats an empty --instance as a run to find, not as the default', async () => {
      await box.start(DAILY, at(DAY, '09:00:00'));
      await box.stop(DAILY, at(DAY, '09:30:00'));

      const run = await box.review(DAILY, at(DAY, '10:00:00'), { focus: '2', instance: '' });

      expect(run.exitCode).toBe(1);
      expect(run.body.error).toBe(`No finished execution  of ${DAILY} on ${DAY}.`);
    });

    it('refuses when the stored recordedAt cannot be passed', async () => {
      await box.writeJson(SNAPSHOT, {
        taskExecutions: { [DAY]: [{
          taskTitle: 'daily-task', taskPath: DAILY_PATH, taskId: DAILY, instanceId: INSTANCE,
          startTime: '09:00:00', stopTime: '09:30:00', recordedAt: 'zzz',
        }] },
        dailySummary: {},
        meta: {},
      });

      const run = await box.review(DAILY, at(DAY, '10:00:00'), { comment: 'x' });

      expect(run.exitCode).toBe(1);
      expect(String(run.body.error)).toContain('sorts after now');
    });

    it('counts a run past midnight as stopping after the day\'s other runs', async () => {
      const base = { taskTitle: 'daily-task', taskPath: DAILY_PATH, taskId: DAILY, slotKey: '8:00-12:00' };
      await box.writeJson(SNAPSHOT, {
        taskExecutions: { [DAY]: [
          { ...base, instanceId: 'overnight', startTime: '23:00:00', stopTime: '00:30:00', durationSec: 5400 },
          { ...base, instanceId: 'morning', startTime: '10:00:00', stopTime: '11:00:00', durationSec: 3600 },
        ] },
        dailySummary: {},
        meta: {},
      });

      const run = await box.review(DAILY, at('2026-02-27', '08:00:00'), { comment: 'late night', date: DAY });

      expect(run.body.instanceId).toBe('overnight');
    });

    it.each(['6', '-1', '1.5', 'high'])('refuses --focus %s and writes nothing', async focus => {
      await box.start(DAILY, at(DAY, '09:00:00'));
      await box.stop(DAILY, at(DAY, '09:30:00'));

      const run = await box.review(DAILY, at(DAY, '10:00:00'), { focus });

      expect(run.exitCode).toBe(1);
      expect(run.body.error).toBe(`--focus must be an integer from 0 to 5 (got "${focus}").`);
      expect(await inboxLines()).toHaveLength(1);
    });

    it('refuses --energy out of range', async () => {
      const run = await box.review(DAILY, at(DAY, '10:00:00'), { energy: '9' });

      expect(run.exitCode).toBe(1);
      expect(run.body.error).toBe('--energy must be an integer from 0 to 5 (got "9").');
    });

    it('needs at least one of --comment, --focus, --energy', async () => {
      const run = await box.review(DAILY, at(DAY, '10:00:00'), {});

      expect(run.exitCode).toBe(1);
      expect(run.body.error).toBe('Pass at least one of --comment, --focus or --energy.');
    });

    it('fails when the task has no finished execution that day', async () => {
      await box.start(DAILY, at(DAY, '09:00:00'));

      const run = await box.review(DAILY, at(DAY, '10:00:00'), { comment: 'too early' });

      expect(run.exitCode).toBe(1);
      expect(run.body.error).toBe(`Task ${DAILY} has no finished execution on ${DAY}. Pass --date with the day it ran (a run past midnight is logged on the day it started).`);
    });
  });
});
