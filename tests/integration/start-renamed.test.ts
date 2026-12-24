import { rename } from 'node:fs/promises';
import { ExecutionSandbox, LOG, at } from './execution-sandbox';

const DAILY = 'tc-task-daily-001';
const NOTE = 'TaskChute/Task/daily-task.md';
const RENAMED = 'TaskChute/Task/renamed.md';
const DAY = '2026-02-26';
const OWN_ID = `${DAILY}::${DAY}`;
const ALREADY_DONE = `Task ${DAILY} is already done on ${DAY}. To run it once more, duplicate it and start the duplicate:\n` +
  `  tco duplicate ${DAILY}\n  tco start ${DAILY} --instance <instanceId printed by duplicate>`;

/** LEV-702: a note renamed outside Obsidian after its run leaves an idle row beside the done one, both with the same instanceId. */
describe('tco start of a task whose note was renamed after its run', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

  const renameNote = (): Promise<void> => rename(box.path(NOTE), box.path(RENAMED));
  const run = async (comment: string, hour: string, instance?: string): Promise<void> => {
    expect((await box.start(DAILY, at(DAY, `${hour}:00:00`), undefined, instance)).body).toMatchObject({ success: true, alreadyRunning: false });
    expect((await box.stop(DAILY, at(DAY, `${hour}:30:00`), undefined, { comment }, instance)).body).toMatchObject({ success: true });
  };
  const logged = async (): Promise<unknown[]> => {
    const { executions } = (await box.log(DAY, at(DAY, '23:00:00'))).body;
    return (executions as Array<Record<string, unknown>>).map(entry => [entry.instanceId, entry.startTime, entry.executionComment]);
  };

  it.each([
    ['a task', 'target_date: "2026-02-26"'],
    ['a daily routine', 'isRoutine: true\nroutine_type: daily\nroutine_start: "2026-01-01"'],
  ])('refuses %s as before the rename, and keeps the run', async (_kind, frontmatter) => {
    await box.write(NOTE, (await box.readText(NOTE)).replace('target_date: "2026-02-26"', frontmatter));
    await run('first', '09');
    await renameNote();
    const before = await box.files();

    const again = await box.start(DAILY, at(DAY, '10:00:00'));

    expect(again).toEqual({ exitCode: 1, body: { success: false, code: 'conflict', error: ALREADY_DONE } });
    expect(await box.files()).toEqual(before);
    expect(await logged()).toEqual([[OWN_ID, '09:00:00', 'first']]);
  });

  it('runs once more by what the error says, and keeps both runs', async () => {
    await run('first', '09');
    await renameNote();

    const { instanceId } = (await box.duplicate(DAILY, at(DAY, '10:00:00'))).body as { instanceId: string };
    expect(String((await box.start(DAILY, at(DAY, '10:00:00'))).body.error))
      .toBe(`Task ${DAILY} is already done on ${DAY}. Start the duplicate waiting there: tco start ${DAILY} --instance ${instanceId}`);
    await run('second', '10', instanceId);

    expect(await logged()).toEqual([[OWN_ID, '09:00:00', 'first'], [instanceId, '10:00:00', 'second']]);
  });

  it('starts beside a run timed in Obsidian, whose instanceId is another', async () => {
    const pluginId = `${NOTE}_${DAY}_1772064000000_abc`;
    await box.writeJson(`${LOG}/2026-02-tasks.json`, { taskExecutions: { [DAY]: [{
      taskTitle: 'daily-task', taskPath: NOTE, taskId: DAILY, instanceId: pluginId,
      slotKey: '8:00-12:00', startTime: '08:00:00', stopTime: '08:30:00', executionComment: 'in Obsidian',
    }] } });
    await renameNote();

    await run('second', '10');

    expect(await logged()).toEqual([[pluginId, '08:00:00', 'in Obsidian'], [OWN_ID, '10:00:00', 'second']]);
  });

  it('starts after the run was reset', async () => {
    await run('first', '09');
    await renameNote();
    expect((await box.reset(DAILY, at(DAY, '09:40:00'))).body).toMatchObject({ success: true, was: 'done' });

    await run('second', '10');

    expect(await logged()).toEqual([[OWN_ID, '10:00:00', 'second']]);
  });

  it('starts from a past day it ran on, under the instanceId of today', async () => {
    await run('first', '09');
    await renameNote();

    const next = await box.start(DAILY, at('2026-02-27', '10:00:00'), DAY);

    expect(next.body).toMatchObject({ success: true, date: '2026-02-27', instanceId: `${DAILY}::2026-02-27` });
    expect(await logged()).toEqual([[OWN_ID, '09:00:00', 'first']]);
  });
});
