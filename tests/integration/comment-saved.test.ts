import { link, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { NOTE_CHANGED, VaultService } from '../../src/services/VaultService';
import { AI_TASK_STOP_WARNING } from '../../src/utils/aiTask';
import { TcoError } from '../../src/utils/tcoError';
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
  const deny = (method: 'appendMonthNotification' | 'writeFileIfUnchanged' | 'deleteFile', target: string | RegExp, other?: (path: string) => Error | undefined): () => void => {
    const real = VaultService.prototype[method] as (path: string, ...rest: unknown[]) => Promise<unknown>;
    const spy = jest.spyOn(VaultService.prototype, method).mockImplementation(async function (this: VaultService, path: string, ...rest: unknown[]) {
      if (path.match(target)) throw other?.(path) ?? Object.assign(new Error(`EACCES: permission denied, '${path}'`), { code: 'EACCES' });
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
      expect(failed.body.error).toMatch(/The review is saved in the execution log: do not run the command again\. With --comment, the task's project note.*is as it was.*by hand.*"tco log 2026-02-26 --json"/u);
      expect(await executions()).toEqual([expect.objectContaining(SAVED)]);
      expect(await box.readText(PROJECT)).toBe(before);
    });
  });

  it('says that the run is saved when only the stop record cannot be cleared', async () => {
    deny('deleteFile', /\.tco-stop-/u);

    const { body } = await stop(REVIEW);

    expect(body.error).toMatch(/The timer is stopped\. Do not run stop again\..*The run is saved in the execution log/u);
  });

  describe('when the timer stays, tco stop names the command that ends that run with its comment', () => {
    /** The command the failure names, with the value it gives at its end for <instanceId>. */
    const command = (error: unknown): { date?: string; instance?: string } => {
      const [, id, date, named] = String(error).match(/"tco stop (\S+) --date (\S+?)( --instance <instanceId>)?"/u) ?? [];
      const instance = String(error).match(/ instanceId: (.+)$/u)?.[1];
      expect([id, named !== undefined]).toEqual([TASK_ID, instance !== undefined]);
      return { date, instance };
    };

    it.each([
      ['the project note cannot be written', PROJECT],
      ['the timers cannot be written', RUNNING],
    ])('%s, tried again past midnight with another run of the task going', async (_what, target) => {
      // Without --instance, tco stop takes the timer with the id a first run gets: here, the other run.
      const [first] = await timers();
      await box.writeJson(RUNNING, [{ ...first, instanceId: 'this-run' }]);
      const allow = deny('writeFileIfUnchanged', target);
      const failed = await stop(REVIEW, '23:50:00');
      allow();
      expect(failed).toEqual(failure(target));
      expect(failed.body.error).toContain('the same --comment, --focus and --energy');
      expect(await timers()).toHaveLength(1);
      const other = { ...first, startTime: at(DAY, '23:55:00').toISOString() };
      await box.writeJson(RUNNING, [...await timers(), other]);

      const { date, instance } = command(failed.body.error);
      const again = await box.stop(TASK_ID, at(NEXT, '00:10:00'), date, REVIEW, instance);

      expect(again.body).toMatchObject({ success: true, stopTime: '00:10:00', ...SAVED });
      expect(await timers()).toEqual([other]);
      expect(await executions(at(NEXT, '12:00:00'))).toEqual([expect.objectContaining(SAVED)]);
      expect((await box.readText(PROJECT)).match(/what I did/gu)).toHaveLength(1);
    });

    it.each([['alone', false], ['with a note that kept changing too', true]])('gives the id of a run begun in Obsidian, which has spaces, outside the command: %s', async (_what, changing) => {
      const instanceId = 'TaskChute/Task/My saved task.md_2026-02-26_1772064000000_ab12';
      await box.writeJson(RUNNING, [{ ...(await timers())[0], instanceId }]);
      const allow = deny('writeFileIfUnchanged', changing ? /running-task\.json$|Project - Log\.md$/u : RUNNING,
        path => path === PROJECT ? new TcoError('conflict', 'changed', { details: NOTE_CHANGED }) : undefined);
      const { error } = (await stop(REVIEW)).body;
      allow();

      expect(error).toContain(`"tco stop ${TASK_ID} --date ${DAY} --instance <instanceId>" with the same --comment, --focus and --energy`);
      expect(String(error).includes('The project note does not have the comment')).toBe(changing);
      const { date, instance } = command(error);
      expect(instance).toBe(instanceId);
      expect((await box.stop(TASK_ID, at(DAY, '09:20:00'), date, REVIEW, instance)).body).toMatchObject({ success: true, instanceId, ...SAVED });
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

  describe('when tco stop cannot tell whether an earlier one copied the comment', () => {
    const RECEIPT = /\.tco-stop-/u;
    const receipt = async (): Promise<string> => [...(await box.files()).keys()].find(name => RECEIPT.test(name))!.replace('vault/', '');

    const changes: Array<[string, string, () => Promise<void | (() => void)>, number | undefined]> = [
      ['the note changed since', 'Cannot tell whether', async () => box.write(PROJECT, `${await box.readText(PROJECT)}\nby hand\n`), undefined],
      ['the stop record is another one', 'Unrecognized stop record', async () => box.write(await receipt(), 'something else'), 1],
      ['the stop record has another name too', 'Expected a regular file at', async () => link(join(box.vault, await receipt()), join(box.vault, 'other-name')), 1],
      ['a folder is where the stop record was', 'Expected a regular file at', async () => {
        const path = await receipt();
        await box.remove(path);
        await mkdir(join(box.vault, path));
      }, 1],
      ['the stop record keeps changing', 'changed. Check the project note', async () => {
        await box.write(PROJECT, '# Log\n');
        await box.remove(await receipt());
        const real = VaultService.prototype.createFile;
        const spy = jest.spyOn(VaultService.prototype, 'createFile').mockImplementation(async function (this: VaultService, path: string, content: string) {
          return RECEIPT.test(path) ? false : real.call(this, path, content);
        });
        return () => spy.mockRestore();
      }, undefined],
    ];
    it.each(changes)('%s: it does not name the same command, and the way out ends the run without a second copy', async (_what, reason, change, cleared) => {
      const allow = deny('writeFileIfUnchanged', RECEIPT);
      expect((await stop(REVIEW)).body.error).toContain('run "tco stop');
      allow();
      const undo = await change();

      const { exitCode, body } = await stop(REVIEW, '09:20:00');
      undo?.();

      expect({ exitCode, body }).toEqual({ exitCode: 1, body: { success: false, code: 'conflict', error: expect.stringContaining(reason) } });
      expect(body.error).toMatch(/The run is saved in the execution log.*did not stop its timer\. Do not run the same command again, .*See whether the project note has the comment; "tco skills get tco" says how to end the run from there\.$/u);
      expect(body.error).not.toContain('"tco stop');
      expect(await timers()).toHaveLength(1);
      expect(await executions()).toEqual([expect.objectContaining(SAVED)]);

      // The way out in docs/commands.md: the comment into the note by hand when it is not there, then these two.
      // A stop record that is not tco's own stays, and fails the stop once the timer is out.
      if (!(await box.readText(PROJECT)).includes('✓ what I did')) {
        await box.write(PROJECT, `# Log\n\n- [[${DAY}]]\n    - Saved\n        - ✓ what I did\n`);
      }
      const before = await box.readText(PROJECT);
      expect((await stop({}, '09:30:00')).exitCode).toBe(cleared);
      expect(await timers()).toEqual([]);
      const reviewed = await review();
      expect(reviewed.body).toMatchObject({ success: true });
      expect(reviewed.body.warnings).toBeUndefined();
      expect(await executions()).toEqual([expect.objectContaining({ ...SAVED, stopTime: '09:30:00' })]);
      expect(await box.readText(PROJECT)).toBe(before);
    });
  });

  it('names the same command, which ends the run, when only the stop record it had just made was not a regular file', async () => {
    const real = VaultService.prototype.createFile;
    const spy = jest.spyOn(VaultService.prototype, 'createFile').mockImplementation(async function (this: VaultService, path: string, content: string) {
      const made = await real.call(this, path, content);
      if (path.includes('.tco-stop-')) await link(join(box.vault, path), join(box.vault, 'other-name'));
      return made;
    });
    const { error } = (await stop(REVIEW)).body;
    spy.mockRestore();

    expect(error).toMatch(/^Expected a regular file at .*did not stop its timer\. Once that is put right, run "tco stop /u);
    expect(await box.readText(PROJECT)).not.toContain('what I did');
    expect((await stop(REVIEW, '09:20:00')).body).toMatchObject({ success: true, ...SAVED });
    expect((await box.readText(PROJECT)).match(/what I did/gu)).toHaveLength(1);
  });

  it.each([['the state of the month cannot be touched', 'appendMonthNotification', STATE], ['the stop record cannot be cleared', 'deleteFile', /\.tco-stop-/u]] as const)(
    'says that the AI is still running when the timer of an AI task is stopped, but %s', async (_what, method, target) => {
      await box.write(TASK, (await box.readText(TASK)).replace('tags:', 'ai_task: true\ntags:'));
      deny(method, target);

      const { body } = await stop(REVIEW);

      expect(await timers()).toEqual([]);
      expect(String(body.error).split(AI_TASK_STOP_WARNING)).toHaveLength(2);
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
