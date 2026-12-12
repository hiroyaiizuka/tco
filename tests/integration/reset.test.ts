import { ExecutionSandbox, LOG, at } from './execution-sandbox';

const DAILY = 'tc-task-daily-001';
const DAILY_PATH = 'TaskChute/Task/daily-task.md';
const DAY = '2026-02-26';
const BASE_ID = `${DAILY}::${DAY}`;
const RUNNING = `${LOG}/running-task.json`;
const STATE = `${LOG}/2026-02-state.json`;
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
    deviceId: 'tc-dev-plugin',
    recordedAt: '2026-02-26T00:30:00.000Z',
    ...overrides,
  };
}

/** A snapshot the plugin wrote, with the day's executions already folded in. */
function snapshot(entries: Array<Record<string, unknown>>): Record<string, unknown> {
  return { taskExecutions: { [DAY]: entries }, dailySummary: {}, meta: { revision: 3, processedCursor: {} } };
}

async function inboxLines(box: ExecutionSandbox): Promise<Array<Record<string, unknown>>> {
  return (await box.readText(INBOX)).trimEnd().split('\n').map(line => JSON.parse(line) as Record<string, unknown>);
}

async function rowsOf(box: ExecutionSandbox, taskId = DAILY): Promise<Array<Record<string, unknown>>> {
  return (await box.list(DAY)).filter(row => row.taskId === taskId);
}

describe('tco reset', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
    await box.writeTcorc({ vaultPath: '/v', deviceId: DEVICE });
  });
  afterEach(() => box.tearDown());

  it('a running task: drops its running-task.json record, writes no log line, and lists idle', async () => {
    await box.start(DAILY, at(DAY, '09:00:00'));
    const now = at(DAY, '09:10:00');

    const run = await box.reset(DAILY, now);

    expect(run.exitCode).toBeUndefined();
    expect(run.body).toEqual({
      success: true,
      action: 'reset',
      taskId: DAILY,
      instanceId: BASE_ID,
      date: DAY,
      was: 'running',
      resetInstances: [{ instanceId: BASE_ID, was: 'running' }],
    });
    expect(await box.readJson(RUNNING)).toEqual([]);
    expect(box.exists(INBOX)).toBe(false);
    expect(await rowsOf(box)).toEqual([expect.objectContaining({ state: 'idle', instanceId: BASE_ID, startTime: null })]);
    // Poked: an open Obsidian reloads and restores no timer.
    expect((await box.readJson<{ metadata: { lastUpdated: string } }>(STATE)).metadata.lastUpdated).toBe(now.toISOString());
  });

  it('a done task: appends the plugin\'s delete line (only instanceId, taskId, taskPath) and lists idle', async () => {
    await box.start(DAILY, at(DAY, '09:00:00'));
    await box.stop(DAILY, at(DAY, '09:30:00'));
    const now = at(DAY, '10:00:00');

    const run = await box.reset(DAILY, now);

    expect(run.body).toEqual({
      success: true,
      action: 'reset',
      taskId: DAILY,
      instanceId: BASE_ID,
      date: DAY,
      was: 'done',
      resetInstances: [{ instanceId: BASE_ID, was: 'done' }],
    });
    const lines = await inboxLines(box);
    expect(lines).toHaveLength(2);
    // ExecutionLogDeltaWriter.appendEntry's record around removeTaskLogForInstanceOnDate's entry.
    expect(lines[1]).toEqual({
      schemaVersion: 1,
      op: 'delete',
      entryId: expect.stringMatching(new RegExp(`^${DEVICE}:${now.getTime().toString(36)}:[0-9a-z]{8}$`)),
      deviceId: DEVICE,
      monthKey: '2026-02',
      dateKey: DAY,
      recordedAt: now.toISOString(),
      payload: { instanceId: BASE_ID, taskId: DAILY, taskPath: DAILY_PATH },
    });
    expect(Object.keys(lines[1])).toEqual(['schemaVersion', 'op', 'entryId', 'deviceId', 'monthKey', 'dateKey', 'recordedAt', 'payload']);
    expect(Object.keys(lines[1].payload as object)).toEqual(['instanceId', 'taskId', 'taskPath']);
    expect(await rowsOf(box)).toEqual([expect.objectContaining({ state: 'idle', instanceId: BASE_ID, actualMinutes: null })]);
    expect(box.exists(SNAPSHOT)).toBe(false);
    expect((await box.readJson<{ metadata: { lastUpdated: string } }>(STATE)).metadata.lastUpdated).toBe(now.toISOString());
  });

  it('an execution the plugin already folded into the snapshot is taken off by the same delete line', async () => {
    await box.writeJson(SNAPSHOT, snapshot([execution()]));
    const before = await box.readText(SNAPSHOT);

    const run = await box.reset(DAILY, at(DAY, '10:00:00'));

    expect(run.body).toMatchObject({ was: 'done', instanceId: 'inst-a' });
    expect(await inboxLines(box)).toEqual([expect.objectContaining({
      op: 'delete', payload: { instanceId: 'inst-a', taskId: DAILY, taskPath: DAILY_PATH },
    })]);
    expect(await box.readText(SNAPSHOT)).toBe(before);
    expect(await rowsOf(box)).toEqual([expect.objectContaining({ state: 'idle' })]);
  });

  it('records the delete past an entry whose recordedAt is ahead of this clock, so the delete still wins', async () => {
    await box.writeJson(SNAPSHOT, snapshot([execution({ recordedAt: '2026-02-26T05:00:00.250Z' })]));

    await box.reset(DAILY, new Date('2026-02-26T04:00:00.000Z'));

    expect((await inboxLines(box))[0].recordedAt).toBe('2026-02-26T05:00:01.000Z');
    expect(await rowsOf(box)).toEqual([expect.objectContaining({ state: 'idle' })]);
  });

  it('a running and a done instance on the same day: both go back, running first', async () => {
    await box.writeJson(SNAPSHOT, snapshot([execution()]));
    await box.writeJson(RUNNING, [{
      date: DAY, taskTitle: 'daily-task', taskPath: DAILY_PATH, startTime: at(DAY, '10:00:00').toISOString(),
      slotKey: '8:00-12:00', instanceId: 'inst-b', isRoutine: false, taskId: DAILY,
    }]);
    expect((await rowsOf(box)).map(row => row.state).sort()).toEqual(['done', 'running']);

    const run = await box.reset(DAILY, at(DAY, '10:30:00'));

    expect(run.body).toMatchObject({
      instanceId: 'inst-b',
      was: 'running',
      resetInstances: [{ instanceId: 'inst-b', was: 'running' }, { instanceId: 'inst-a', was: 'done' }],
    });
    expect(await box.readJson(RUNNING)).toEqual([]);
    expect(await inboxLines(box)).toEqual([expect.objectContaining({ op: 'delete', payload: expect.objectContaining({ instanceId: 'inst-a' }) })]);
    expect(await rowsOf(box)).toEqual([expect.objectContaining({ state: 'idle' })]);
  });

  it('a running row that carries a logged execution\'s instanceId also takes that execution off the log', async () => {
    await box.writeJson(SNAPSHOT, snapshot([execution()]));
    await box.writeJson(RUNNING, [{
      date: DAY, taskTitle: 'daily-task', taskPath: DAILY_PATH, startTime: at(DAY, '10:00:00').toISOString(),
      slotKey: '8:00-12:00', instanceId: 'inst-a', isRoutine: false, taskId: DAILY,
    }]);

    const run = await box.reset(DAILY, at(DAY, '10:30:00'));

    expect(run.body).toMatchObject({ was: 'running', resetInstances: [{ instanceId: 'inst-a', was: 'running' }] });
    expect(await box.readJson(RUNNING)).toEqual([]);
    expect(await inboxLines(box)).toEqual([expect.objectContaining({ op: 'delete', payload: expect.objectContaining({ instanceId: 'inst-a' }) })]);
    expect(await rowsOf(box)).toEqual([expect.objectContaining({ state: 'idle' })]);
  });

  it('two runs that day: refuses without --instance and names both, then resets only the one named', async () => {
    await box.writeJson(SNAPSHOT, snapshot([
      execution(),
      execution({ instanceId: 'inst-b', startTime: '13:00:00', stopTime: '13:20:00', durationSec: 1200 }),
    ]));

    const refused = await box.reset(DAILY, at(DAY, '14:00:00'));

    expect(refused.exitCode).toBe(1);
    expect(refused.body.success).toBe(false);
    expect(refused.body.error).toContain('--instance');
    expect(refused.body.error).toContain('inst-a (done 09:00:00-09:30:00)');
    expect(refused.body.error).toContain('inst-b (done 13:00:00-13:20:00)');
    expect(box.exists(INBOX)).toBe(false);

    const run = await box.reset(DAILY, at(DAY, '14:00:00'), { instance: 'inst-b' });

    expect(run.body).toMatchObject({ instanceId: 'inst-b', was: 'done', resetInstances: [{ instanceId: 'inst-b', was: 'done' }] });
    expect((await rowsOf(box)).map(row => [row.instanceId, row.state])).toEqual([['inst-a', 'done']]);
  });

  it('an --instance the day does not have is refused with the instances it has', async () => {
    await box.writeJson(SNAPSHOT, snapshot([execution()]));

    const run = await box.reset(DAILY, at(DAY, '10:00:00'), { instance: 'inst-x' });

    expect(run.exitCode).toBe(1);
    expect(run.body.error).toBe(`No instance inst-x of ${DAILY} on ${DAY}. Instances: inst-a (done 09:00:00-09:30:00).`);
  });

  it('an idle task: nothing to reset, exit 0, and nothing is written', async () => {
    const stateBefore = await box.readText(STATE);

    const run = await box.reset(DAILY, at(DAY, '10:00:00'));

    expect(run.exitCode).toBeUndefined();
    expect(run.body).toEqual({
      success: true, action: 'reset', taskId: DAILY, instanceId: BASE_ID, date: DAY, was: 'idle', resetInstances: [],
    });
    expect(await box.readText(STATE)).toBe(stateBefore);
    expect(box.exists(RUNNING)).toBe(false);
    expect(box.exists(INBOX)).toBe(false);
  });

  it('is idempotent: a second reset finds the task idle', async () => {
    await box.start(DAILY, at(DAY, '09:00:00'));
    await box.stop(DAILY, at(DAY, '09:30:00'));
    await box.reset(DAILY, at(DAY, '10:00:00'));

    const again = await box.reset(DAILY, at(DAY, '10:01:00'));

    expect(again.exitCode).toBeUndefined();
    expect(again.body).toMatchObject({ was: 'idle', resetInstances: [] });
    expect(await inboxLines(box)).toHaveLength(2);
  });

  it('a task deleted from the day is not reset; it says to restore it first', async () => {
    await box.start(DAILY, at(DAY, '09:00:00'));
    await box.stop(DAILY, at(DAY, '09:30:00'));
    await box.delete(DAILY, DAY);
    const linesBefore = await box.readText(INBOX);

    const run = await box.reset(DAILY, at(DAY, '10:00:00'));

    expect(run.exitCode).toBe(1);
    expect(run.body.error).toContain(`tco restore ${DAILY} --date ${DAY}`);
    expect(await box.readText(INBOX)).toBe(linesBefore);
  });

  it('a deleted instance named with --instance is not reset either', async () => {
    await box.writeJson(SNAPSHOT, snapshot([execution()]));
    const state = await box.readJson<{ days: Record<string, { deletedInstances: unknown[] }> }>(STATE);
    state.days[DAY].deletedInstances.push({ instanceId: 'inst-a', path: DAILY_PATH, deletionType: 'temporary', deletedAt: 1 });
    await box.writeJson(STATE, state);

    const run = await box.reset(DAILY, at(DAY, '10:00:00'), { instance: 'inst-a' });

    expect(run.exitCode).toBe(1);
    expect(run.body.error).toContain('tco restore');
    expect(box.exists(INBOX)).toBe(false);
  });

  it('refuses a done execution without an instanceId, which a delete line cannot reach', async () => {
    await box.writeJson(SNAPSHOT, snapshot([execution({ instanceId: undefined })]));

    const run = await box.reset(DAILY, at(DAY, '10:00:00'));

    expect(run.exitCode).toBe(1);
    expect(run.body.error).toContain('has no instanceId');
    expect(box.exists(INBOX)).toBe(false);
  });

  it('an unknown task is exit 1', async () => {
    const run = await box.reset('tc-task-nope', at(DAY, '10:00:00'));

    expect(run.exitCode).toBe(1);
    expect(run.body).toEqual({ success: false, error: 'Task not found: tc-task-nope', code: 'not_found' });
  });

  it('a timer the board matches by taskId (record without instanceId, old path) is the one removed', async () => {
    await box.writeJson(RUNNING, [{
      date: DAY, taskTitle: 'old name', taskPath: 'TaskChute/Task/old name.md', startTime: at(DAY, '09:00:00').toISOString(), taskId: DAILY,
    }]);
    expect(await rowsOf(box)).toEqual([expect.objectContaining({ state: 'running' })]);

    const run = await box.reset(DAILY, at(DAY, '09:10:00'));

    expect(run.body).toMatchObject({ was: 'running' });
    expect(await box.readJson(RUNNING)).toEqual([]);
  });

  it('a task idle on the day but running on the day before (started before midnight) points to that date', async () => {
    await box.writeJson(RUNNING, [{
      date: '2026-02-25', taskTitle: 'daily-task', taskPath: DAILY_PATH, startTime: at('2026-02-25', '23:50:00').toISOString(),
      instanceId: `${DAILY}::2026-02-25`, taskId: DAILY,
    }]);

    const run = await box.reset(DAILY, at(DAY, '00:10:00'));

    expect(run.exitCode).toBe(1);
    expect(run.body.error).toBe(`Task ${DAILY} is idle on ${DAY} but running on 2026-02-25. Pass --date 2026-02-25.`);
    expect(await box.readJson(RUNNING)).toHaveLength(1);

    const there = await box.reset(DAILY, at(DAY, '00:10:00'), { date: '2026-02-25' });
    expect(there.body).toMatchObject({ was: 'running', date: '2026-02-25' });
    expect(await box.readJson(RUNNING)).toEqual([]);
  });

  it('checks every row before writing: a row it must refuse leaves the other row untouched', async () => {
    await box.writeJson(SNAPSHOT, snapshot([execution({ recordedAt: 'not a date' })]));
    await box.writeJson(RUNNING, [{
      date: DAY, taskTitle: 'daily-task', taskPath: DAILY_PATH, startTime: at(DAY, '10:00:00').toISOString(),
      slotKey: '8:00-12:00', instanceId: 'inst-b', isRoutine: false, taskId: DAILY,
    }]);
    const stateBefore = await box.readText(STATE);

    const run = await box.reset(DAILY, at(DAY, '10:30:00'));

    expect(run.exitCode).toBe(1);
    expect(await box.readJson(RUNNING)).toHaveLength(1);
    expect(box.exists(INBOX)).toBe(false);
    expect(await box.readText(STATE)).toBe(stateBefore);
  });

  it('--instance removes only that instance\'s timer, not an older record without an instanceId on the same note', async () => {
    const legacy = { date: DAY, taskTitle: 'daily-task', taskPath: DAILY_PATH, startTime: at(DAY, '09:00:00').toISOString() };
    await box.writeJson(RUNNING, [legacy, {
      date: DAY, taskTitle: 'daily-task', taskPath: DAILY_PATH, startTime: at(DAY, '10:00:00').toISOString(), instanceId: 'dup-1', taskId: DAILY,
    }]);
    expect((await rowsOf(box)).map(row => [row.instanceId, row.state])).toEqual(expect.arrayContaining([['dup-1', 'running'], [BASE_ID, 'running']]));

    const run = await box.reset(DAILY, at(DAY, '10:30:00'), { instance: 'dup-1' });

    expect(run.body).toMatchObject({ was: 'running', resetInstances: [{ instanceId: 'dup-1', was: 'running' }] });
    expect(await box.readJson(RUNNING)).toEqual([legacy]);
  });

  it('--instance naming an idle row is answered for that day even when a timer runs on another date', async () => {
    await box.writeJson(RUNNING, [{
      date: '2026-02-25', taskTitle: 'daily-task', taskPath: DAILY_PATH, startTime: at('2026-02-25', '23:50:00').toISOString(),
      instanceId: `${DAILY}::2026-02-25`, taskId: DAILY,
    }]);

    const run = await box.reset(DAILY, at(DAY, '00:10:00'), { instance: BASE_ID });

    expect(run.exitCode).toBeUndefined();
    expect(run.body).toMatchObject({ was: 'idle', instanceId: BASE_ID, resetInstances: [] });
  });

  it('a legacy execution without an instanceId and a tco run share taskId::date: refuses to guess which one', async () => {
    await box.writeJson(SNAPSHOT, snapshot([
      execution({ instanceId: undefined }),
      execution({ instanceId: BASE_ID, startTime: '13:00:00', stopTime: '13:20:00', durationSec: 1200 }),
    ]));

    const run = await box.reset(DAILY, at(DAY, '14:00:00'), { instance: BASE_ID });

    expect(run.exitCode).toBe(1);
    expect(run.body.error).toContain(`2 instances named ${BASE_ID}`);
    expect(box.exists(INBOX)).toBe(false);
  });

  it('a second entry with the row\'s instanceId but other times is still a shared id: refused, nothing written', async () => {
    // The 11:00 entry has no taskId and another title, so it is not a row of this task; a delete for inst-a might reach it first.
    await box.writeJson(SNAPSHOT, snapshot([
      execution({ taskId: undefined, taskTitle: 'renamed', taskPath: 'TaskChute/Task/renamed.md', startTime: '11:00:00', stopTime: '12:00:00' }),
      execution(),
    ]));

    const run = await box.reset(DAILY, at(DAY, '13:00:00'), { instance: 'inst-a' });

    expect(run.exitCode).toBe(1);
    expect(run.body.error).toContain('share the instanceId inst-a');
    expect(box.exists(INBOX)).toBe(false);
  });

  it('a routine moved off the day (hidden, not deleted) is refused without sending to tco restore', async () => {
    const state = await box.readJson<{ days: Record<string, { hiddenRoutines: unknown[] }> }>(STATE);
    state.days[DAY].hiddenRoutines.push({ path: 'TaskChute/Task/routine-task.md', instanceId: null, hiddenAt: 5 });
    await box.writeJson(STATE, state);

    const run = await box.reset('tc-task-routine-001', at(DAY, '10:00:00'));

    expect(run.exitCode).toBe(1);
    expect(run.body.error).toContain(`is hidden on ${DAY}`);
    expect(run.body.error).not.toContain('tco restore');
  });

  it('an unknown task with --instance is "Task not found", not "no such instance"', async () => {
    const run = await box.reset('tc-task-nope', at(DAY, '10:00:00'), { instance: 'x' });

    expect(run.body).toEqual({ success: false, error: 'Task not found: tc-task-nope', code: 'not_found' });
  });

  it('a running-task.json it cannot read is reported, not taken as idle', async () => {
    await box.write(RUNNING, '{ not json');

    const run = await box.reset(DAILY, at(DAY, '10:00:00'));

    expect(run.exitCode).toBe(1);
    expect(run.body.error).toContain('Failed to parse');
  });

  it('only resets the date given: a run on another day stays', async () => {
    await box.start(DAILY, at(DAY, '09:00:00'));
    await box.stop(DAILY, at(DAY, '09:30:00'));

    const run = await box.reset(DAILY, at('2026-02-27', '09:00:00'), { date: DAY });

    expect(run.body).toMatchObject({ date: DAY, was: 'done' });
    expect((await inboxLines(box))[1]).toMatchObject({ op: 'delete', dateKey: DAY, monthKey: '2026-02' });
  });
});
