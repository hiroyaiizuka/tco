import { ExecutionSandbox, LOG, at } from './execution-sandbox';

const DAILY = 'tc-task-daily-001';
const DAILY_PATH = 'TaskChute/Task/daily-task.md';
const DAY = '2026-02-26';
const INSTANCE = `${DAILY}::${DAY}`;
const STATE = `${LOG}/2026-02-state.json`;
const SNAPSHOT = `${LOG}/2026-02-tasks.json`;
const COMMENT_ID = /^tc-comment-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type StateFile = { days: Record<string, Record<string, unknown>>; metadata: Record<string, unknown>; [key: string]: unknown };

describe('tco comment', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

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
      expect(run.body).toEqual({ success: false, error: `Task ${DAILY} is not running on ${DAY}.`, code: 'conflict' });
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
      await box.start(DAILY, at(DAY, '09:00:00'), undefined, undefined, true);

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

    it('adds to a day whose comments are null, as the plugin does', async () => {
      const state = await box.readJson<StateFile>(STATE);
      state.days[DAY].comments = null;
      await box.writeJson(STATE, state);

      const run = await box.dayComment('first', at(DAY, '08:00:00'));

      expect(run.exitCode).toBeUndefined();
      const after = await box.readJson<StateFile>(STATE);
      expect(after.days[DAY].comments).toEqual([expect.objectContaining({ text: 'first' })]);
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
});
