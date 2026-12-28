import { readFileSync, writeFileSync } from 'node:fs';
import { ExecutionSandbox, LOG, at } from './execution-sandbox';
import { RUNNING, after, fileAt, otherTimer, taskOfKind, timers, type PastTask } from './pastDayStart';

/**
 * tco reset writes the line that takes a finished run out of the log before it takes the timer away, so a reset that
 * answers `conflict` has the first done and not the second. Here the task and its duplicate both ran and were stopped,
 * and the timer of the one being reset is back in running-task.json, as a stop that could not take it out leaves it.
 */
describe('tco reset of a finished run whose timer another writer changes meanwhile (LEV-528)', () => {
  const box = new ExecutionSandbox();
  let task: PastTask;
  let own: string;
  let duplicate: string;
  const timerOf: Record<string, Record<string, unknown>> = {};

  const now = (time: string): Date => at(task.madeDay, time);
  const runs = async (): Promise<unknown[]> => {
    const { body } = await box.log(task.madeDay, now('12:00:00'));
    return (body.executions as Array<Record<string, unknown>>).map(run => [run.instanceId, run.stopTime, run.executionComment]);
  };

  /** Run the task's own row, or its duplicate's, for half an hour. */
  async function runOnce(hour: string, instance?: string): Promise<string> {
    const { body } = await box.start(task.taskId, now(`${hour}:00:00`), undefined, instance);
    const instanceId = String(body.instanceId);
    [timerOf[instanceId]] = timers(box);
    await box.stop(task.taskId, now(`${hour}:30:00`), undefined, { comment: `the summary of ${hour}` }, instance);
    return instanceId;
  }

  beforeEach(async () => {
    await box.setUp();
    task = await taskOfKind(box, 'a task with target_date');
    own = await runOnce('09');
    duplicate = String((await box.duplicate(task.taskId, now('09:45:00'))).body.instanceId);
    await runOnce('10', duplicate);
  });
  afterEach(() => box.tearDown());

  it.each([
    { target: 'the task', what: 'its note is renamed', changed: { taskTitle: 'renamed', taskPath: 'TaskChute/Task/renamed.md' } },
    { target: 'the task', what: 'its timer is moved to another day', changed: { date: '2020-01-01' } },
    { target: 'the duplicate', what: 'its note is renamed', changed: { taskTitle: 'renamed', taskPath: 'TaskChute/Task/renamed.md' } },
    { target: 'the duplicate', what: 'its timer is moved to another day', changed: { date: '2020-01-01' } },
  ].flatMap(form => [
    { ...form, when: 'after the list is read', step: 'readFile' } as const,
    { ...form, when: 'at the save', step: 'writeFile' } as const,
  ]))('takes only the run of $target out of the log, and leaves the timer, when $what $when', async ({ target, step, changed }) => {
    const [reset, instance] = target === 'the task' ? [own, undefined] : [duplicate, duplicate];
    const ownRun = [own, '09:30:00', 'the summary of 09'];
    const duplicateRun = [duplicate, '10:30:00', 'the summary of 10'];
    expect(await runs()).toEqual([ownRun, duplicateRun]);
    writeFileSync(box.path(RUNNING), JSON.stringify([otherTimer(task.madeDay), timerOf[reset]]), 'utf-8');
    const state = `${LOG}/${task.madeDay.slice(0, 7)}-state.json`;
    const stateBefore = fileAt(box, state);
    const text = `${JSON.stringify([otherTimer(task.madeDay), { ...timerOf[reset], ...changed }])}\n`;
    const writer = after(step, RUNNING, () => writeFileSync(box.path(RUNNING), text, 'utf-8'));

    const failed = await box.reset(task.taskId, now('11:00:00'), { instance });

    expect(writer.ran).toBe(true);
    expect(failed).toEqual({
      exitCode: 1,
      body: {
        success: false,
        error: `${RUNNING} kept changing, so tco took no timer out of it: the timer may still be running.` +
          ' The run that was in the execution log is out of it already, with any comment.',
        code: 'conflict',
      },
    });
    expect(await runs()).toEqual([target === 'the task' ? duplicateRun : ownRun]);
    expect(readFileSync(box.path(RUNNING), 'utf-8')).toBe(text);
    expect(fileAt(box, state)).toEqual(stateBefore);
  });
});
