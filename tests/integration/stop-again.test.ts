import { mkdir } from 'node:fs/promises';
import { mergeExecutions } from '../../src/services/ExecutionLogService';
import { NOTE_CHANGED, VaultService } from '../../src/services/VaultService';
import { TcoError } from '../../src/utils/tcoError';
import type { ExecutionLogDeltaRecord, TaskLogEntry } from '../../src/types/index';
import { ExecutionSandbox, LOG, at } from './execution-sandbox';

const DAY = '2026-02-26';
const TASK_ID = 'tc-task-again-001';
const PROJECT = 'TaskChute/Projects/Project - Log.md';
const DEVICE = 'tc-dev-test';
const INBOX = `${LOG}/inbox/${DEVICE}/2026-02.jsonl`;
const SNAPSHOT = `${LOG}/2026-02-tasks.json`;
const RUNNING = `${LOG}/running-task.json`;
const REVIEW = { comment: 'what I did', focus: '4', energy: '3' };
const SAVED = { executionComment: 'what I did', focusLevel: 4, energyLevel: 3 };
const OTHER: TaskLogEntry = { instanceId: 'other', taskId: 'tc-other', taskTitle: 'Other', startTime: '08:00:00', stopTime: '08:10:00', durationSec: 600 };

/** LEV-535: `tco stop --comment` logs the run, fails to copy the comment and leaves the timer, which `tco stop` then stops. */
describe('tco stop for a run that an earlier stop logged already', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
    await box.writeTcorc({ deviceId: DEVICE });
    await box.write(PROJECT, '---\nstatus: todo\n---\n');
    await box.write('TaskChute/Task/Again.md', `---\ntaskId: "${TASK_ID}"\ntarget_date: "${DAY}"\nproject: "[[Project - Log]]"\ntags:\n  - task\n---\n`);
    await box.start(TASK_ID, at(DAY, '09:00:00'));
  });
  afterEach(() => box.tearDown());

  const lines = async (): Promise<ExecutionLogDeltaRecord[]> =>
    (await box.readText(INBOX)).trim().split('\n').map(line => JSON.parse(line) as ExecutionLogDeltaRecord);
  const timers = (): Promise<unknown[]> => box.readJson<unknown[]>(RUNNING);
  const snapshot = (entries: TaskLogEntry[], meta: object): Promise<void> =>
    box.writeJson(SNAPSHOT, { taskExecutions: { [DAY]: entries }, dailySummary: {}, meta });

  /** The stop that logs the run and then cannot copy its comment: the line it left. */
  const failedStop = async (): Promise<ExecutionLogDeltaRecord> => {
    const write = jest.spyOn(VaultService.prototype, 'writeFileIfUnchanged')
      .mockRejectedValue(new TcoError('conflict', 'the project note changed', { details: NOTE_CHANGED }));
    const failed = await box.stop(TASK_ID, at(DAY, '09:10:00'), undefined, REVIEW);
    write.mockRestore();
    expect(failed).toMatchObject({ exitCode: 1, body: { success: false, reason: 'note_changed' } });
    expect(await timers()).toHaveLength(1);
    const [line, ...more] = await lines();
    expect(more).toEqual([]);
    expect(line.payload).toMatchObject(SAVED);
    return line;
  };

  // The states LogReconciler.buildMonthReplayRecords of the plugin (1ac4f7be) was run in: where it replays the month, it
  // lays only the last line of an execution over the snapshot, so what that line does not have is lost.
  it.each([
    ['no snapshot yet', null],
    ['a snapshot of before tco wrote this month', { revision: 3, processedCursor: {} }],
    ['a snapshot another device wrote since tco was folded', { revision: 5, processedCursor: { [DEVICE]: 0 }, cursorSnapshotRevision: { [DEVICE]: 4 } }],
    ['a snapshot this revision folded last', { revision: 5, processedCursor: { [DEVICE]: 0 }, cursorSnapshotRevision: { [DEVICE]: 5 } }],
  ])('%s: the last line alone has the comment and the levels', async (_state, meta) => {
    const first = await failedStop();
    if (meta) await snapshot([OTHER], meta);

    const { exitCode, body } = await box.stop(TASK_ID, at(DAY, '09:11:00'));

    expect(exitCode).toBeUndefined();
    expect(body).toMatchObject({ success: true, stopTime: '09:11:00', durationSec: 660, ...SAVED });
    expect(await timers()).toEqual([]);
    const [, last, ...more] = await lines();
    expect(more).toEqual([]);
    expect(last.payload).toEqual({ ...first.payload, stopTime: '09:11:00', durationSec: 660 });
    expect(mergeExecutions([OTHER], [last], DAY).entries).toEqual([OTHER, expect.objectContaining({ ...SAVED, stopTime: '09:11:00' })]);
    expect((await box.log(DAY, at(DAY, '10:00:00'))).body.executions).toEqual([
      ...(meta ? [expect.objectContaining({ instanceId: 'other' })] : []),
      expect.objectContaining({ ...SAVED, stopTime: '09:11:00' }),
    ]);
    expect(await box.readText(PROJECT)).toBe('---\nstatus: todo\n---\n');
  });

  it('keeps the comment as it was changed in Obsidian once the plugin folded the line', async () => {
    const { payload } = await failedStop();
    await snapshot([{ ...payload, executionComment: 'changed in Obsidian', recordedAt: at(DAY, '09:10:30').toISOString() }], { processedCursor: { [DEVICE]: 1 } });

    const { body } = await box.stop(TASK_ID, at(DAY, '09:11:00'));

    expect(body).toMatchObject({ success: true, ...SAVED, executionComment: 'changed in Obsidian' });
    expect((await lines())[1].payload).toMatchObject({ ...SAVED, executionComment: 'changed in Obsidian' });
  });

  it.each([
    ['a level', { focus: '2' }, { ...SAVED, focusLevel: 2 }],
    ['a level of 0', { energy: '0' }, { ...SAVED, energyLevel: 0 }],
    ['an empty comment', { comment: '' }, { ...SAVED, executionComment: '' }],
    ['all three', { comment: 'new', focus: '1', energy: '1' }, { executionComment: 'new', focusLevel: 1, energyLevel: 1 }],
  ])('writes %s given now, and only what is not given from before', async (_what, given, written) => {
    await failedStop();

    const { body } = await box.stop(TASK_ID, at(DAY, '09:11:00'), undefined, given);

    expect(body).toMatchObject({ success: true, ...written });
    expect((await lines())[1].payload).toMatchObject({ ...written, isCompleted: true });
  });

  describe('takes nothing over', () => {
    const second = async (): Promise<void> => {
      const { body } = await box.stop(TASK_ID, at(DAY, '10:11:00'));
      expect(body).toMatchObject({ success: true, executionComment: null, focusLevel: null, energyLevel: null });
      const payload = (await lines()).at(-1)!.payload;
      for (const key of [...Object.keys(SAVED), 'isCompleted']) expect(payload).not.toHaveProperty(key);
    };

    it('from a run of the same row that began at another time', async () => {
      await box.stop(TASK_ID, at(DAY, '09:10:00'), undefined, { focus: '4', energy: '3' });
      const [record] = await lines();
      await box.writeJson(RUNNING, [{
        date: DAY, taskTitle: 'Again', taskPath: 'TaskChute/Task/Again.md', startTime: at(DAY, '10:00:00').toISOString(),
        slotKey: '8:00-12:00', instanceId: record.payload.instanceId, isRoutine: false, taskId: TASK_ID,
      }]);

      await second();
    });

    it('from a record taken off the log', async () => {
      const first = await failedStop();
      const { instanceId } = first.payload;
      await box.write(INBOX, `${await box.readText(INBOX)}${JSON.stringify({ ...first, op: 'delete', entryId: 'x', recordedAt: at(DAY, '09:10:30').toISOString(), payload: { instanceId } })}\n`);

      await second();
    });

    it('from a record the plugin folded and Obsidian took off the log', async () => {
      await failedStop();
      await snapshot([OTHER], { processedCursor: { [DEVICE]: 1 } });

      await second();
    });
  });

  describe('when the month\'s snapshot cannot be read', () => {
    it('stops a run no line of tco\'s inbox has, as before', async () => {
      await box.write(SNAPSHOT, '{ cut sho');

      const { exitCode, body } = await box.stop(TASK_ID, at(DAY, '09:10:00'));

      expect({ exitCode, success: body.success }).toEqual({ exitCode: undefined, success: true });
      expect(await timers()).toEqual([]);
    });

    it('writes nothing over the comment it cannot see, and leaves the timer', async () => {
      await failedStop();
      await box.write(SNAPSHOT, '{ cut sho');
      const before = await box.files();

      const { exitCode, body } = await box.stop(TASK_ID, at(DAY, '09:11:00'));

      expect({ exitCode, body }).toEqual({ exitCode: 1, body: { success: false, code: 'io_error', error: expect.stringMatching(/2026-02-tasks\.json.*nothing was written.*still running/u) } });
      expect(await box.files()).toEqual(before);

      await snapshot([OTHER], { processedCursor: {} });
      expect((await box.stop(TASK_ID, at(DAY, '09:12:00'))).body).toMatchObject({ success: true, ...SAVED });
    });

    it('stops the run when all three are given', async () => {
      await failedStop();
      await box.write(SNAPSHOT, '{ cut sho');

      expect((await box.stop(TASK_ID, at(DAY, '09:11:00'), undefined, { ...REVIEW, comment: '' })).body).toMatchObject({ success: true });
    });
  });

  it('fails as the append does when tco\'s inbox cannot be read, and leaves the timer', async () => {
    await mkdir(box.path(INBOX), { recursive: true });

    const { exitCode, body } = await box.stop(TASK_ID, at(DAY, '09:10:00'));

    expect({ exitCode, body }).toEqual({ exitCode: 1, body: { success: false, code: 'io_error', error: expect.stringMatching(/^EISDIR/u) } });
    expect(await timers()).toHaveLength(1);
  });
});
