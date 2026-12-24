import { VaultService } from '../../src/services/VaultService';
import { ExecutionSandbox, LOG, at, type CommandRun, type ReviewArgs } from './execution-sandbox';

const DAY = '2026-02-26';
const NEXT = '2026-02-27';
const TASK_ID = 'tc-task-saved-001';
const TASK = 'TaskChute/Task/Saved.md';
const PROJECT = 'TaskChute/Projects/Project - Log.md';
const OTHER = 'TaskChute/Projects/Project - Other.md';
const RUNNING = `${LOG}/running-task.json`;
const STATE = `${LOG}/2026-02-state.json`;
const REVIEW = { comment: 'what I did', focus: '4', energy: '3' };
const SAVED = { executionComment: 'what I did', focusLevel: 4, energyLevel: 3 };
const NOT_IN_NOTE = 'comment-not-in-project-note';

describe('what tco says once a comment is saved (LEV-560)', () => {
  const box = new ExecutionSandbox();
  const note = (title = 'Saved', project = 'Project - Log'): Promise<void> => box.write(TASK,
    `---\ntaskId: "${TASK_ID}"\ntitle: "${title}"\ntarget_date: "${DAY}"\nproject: "[[${project}]]"\ntags:\n  - task\n---\n`);

  beforeEach(async () => {
    await box.setUp();
    await box.write(PROJECT, '# Log\n');
    await box.write(OTHER, '# Other\n');
    await note();
    await box.start(TASK_ID, at(DAY, '09:00:00'), undefined, undefined, true);
  });
  afterEach(() => box.tearDown());

  const timers = (): Promise<Array<Record<string, unknown>>> => box.readJson(RUNNING);
  const executions = async (now = at(DAY, '12:00:00')): Promise<unknown> => (await box.log(DAY, now)).body.executions;
  const stop = (review: ReviewArgs = {}, time = '09:10:00'): Promise<CommandRun> => box.stop(TASK_ID, at(DAY, time), undefined, review);
  const review = (args: ReviewArgs = REVIEW): Promise<CommandRun> => box.review(TASK_ID, at(DAY, '10:00:00'), args);

  /** tco may not write `target`; returns how to let it again. */
  const deny = (method: 'appendMonthNotification' | 'writeFileIfUnchanged' | 'deleteFile', target: string | RegExp): () => void => {
    const real = VaultService.prototype[method] as (path: string, ...rest: unknown[]) => Promise<unknown>;
    const spy = jest.spyOn(VaultService.prototype, method).mockImplementation(async function (this: VaultService, path: string, ...rest: unknown[]) {
      if (path.match(target)) throw Object.assign(new Error(`EACCES: permission denied, '${path}'`), { code: 'EACCES' });
      return real.call(this, path, ...rest);
    } as never);
    return () => spy.mockRestore();
  };
  const failure = (start: string) => ({ exitCode: 1, body: { success: false, code: 'io_error', error: expect.stringMatching(new RegExp(`^EACCES: permission denied, '${start}'\\. `, 'u')) } });

  describe('when the state of the month cannot be touched after that', () => {
    it.each([['with a comment', REVIEW, SAVED], ['without one', {}, {}]])('tco stop %s says that the run is saved and its timer stopped, as it is', async (_what, given, saved) => {
      const allow = deny('appendMonthNotification', STATE);

      const failed = await stop(given);

      expect(failed).toEqual(failure(STATE));
      expect(failed.body.error).toMatch(/The run is saved in the execution log.*its timer is stopped: do not run the command again\.$/u);
      expect(await timers()).toEqual([]);
      expect(await executions()).toEqual([expect.objectContaining(saved)]);
      expect((await box.readText(PROJECT)).includes('✓ what I did')).toBe('comment' in given);
      allow();
      expect((await stop(given, '09:20:00')).body.error).toMatch(/not running/u);
    });

    it('tco review says that the review is saved, but not in the project note, as it is', async () => {
      await stop({ comment: 'before' });
      const before = await box.readText(PROJECT);
      deny('appendMonthNotification', STATE);

      const failed = await review();

      expect(failed).toEqual(failure(STATE));
      expect(failed.body.error).toMatch(/The review is saved in the execution log: do not run the command again\..*project note.*by hand.*"tco log 2026-02-26 --json"/u);
      expect(await executions()).toEqual([expect.objectContaining(SAVED)]);
      expect(await box.readText(PROJECT)).toBe(before);
    });

    it('tco review of the levels alone says nothing of a project note', async () => {
      await stop(REVIEW);
      deny('appendMonthNotification', STATE);

      const { body } = await review({ focus: '1' });

      expect(body.error).toMatch(/The review is saved in the execution log: do not run the command again\./u);
      expect(body.error).not.toContain('project note');
    });
  });

  it('says that the run is saved when only the stop record cannot be cleared', async () => {
    deny('deleteFile', /\.tco-stop-/u);

    const { body } = await stop(REVIEW);

    expect(body.error).toMatch(/The timer is stopped\. Do not run stop again\..*The run is saved in the execution log/u);
  });

  describe('when the timer stays, tco stop names the command that ends that run with its comment', () => {
    const command = (error: unknown): { date?: string; instance?: string } => {
      const [, id, date, instance] = String(error).match(/"tco stop (\S+) --date (\S+?)(?: --instance (\S+))?"/u) ?? [];
      expect(id).toBe(TASK_ID);
      return { date, instance };
    };

    it.each([
      ['the project note cannot be written', PROJECT],
      ['the timers cannot be written', RUNNING],
    ])('%s, tried again past midnight with another run of the task going', async (_what, target) => {
      const allow = deny('writeFileIfUnchanged', target);
      const failed = await stop(REVIEW, '23:50:00');
      allow();
      expect(failed).toEqual(failure(target));
      expect(failed.body.error).toContain('the same --comment, --focus and --energy');
      expect(await timers()).toHaveLength(1);
      const other = { ...(await timers())[0], instanceId: 'another-run', startTime: at(DAY, '23:55:00').toISOString() };
      await box.writeJson(RUNNING, [...await timers(), other]);

      const { date, instance } = command(failed.body.error);
      const again = await box.stop(TASK_ID, at(NEXT, '00:10:00'), date, REVIEW, instance);

      expect(again.body).toMatchObject({ success: true, stopTime: '00:10:00', ...SAVED });
      expect(await timers()).toEqual([other]);
      expect(await executions(at(NEXT, '12:00:00'))).toEqual([expect.objectContaining(SAVED)]);
      expect((await box.readText(PROJECT)).match(/what I did/gu)).toHaveLength(1);
    });

    it('leaves --instance out for a timer without an id', async () => {
      await box.writeJson(RUNNING, [{ ...(await timers())[0], instanceId: undefined }]);
      const allow = deny('writeFileIfUnchanged', PROJECT);
      const failed = await stop(REVIEW);
      allow();

      const { date, instance } = command(failed.body.error);

      expect(instance).toBeUndefined();
      expect((await box.stop(TASK_ID, at(DAY, '09:20:00'), date, REVIEW, instance)).body).toMatchObject({ success: true, ...SAVED });
      expect((await box.readText(PROJECT)).match(/what I did/gu)).toHaveLength(1);
    });
  });

  describe('tco review with the comment the run has already', () => {
    const codes = ({ body }: CommandRun): unknown => ((body.warnings ?? []) as Array<{ code: string }>).map(warning => warning.code);
    const withoutComment = async (): Promise<void> => box.write(PROJECT, (await box.readText(PROJECT)).replace(/\n.*✓ what I did/u, ''));

    beforeEach(() => stop(REVIEW));

    it('warns that the project note does not have it, and writes nothing there', async () => {
      await withoutComment();
      const before = await box.readText(PROJECT);

      const run = await review();

      expect(run).toMatchObject({ exitCode: undefined, body: { success: true, warnings: [{ code: NOT_IN_NOTE, path: PROJECT }] } });
      expect(await box.readText(PROJECT)).toBe(before);
    });

    it('does not warn when the note has it, under the title the task had before too', async () => {
      const before = await box.readText(PROJECT);
      expect(codes(await review())).toEqual([]);
      await note('Renamed');

      expect(codes(await review())).toEqual([]);
      expect(await box.readText(PROJECT)).toBe(before);
    });

    it('warns of the other note when the task has another project by now', async () => {
      await note('Saved', 'Project - Other');

      expect((await review()).body.warnings).toEqual([expect.objectContaining({ code: NOT_IN_NOTE, path: OTHER })]);
      expect(await box.readText(OTHER)).toBe('# Other\n');
    });

    it.each([['the levels alone', { focus: '1' }], ['another comment', { comment: 'changed' }], ['an empty one', { comment: '' }]])('does not warn for %s', async (_what, args) => {
      await withoutComment();

      expect(codes(await review(args))).toEqual([]);
    });
  });

  it('does not warn for tco comment and tco stop, which add the comment', async () => {
    const comment = await box.comment(TASK_ID, 'what I did', at(DAY, '09:05:00'));
    const stopped = await stop(REVIEW);

    expect([comment.body, stopped.body]).toEqual([expect.objectContaining({ success: true }), expect.objectContaining({ success: true })]);
    expect([comment.body.warnings, stopped.body.warnings]).toEqual([undefined, undefined]);
    expect((await box.readText(PROJECT)).match(/what I did/gu)).toHaveLength(2);
  });
});
