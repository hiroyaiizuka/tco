import { ExecutionSandbox, LOG, at, type CommandRun } from './execution-sandbox';

const DAILY = 'tc-task-daily-001';
const DAILY_PATH = 'TaskChute/Task/daily-task.md';
const DAY = '2026-02-26';
const NEXT = '2026-02-27';
const NEXT_MONTH = '2026-03-01';
const NOW = at(DAY, '12:00:00');
const DEVICE = 'tc-dev-tco-test';
const DUPLICATE = `${DAILY}_dup`;
const snapshotOf = (date: string): string => `${LOG}/${date.slice(0, 7)}-tasks.json`;

/** A run the plugin logged: in the snapshot only. */
const run = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  taskTitle: 'daily-task', taskPath: DAILY_PATH, taskId: DAILY, instanceId: `${DAILY}::${DAY}`, slotKey: '8:00-12:00',
  startTime: '09:00:00', stopTime: '09:30:00', durationSec: 1800, isCompleted: true, recordedAt: '2026-02-26T00:30:00.000Z', ...over,
});

describe('a command that would choose by an execution log it cannot read (LEV-559)', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
    await box.writeTcorc({ deviceId: DEVICE });
  });
  afterEach(() => box.tearDown());

  /** Log `entries` on `date`, and then cut the file short for as long as `command` runs. */
  async function whileCut(date: string, entries: unknown[], command: () => Promise<CommandRun>): Promise<CommandRun> {
    const content = JSON.stringify({ taskExecutions: { [date]: entries } });
    await box.write(snapshotOf(date), content);
    const readable = await box.files();
    await box.write(snapshotOf(date), content.slice(0, -1));
    const result = await command();
    await box.write(snapshotOf(date), content);
    const contents = (files: typeof readable): unknown => [...files].map(([path, file]) => [path, file.content]);
    expect(contents(await box.files())).toEqual(contents(readable));
    return result;
  }
  const refused = (date: string): CommandRun => ({
    exitCode: 1,
    body: { success: false, code: 'io_error', error: expect.stringContaining(`Execution log snapshot is broken: ${snapshotOf(date)}`) as string },
  });

  it('does not start a run that is done, whose times the stop would write over', async () => {
    expect(await whileCut(DAY, [run()], () => box.start(DAILY, NOW))).toEqual(refused(DAY));
    expect(await box.start(DAILY, NOW)).toMatchObject({ exitCode: 1, body: { code: 'conflict' } });
  });

  const duplicateDaily = (): Promise<void> => box.writeJson(`${LOG}/2026-02-state.json`, {
    days: { [DAY]: { duplicatedInstances: [{ instanceId: DUPLICATE, originalPath: DAILY_PATH, originalTaskId: DAILY, slotKey: 'none' }] } },
    metadata: { version: '1.0', lastUpdated: '2026-02-26T00:00:00.000Z' },
  });

  it('does not start a duplicate that is done', async () => {
    await duplicateDaily();
    const start = (): Promise<CommandRun> => box.start(DAILY, NOW, undefined, DUPLICATE);

    expect(await whileCut(DAY, [run({ instanceId: DUPLICATE })], start)).toEqual(refused(DAY));
    expect(await start()).toMatchObject({ exitCode: 1, body: { code: 'conflict' } });
  });

  it.each([
    ['the day it is moved from', DAY, at(NEXT, '12:00:00')],
    ['today, in another month', NEXT_MONTH, at(NEXT_MONTH, '12:00:00')],
  ])('does not move a task of a past day to today when the log of %s cannot be read', async (_case, unreadable, now) => {
    expect(await whileCut(unreadable, [], () => box.start(DAILY, now, DAY))).toEqual(refused(unreadable));
    expect(await box.start(DAILY, now, DAY)).toMatchObject({ exitCode: undefined, body: { success: true } });
  });

  it('does not reset the one run it can see when the log has another', async () => {
    await box.start(DAILY, at(DAY, '10:00:00'));
    await box.stop(DAILY, at(DAY, '10:30:00'));
    const other = run({ instanceId: 'made-in-obsidian' });

    expect(await whileCut(DAY, [other], () => box.reset(DAILY, NOW))).toEqual(refused(DAY));
    expect(await box.reset(DAILY, NOW)).toMatchObject({ exitCode: 1, body: { code: 'ambiguous' } });
  });

  it.each([
    ['delete', () => box.delete(DAILY, DAY)],
    ['delete --permanent', () => box.delete(DAILY, NEXT, true)],
    ['move', () => box.move(DAILY, DAY, NEXT, NOW)],
  ])('tco %s does not name tco stop for a running task: the log may have another run it would write over', async (_name, command) => {
    await box.start(DAILY, at(DAY, '10:00:00'));

    expect(await whileCut(DAY, [], command)).toEqual(refused(DAY));
    const readable = await command();
    expect(readable).toMatchObject({ exitCode: 1, body: { code: 'conflict' } });
    expect(readable.body.error).toContain('"tco stop ');
  });

  it.each([
    ['the executions are not by day', { taskExecutions: [run({ executionComment: 'NEW' })] }],
    ['the executions of the day are not a list', { taskExecutions: { [DAY]: { 0: run({ executionComment: 'NEW' }) } } }],
  ])('does not review by its own older line when %s', async (_case, content) => {
    await box.start(DAILY, at(DAY, '10:00:00'));
    await box.stop(DAILY, at(DAY, '10:30:00'), undefined, { comment: 'OLD' });
    await box.writeJson(snapshotOf(DAY), content);
    const before = await box.files();

    expect(await box.review(DAILY, NOW, { focus: '3' })).toEqual(refused(DAY));
    expect(await box.files()).toEqual(before);
  });

  it('reviews a run of a day the log has nothing on', async () => {
    await box.start(DAILY, at(DAY, '10:00:00'));
    await box.stop(DAILY, at(DAY, '10:30:00'), undefined, { comment: 'OLD' });
    for (const content of [{}, { taskExecutions: {} }, { taskExecutions: { [NEXT]: [] } }]) {
      await box.writeJson(snapshotOf(DAY), content);

      expect((await box.review(DAILY, NOW, { focus: '3' })).body).toMatchObject({ success: true, executionComment: 'OLD', focusLevel: 3 });
    }
  });

  it.each([['the task', undefined], ['a duplicate', DUPLICATE]])('answers a timer of %s that runs already without the log', async (_case, instanceId) => {
    await duplicateDaily();
    await box.start(DAILY, at(DAY, '10:00:00'), undefined, instanceId);

    expect(await whileCut(DAY, [], () => box.start(DAILY, NOW, undefined, instanceId))).toMatchObject({ exitCode: undefined, body: { alreadyRunning: true } });
  });
});
