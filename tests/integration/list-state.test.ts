import { ExecutionSandbox, LOG, at } from './execution-sandbox';

const DAILY = 'tc-task-daily-001';
const DAILY_PATH = 'TaskChute/Task/daily-task.md';
const DAY = '2026-02-26';
const SNAPSHOT = `${LOG}/2026-02-tasks.json`;
const DEVICE = 'tc-dev-tco-test';
const INBOX = `${LOG}/inbox/${DEVICE}/2026-02.jsonl`;

function execution(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    taskTitle: 'daily-task',
    taskPath: DAILY_PATH,
    taskId: DAILY,
    instanceId: 'inst-a',
    slotKey: '8:00-12:00',
    startTime: '09:00:00',
    stopTime: '09:30:00',
    durationSec: 1800,
    recordedAt: '2026-02-26T00:30:00.000Z',
    ...overrides,
  };
}

function deltaLine(op: 'upsert' | 'delete', recordedAt: string, payload: Record<string, unknown>): string {
  return `${JSON.stringify({
    schemaVersion: 1, op, entryId: `${DEVICE}:x:${recordedAt}`, deviceId: DEVICE,
    monthKey: '2026-02', dateKey: DAY, recordedAt, payload,
  })}\n`;
}

describe('tco list shows idle / running / done', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
    await box.writeTcorc({ vaultPath: '/v', deviceId: DEVICE });
  });
  afterEach(() => box.tearDown());

  const daily = async (): Promise<Array<Record<string, unknown>>> =>
    (await box.list(DAY)).filter(task => task.taskId === DAILY);

  it('an untouched task is idle with null times', async () => {
    expect(await daily()).toEqual([expect.objectContaining({
      state: 'idle', startTime: null, stopTime: null, actualMinutes: null, durationSec: null,
      instanceId: `${DAILY}::${DAY}`,
    })]);
  });

  it('a started task is running, in the slot it runs in', async () => {
    await box.start(DAILY, at(DAY, '13:05:07'));

    expect(await daily()).toEqual([expect.objectContaining({
      state: 'running', startTime: '13:05:07', stopTime: null, slotKey: '12:00-16:00', durationSec: null,
    })]);
  });

  it('a running record the plugin wrote (random instanceId, no taskId) matches by path', async () => {
    await box.writeJson(`${LOG}/running-task.json`, [{
      date: DAY, taskTitle: 'daily-task', taskPath: DAILY_PATH,
      startTime: at(DAY, '09:10:00').toISOString(), slotKey: '8:00-12:00', instanceId: 'plugin-random-id',
    }]);

    expect(await daily()).toEqual([expect.objectContaining({ state: 'running', instanceId: 'plugin-random-id' })]);
  });

  it('an execution in the snapshot makes the task done and replaces its idle row', async () => {
    await box.writeJson(SNAPSHOT, { taskExecutions: { [DAY]: [execution()] }, dailySummary: {}, meta: { revision: 3 } });

    expect(await daily()).toEqual([expect.objectContaining({
      state: 'done', instanceId: 'inst-a', startTime: '09:00:00', stopTime: '09:30:00', durationSec: 1800, actualMinutes: 30,
    })]);
  });

  it('two executions on one day list as two done rows', async () => {
    await box.writeJson(SNAPSHOT, {
      taskExecutions: { [DAY]: [execution(), execution({ instanceId: 'inst-b', startTime: '14:00:00', stopTime: '14:10:00', durationSec: 600 })] },
    });

    const rows = await daily();
    expect(rows.map(row => [row.state, row.instanceId, row.actualMinutes])).toEqual(
      expect.arrayContaining([['done', 'inst-a', 30], ['done', 'inst-b', 10]]),
    );
    expect(rows).toHaveLength(2);
  });

  it('a line only in tco\'s inbox (Obsidian closed, not folded yet) is done', async () => {
    await box.write(INBOX, deltaLine('upsert', '2026-02-26T00:30:00.000Z', execution({ recordedAt: undefined })));

    expect(await daily()).toEqual([expect.objectContaining({ state: 'done', instanceId: 'inst-a', durationSec: 1800 })]);
  });

  it('a line the plugin already folded into the snapshot is not counted twice', async () => {
    await box.writeJson(SNAPSHOT, { taskExecutions: { [DAY]: [execution()] } });
    await box.write(INBOX, deltaLine('upsert', '2026-02-26T00:30:00.000Z', execution({ recordedAt: undefined })));

    expect(await daily()).toHaveLength(1);
  });

  it('a later delete line cancels the execution', async () => {
    await box.write(INBOX,
      deltaLine('upsert', '2026-02-26T00:30:00.000Z', execution({ recordedAt: undefined })) +
      deltaLine('delete', '2026-02-26T01:00:00.000Z', { instanceId: 'inst-a', taskId: DAILY }));

    expect(await daily()).toEqual([expect.objectContaining({ state: 'idle' })]);
  });

  it('for one key the newer recordedAt wins over the snapshot', async () => {
    await box.writeJson(SNAPSHOT, { taskExecutions: { [DAY]: [execution()] } });
    await box.write(INBOX, deltaLine('upsert', '2026-02-26T00:10:00.000Z', execution({ recordedAt: undefined, durationSec: 60 })) +
    deltaLine('upsert', '2026-02-26T02:00:00.000Z', execution({ recordedAt: undefined, stopTime: '09:45:00', durationSec: 2700 })));

    expect(await daily()).toEqual([expect.objectContaining({ state: 'done', stopTime: '09:45:00', durationSec: 2700 })]);
  });

  it('snapshot entries are listed one per execution even when they share a key', async () => {
    await box.writeJson(SNAPSHOT, { taskExecutions: { [DAY]: [execution(), execution({ startTime: '14:00:00', stopTime: '14:10:00', durationSec: 600 })] } });

    expect((await daily()).map(row => row.durationSec)).toEqual(expect.arrayContaining([1800, 600]));
  });

  it('a line the plugin folded (processedCursor) is not read again, so a deletion made in Obsidian stays', async () => {
    await box.write(INBOX, deltaLine('upsert', '2026-02-26T00:30:00.000Z', execution({ recordedAt: undefined })));
    await box.writeJson(SNAPSHOT, { taskExecutions: { [DAY]: [] }, meta: { revision: 2, processedCursor: { [DEVICE]: 1 } } });

    expect(await daily()).toEqual([expect.objectContaining({ state: 'idle' })]);
  });

  it('lines past processedCursor are still read', async () => {
    await box.write(INBOX, deltaLine('upsert', '2026-02-26T00:30:00.000Z', execution({ recordedAt: undefined })) +
    deltaLine('upsert', '2026-02-26T05:00:00.000Z', execution({ recordedAt: undefined, instanceId: 'inst-b', startTime: '14:00:00', stopTime: '14:10:00', durationSec: 600 })));
    await box.writeJson(SNAPSHOT, { taskExecutions: { [DAY]: [] }, meta: { processedCursor: { [DEVICE]: 1 } } });

    expect(await daily()).toEqual([expect.objectContaining({ state: 'done', instanceId: 'inst-b' })]);
  });

  it('another device\'s inbox is left to the plugin', async () => {
    const other = `${LOG}/inbox/tc-dev-other/2026-02.jsonl`;
    await box.write(other, deltaLine('upsert', '2026-02-26T00:30:00.000Z', execution()));

    expect(await daily()).toEqual([expect.objectContaining({ state: 'idle' })]);
  });

  it('start → stop: the row goes idle → running → done', async () => {
    await box.start(DAILY, at(DAY, '09:00:00'));
    await box.stop(DAILY, at(DAY, '09:25:30'));

    expect(await daily()).toEqual([expect.objectContaining({
      state: 'done', instanceId: `${DAILY}::${DAY}`, startTime: '09:00:00', stopTime: '09:25:30', durationSec: 1530, actualMinutes: 25,
    })]);
  });
});
