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
const OBSIDIAN = 'obsidian-device';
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

  /** A line of an inbox, `recordedAt` given as a local time of the day: an upsert, unless it says otherwise. */
  type Line = Omit<Partial<ExecutionLogDeltaRecord>, 'payload'> & { payload?: unknown };
  const append = async (path: string, deviceId: string, added: Line[]): Promise<void> => {
    const before = box.exists(path) ? await box.readText(path) : '';
    const written = added.map((line, index) => JSON.stringify({
      schemaVersion: 1, op: 'upsert', entryId: `${deviceId}:${index}`, deviceId, monthKey: '2026-02', dateKey: DAY, ...line,
      ...(typeof line.recordedAt === 'string' ? { recordedAt: at(DAY, line.recordedAt).toISOString() } : {}),
    }));
    await box.write(path, `${before}${written.join('\n')}\n`);
  };
  const inObsidian = (added: Line[], folder = 'inbox'): Promise<void> => append(`${LOG}/${folder}/${OBSIDIAN}/2026-02.jsonl`, OBSIDIAN, added);
  const byTco = (added: Line[]): Promise<void> => append(INBOX, DEVICE, added);
  const instanceId = async (): Promise<string> => (await box.readJson<Array<{ instanceId: string }>>(RUNNING))[0].instanceId;

  /** Stop the run without a comment or a level: what it answers with and what its line has are `review`, or nothing at all. */
  const stopsWith = async (review: Record<string, unknown> | null): Promise<void> => {
    const { exitCode, body } = await box.stop(TASK_ID, at(DAY, '10:11:00'));
    expect({ exitCode, body }).toMatchObject({
      exitCode: undefined, body: { success: true, ...(review ?? { executionComment: null, focusLevel: null, energyLevel: null }) },
    });
    const { payload } = JSON.parse((await box.readText(INBOX)).trim().split('\n').at(-1)!) as ExecutionLogDeltaRecord;
    expect(payload).toMatchObject({ startTime: '09:00:00', stopTime: '10:11:00' });
    const { executionComment, focusLevel, energyLevel, isCompleted } = payload;
    expect({ executionComment, focusLevel, energyLevel, isCompleted }).toEqual(review ? { ...review, isCompleted: true } : {});
    expect(await timers()).toEqual([]);
  };
  const refuses = async (names: RegExp): Promise<void> => {
    const before = await box.files();
    const { exitCode, body } = await box.stop(TASK_ID, at(DAY, '10:11:00'));
    expect({ exitCode, body }).toEqual({ exitCode: 1, body: { success: false, code: 'io_error', error: expect.stringMatching(names) } });
    expect(body.error).toMatch(/nothing was written, and the timer is still running/u);
    expect(await box.files()).toEqual(before);
    expect(await timers()).toHaveLength(1);
  };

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

    // As ExecutionLogService.removeTaskLogForInstanceOnDate of the plugin (b9ca8486) does: the delete stays in its inbox.
    it('from a record the plugin folded and Obsidian took off the log', async () => {
      const { payload } = await failedStop();
      await snapshot([OTHER], { processedCursor: { [DEVICE]: 1, [OBSIDIAN]: 1 } });
      await inObsidian([{ op: 'delete', recordedAt: '09:10:30', payload: { instanceId: payload.instanceId } }]);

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

  describe('whatever the snapshot says it folded', () => {
    it.each([
      ['the line, in this revision', 1, 5],
      ['the line, in another revision', 1, 4],
      ['more lines than there are, in this revision', 7, 5],
      ['more lines than there are, in another revision', 7, 4],
    ])('keeps the comment and levels when no record is there and nobody took it off: %s', async (_what, processed, revision) => {
      const meta = { revision: 5, processedCursor: { [DEVICE]: processed }, cursorSnapshotRevision: { [DEVICE]: revision } };
      await snapshot([], meta);
      await failedStop();

      await stopsWith(SAVED);
    });

    const BROKEN: Array<[what: string, taskExecutions: unknown]> = [
      ['no list of days', 'corrupt'],
      ['a list for the days', []],
      ['a text for the day', { [DAY]: 'corrupt' }],
      ['an object for the day', { [DAY]: {} }],
    ];
    it.each(BROKEN)('writes nothing when it has %s', async (_what, taskExecutions) => {
      await failedStop();
      await box.writeJson(SNAPSHOT, { taskExecutions, meta: { processedCursor: { [DEVICE]: 1 } } });

      await refuses(/2026-02-tasks\.json/u);
    });

    it.each(BROKEN)('stops a run tco has no line of when it has %s', async (_what, taskExecutions) => {
      await box.writeJson(SNAPSHOT, { taskExecutions, meta: {} });

      await stopsWith(null);
    });

    it('stops a run when it is broken and tco has lines only of one that began at another time', async () => {
      await byTco([{ recordedAt: '09:01:00', payload: { instanceId: await instanceId(), startTime: '01:00:00', focusLevel: 4 } }]);
      await box.write(SNAPSHOT, '{ cut sho');

      await stopsWith(null);
    });

    it.each([
      ['no days', {}],
      ['no such day', { taskExecutions: { '2026-02-25': [] } }],
    ])('keeps the comment and levels when it has %s yet', async (_what, body) => {
      await failedStop();
      await box.writeJson(SNAPSHOT, body);

      await stopsWith(SAVED);
    });
  });

  // The order of LogReconciler.compareIdentityOperationOrder, and the merge of applyRecordsToSnapshot, of the plugin (b9ca8486).
  describe('goes by the operations on the run in the order the plugin gives them', () => {
    const OLD = { executionComment: 'old', focusLevel: 2, energyLevel: 1 };
    const NEW = { executionComment: 'changed in Obsidian', focusLevel: 5, energyLevel: 5 };
    /** An upsert of this run, or of the one of the same row that began at `startTime`. */
    const upsert = async (recordedAt: string, review: object, startTime = '09:00:00'): Promise<Line> =>
      ({ recordedAt, payload: { instanceId: await instanceId(), startTime, stopTime: '09:09:00', ...review } });
    const takeOff = async (recordedAt: string): Promise<Line> => ({ op: 'delete', recordedAt, payload: { instanceId: await instanceId() } });
    const inBothOrders = it.each([['as written', false], ['the other way round', true]]);

    inBothOrders('takes nothing from a run that began at another time, its line %s', async (_order, reversed) => {
      const added = [await upsert('09:01:00', OLD, '01:00:00'), await upsert('09:02:00', {})];
      await byTco(reversed ? added.reverse() : added);

      await stopsWith(null);
    });

    inBothOrders('takes nothing from before another start, even when this start is back, the lines %s', async (_order, reversed) => {
      const added = [await upsert('09:01:00', OLD), await upsert('09:02:00', {}, '09:30:00'), await upsert('09:03:00', { focusLevel: 3 })];
      await byTco(reversed ? added.reverse() : added);

      await stopsWith({ focusLevel: 3 });
    });

    inBothOrders('takes nothing once a delete is last by its entryId alone, the lines %s', async (_order, reversed) => {
      const added = [{ ...await takeOff('09:01:00'), entryId: `${DEVICE}:zzzz` }, { ...await upsert('09:01:00', OLD), entryId: `${DEVICE}:aaaa` }];
      await byTco(reversed ? added.reverse() : added);

      await stopsWith(null);
    });

    inBothOrders('goes by the deviceId before the entryId, the lines %s', async (_order, reversed) => {
      const added = [{ ...await takeOff('09:01:00'), deviceId: 'b', entryId: '1' }, { ...await upsert('09:01:00', OLD), deviceId: 'a', entryId: '2' }];
      await byTco(reversed ? added.reverse() : added);

      await stopsWith(null);
    });

    inBothOrders('takes nothing once a delete and an upsert are equal in all but that, the lines %s', async (_order, reversed) => {
      const added = [{ ...await takeOff('09:01:00'), entryId: 'same' }, { ...await upsert('09:01:00', OLD), entryId: 'same' }];
      await byTco(reversed ? added.reverse() : added);

      await stopsWith(null);
    });

    inBothOrders('takes the one that came after a delete, the lines %s', async (_order, reversed) => {
      const added = [await upsert('09:01:00', OLD), await takeOff('09:02:00'), await upsert('09:03:00', { executionComment: 'again' })];
      await byTco(reversed ? added.reverse() : added);

      await stopsWith({ executionComment: 'again' });
    });

    it('reads a line without an op, or with one it does not know, as an upsert, and passes over a summary', async () => {
      await byTco([
        { ...await upsert('09:01:00', { executionComment: 'old' }), op: undefined },
        { ...await upsert('09:02:00', { focusLevel: 4 }), op: 'later' as 'upsert' },
        { ...await upsert('09:03:00', NEW), op: 'summary' },
      ]);

      await stopsWith({ executionComment: 'old', focusLevel: 4 });
    });

    it('takes a line and an entry of the snapshot without a recordedAt for the oldest', async () => {
      await byTco([await upsert('09:01:00', { executionComment: 'mine' }), { ...await upsert('09:01:00', NEW), recordedAt: undefined }]);
      await snapshot([{ instanceId: await instanceId(), startTime: '09:00:00', ...OLD }], {});

      await stopsWith({ ...OLD, executionComment: 'mine' });
    });

    it('(a) takes nothing from a record the snapshot still has when Obsidian took it off since', async () => {
      const first = await failedStop();
      await snapshot([{ ...first.payload, entryId: first.entryId, recordedAt: first.recordedAt }], { processedCursor: { [DEVICE]: 1 } });
      await inObsidian([await takeOff('09:10:30')]);

      await stopsWith(null);
    });

    it('(b) leaves the comment of a record whose start was changed in Obsidian since', async () => {
      const { payload } = await failedStop();
      await snapshot([{ ...payload, ...NEW, startTime: '08:50:00', recordedAt: at(DAY, '09:10:30').toISOString() }], { processedCursor: { [DEVICE]: 1 } });

      await stopsWith(null);
    });

    it.each(['inbox', '.inbox'])('(c) keeps the comment as Obsidian changed it since, in a line of its %s no snapshot has', async folder => {
      await failedStop();
      await inObsidian([await upsert('09:10:30', NEW)], folder);

      await stopsWith(NEW);
    });

    it('keeps the comment under a later line of Obsidian that changes the times only, as ExecutionLogService.saveTaskLog writes it', async () => {
      await failedStop();
      await inObsidian([await upsert('09:10:30', {})]);

      await stopsWith(SAVED);
    });

    it('does not turn to an older line of Obsidian', async () => {
      await inObsidian([await upsert('09:01:00', NEW)]);
      await failedStop();

      await stopsWith(SAVED);
    });

    it('prefers the record of the snapshot to a line of the same moment, but not to a delete of it', async () => {
      const first = await failedStop();
      await snapshot([{ ...first.payload, ...NEW, recordedAt: first.recordedAt }], {});
      const inbox = await box.readText(INBOX);
      const running = await box.readText(RUNNING);
      await stopsWith(NEW);

      await box.write(INBOX, inbox);
      await box.write(RUNNING, running);
      await inObsidian([{ ...await takeOff('09:10:00'), deviceId: 'a' }]);
      await append(`${LOG}/inbox/zz/2026-02.jsonl`, 'zz', [await takeOff('09:10:00')]);
      await stopsWith(null);
    });

    it('writes nothing when the inbox of another device cannot be read', async () => {
      await failedStop();
      await mkdir(box.path(`${LOG}/inbox/${OBSIDIAN}/2026-02.jsonl`), { recursive: true });

      await refuses(/EISDIR/u);
    });

    it('stops a run tco has no line of, whatever the inbox of another device has', async () => {
      await inObsidian([await upsert('09:01:00', NEW)]);
      await mkdir(box.path(`${LOG}/inbox/broken/2026-02.jsonl`), { recursive: true });

      await stopsWith(null);
    });
  });

  it.each<[what: string, lines: Line[]]>([
    ['a recordedAt that is a number', [{ recordedAt: '09:01:00', payload: OTHER }, { recordedAt: 42 as unknown as string, payload: OTHER }]],
    ['a payload that is a text', [{ recordedAt: '09:01:00', payload: 'x' }, { recordedAt: '09:02:00', payload: null }]],
    ['a dateKey that is a number', [{ dateKey: 20260226 as unknown as string, recordedAt: '09:01:00', payload: OTHER }]],
    ['an instanceId that is a number', [{ recordedAt: '09:01:00', payload: { instanceId: 7 } }, { recordedAt: 1 as unknown as string, payload: { instanceId: 7 } }]],
  ])('stops a run although other lines of tco\'s inbox have %s', async (_what, added) => {
    await byTco(added);

    await stopsWith(null);
  });

  it('fails as the append does when tco\'s inbox cannot be read, and leaves the timer', async () => {
    await mkdir(box.path(INBOX), { recursive: true });

    const { exitCode, body } = await box.stop(TASK_ID, at(DAY, '09:10:00'));

    expect({ exitCode, body }).toEqual({ exitCode: 1, body: { success: false, code: 'io_error', error: expect.stringMatching(/^EISDIR/u) } });
    expect(await timers()).toHaveLength(1);
  });
});
