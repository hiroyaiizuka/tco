import { appendFile, readdir } from 'node:fs/promises';
import { VaultService } from '../../src/services/VaultService';
import type { ExecutionLogDeltaRecord } from '../../src/types/index';
import { AI_TASK_STOP_WARNING } from '../../src/utils/aiTask';
import { ExecutionSandbox, LOG, at, type CommandRun } from './execution-sandbox';

const DAY = '2026-02-26';
const TASK_ID = 'tc-task-again-001';
const TASK = 'TaskChute/Task/Again.md';
const PROJECT = 'TaskChute/Projects/Project - Log.md';
const PROJECT_TEXT = '---\nstatus: todo\n---\n';
const DEVICE = 'tc-dev-test';
const INBOX = `${LOG}/inbox/${DEVICE}/2026-02.jsonl`;
const RUNNING = `${LOG}/running-task.json`;
const STATE = `${LOG}/2026-02-state.json`;
const REVIEW = { comment: 'what I did', focus: '4', energy: '3' };
const SAVED = { executionComment: 'what I did', focusLevel: 4, energyLevel: 3 };
const THEIRS = 'another writer\n';
const STOPPED_AT = at(DAY, '09:10:00');

/** LEV-535: the comment of `tco stop --comment` is saved, but the project note it is copied into keeps changing. */
describe('tco stop --comment while the project note keeps changing', () => {
  const box = new ExecutionSandbox();
  const note = (extra = ''): Promise<void> =>
    box.write(TASK, `---\ntaskId: "${TASK_ID}"\ntarget_date: "${DAY}"\nproject: "[[Project - Log]]"\n${extra}tags:\n  - task\n---\n`);

  beforeEach(async () => {
    await box.setUp();
    await box.writeTcorc({ deviceId: DEVICE });
    await box.write(PROJECT, PROJECT_TEXT);
    await note();
    await box.start(TASK_ID, at(DAY, '09:00:00'), undefined, undefined, true);
  });
  afterEach(() => box.tearDown());

  const lines = async (): Promise<ExecutionLogDeltaRecord[]> =>
    box.exists(INBOX) ? (await box.readText(INBOX)).trim().split('\n').map(line => JSON.parse(line) as ExecutionLogDeltaRecord) : [];
  type Timer = Record<string, unknown> & { instanceId: string };
  const timers = (): Promise<Timer[]> => box.readJson<Timer[]>(RUNNING);
  const stop = (review = {}, now = STOPPED_AT, instance?: string): Promise<CommandRun> => box.stop(TASK_ID, now, undefined, review, instance);

  type Write = 'appendMonthNotification' | 'writeFileIfUnchanged' | 'appendFile';
  /** Run `before` each time tco is about to write a file this way. */
  const beforeEachWrite = (method: Write, before: (path: string) => Promise<void>): void => {
    const now = VaultService.prototype[method];
    // A method spied on already is the same spy again: call what it did until now.
    const real = (jest.isMockFunction(now) ? now.getMockImplementation() : now) as (path: string, ...rest: unknown[]) => Promise<unknown>;
    jest.spyOn(VaultService.prototype, method).mockImplementation(async function (this: VaultService, path: string, ...rest: unknown[]) {
      await before(path);
      return real.call(this, path, ...rest);
    } as never);
  };
  /** Another writer changes the project note each time tco is about to write it. */
  const projectKeepsChanging = (): void => beforeEachWrite('writeFileIfUnchanged', async path => {
    if (path === PROJECT) await appendFile(box.path(PROJECT), THEIRS);
  });
  const failsFor = (method: Write, target: string): void => beforeEachWrite(method, async path => {
    if (path === target) throw Object.assign(new Error(`EACCES: permission denied, '${target}'`), { code: 'EACCES' });
  });

  it('stops the timer, then says the comment is saved and only the project note does not have it', async () => {
    projectKeepsChanging();

    const { exitCode, body } = await stop(REVIEW);

    expect({ exitCode, body }).toEqual({
      exitCode: 1, body: { success: false, code: 'conflict', reason: 'note_changed', error: expect.stringContaining(`${PROJECT} kept changing`) },
    });
    expect(body.error).toMatch(/The run is saved in the execution log with its comment and any levels, and its timer is stopped: do not run the command again\./u);
    expect(body.error).not.toContain(AI_TASK_STOP_WARNING);
    expect(await timers()).toEqual([]);
    const [line, ...more] = await lines();
    expect(more).toEqual([]);
    expect(line.payload).toMatchObject({ ...SAVED, isCompleted: true, startTime: '09:00:00', stopTime: '09:10:00', durationSec: 600 });
    expect(await box.readText(PROJECT)).toBe(PROJECT_TEXT + THEIRS.repeat(10));
    expect((await readdir(box.path('TaskChute/Projects'))).filter(name => name.startsWith('.'))).toEqual([]);
    expect((await box.log(DAY, at(DAY, '10:00:00'))).body.executions).toEqual([expect.objectContaining(SAVED)]);
  });

  it('leaves every file but the project note as a stop that copied the comment leaves it', async () => {
    const running = await box.readText(RUNNING);
    const state = await box.readText(STATE);
    const written = async (): Promise<unknown[]> => [await box.readJson(RUNNING), await box.readText(STATE), (await lines()).map(({ payload }) => payload)];
    expect((await stop(REVIEW)).exitCode).toBeUndefined();
    const copied = await written();
    await box.write(RUNNING, running);
    await box.write(STATE, state);
    await box.write(INBOX, '');
    await box.write(PROJECT, PROJECT_TEXT);

    projectKeepsChanging();
    expect((await stop(REVIEW)).exitCode).toBe(1);

    expect(await written()).toEqual(copied);
    expect(copied[1]).toBe(state + '\n');
  });

  it.each([['with the comment', REVIEW], ['without it', {}]])('finds no timer when it is typed again %s, and leaves the run as it was logged', async (_how, review) => {
    projectKeepsChanging();
    await stop(REVIEW);
    jest.mocked(VaultService.prototype.writeFileIfUnchanged).mockRestore();
    const before = await box.files();

    const { exitCode, body } = await stop(review, at(DAY, '09:11:00'));

    expect({ exitCode, body }).toEqual({ exitCode: 1, body: { success: false, code: 'conflict', error: expect.stringMatching(/not running/u) } });
    expect(await box.files()).toEqual(before);
  });

  it('stops only the run it was asked for when the task has another timer', async () => {
    const [first] = await timers();
    const second = { ...first, instanceId: 'another-run', startTime: at(DAY, '09:05:00').toISOString() };
    await box.writeJson(RUNNING, [first, second]);
    projectKeepsChanging();

    const { body } = await stop(REVIEW, STOPPED_AT, first.instanceId);

    expect(body).toMatchObject({ success: false, reason: 'note_changed' });
    expect(await timers()).toEqual([second]);
    expect((await lines()).map(({ payload }) => payload.instanceId)).toEqual([first.instanceId]);
  });

  it('says that the AI run goes on, as a stop that copied the comment does', async () => {
    await note('ai_task: true\n');
    projectKeepsChanging();

    const { body } = await stop(REVIEW);

    expect(body).toMatchObject({ reason: 'note_changed', error: expect.stringContaining(AI_TASK_STOP_WARNING) });
    expect(await timers()).toEqual([]);
  });

  it.each([
    ['take the timer out', 'writeFileIfUnchanged' as const, RUNNING, 1, 'tco did not stop its timer'],
    ['touch the state of the month', 'appendMonthNotification' as const, STATE, 0, 'its timer is stopped'],
  ])('fails when it cannot %s, and says what became of the timer and that the project note does not have the comment', async (_what, method, target, left, says) => {
    projectKeepsChanging();
    failsFor(method, target);

    const { exitCode, body } = await stop(REVIEW);

    expect({ exitCode, body }).toEqual({ exitCode: 1, body: { success: false, code: 'io_error', error: expect.stringMatching(/^EACCES.* The project note does not have the comment/u) } });
    expect(body.error).toContain(`The run is saved in the execution log with any comment and levels, ${left ? 'but' : 'and'} ${says}`);
    expect(await timers()).toHaveLength(left);
    expect((await lines()).map(({ payload }) => payload.executionComment)).toEqual([SAVED.executionComment]);
  });

  describe('when something else fails, the timer stays', () => {
    it('cannot write the project note', async () => {
      failsFor('writeFileIfUnchanged', PROJECT);

      expect(await stop(REVIEW)).toEqual({ exitCode: 1, body: { success: false, code: 'io_error', error: expect.stringMatching(/^EACCES: permission denied, '.*Project - Log\.md'\. .*tco did not stop its timer/u) } });

      expect(await timers()).toHaveLength(1);
      expect((await lines()).map(({ payload }) => payload)).toEqual([expect.objectContaining(SAVED)]);
      expect(await box.readText(PROJECT)).toBe(PROJECT_TEXT);
    });

    it('cannot save the run', async () => {
      projectKeepsChanging();
      failsFor('appendFile', INBOX);

      expect(await stop(REVIEW)).toEqual({ exitCode: 1, body: { success: false, code: 'io_error', error: `EACCES: permission denied, '${INBOX}'` } });

      expect(await timers()).toHaveLength(1);
      expect(await lines()).toEqual([]);
      expect(await box.readText(PROJECT)).toBe(PROJECT_TEXT);
    });
  });
});
