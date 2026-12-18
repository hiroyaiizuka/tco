import { ExecutionSandbox, at } from './execution-sandbox';
import { RUNNING } from './pastDayStart';

const T = 'tc-task-daily-001';
const OTHER = 'tc-task-weekly-001';
const YESTERDAY = '2026-02-26';
const TODAY = '2026-02-27';

/** tco move registers the duplicate on the day moved to, and its timer keeps the day it was started on. */
describe('a duplicate that still runs since yesterday, of a task moved to today (LEV-569)', () => {
  const box = new ExecutionSandbox();
  let moved: string;

  beforeEach(async () => {
    await box.setUp();
    moved = String((await box.duplicate(T, at(YESTERDAY, '21:00:00'))).body.instanceId);
    await box.start(T, at(YESTERDAY, '22:00:00'), undefined, moved);
    await box.move(T, YESTERDAY, TODAY, at(TODAY, '09:00:00'));
  });
  afterEach(() => box.tearDown());

  it('is not taken for the own timer of the task by tco start while another duplicate runs today', async () => {
    const second = String((await box.duplicate(T, at(TODAY, '09:10:00'))).body.instanceId);
    await box.start(T, at(TODAY, '09:20:00'), undefined, second);

    const started = await box.start(T, at(TODAY, '09:30:00'));

    expect(started.body).toMatchObject({ success: true, alreadyRunning: false, instanceId: `${T}::${TODAY}` });
    const timers = await box.readJson<Array<{ instanceId: string }>>(RUNNING);
    expect(timers.map(timer => timer.instanceId)).toEqual([moved, second, `${T}::${TODAY}`]);
  });

  it('is not named by tco stop as the task running yesterday while another task runs today', async () => {
    await box.start(OTHER, at(TODAY, '09:20:00'), YESTERDAY);

    const stopped = await box.stop(T, at(TODAY, '09:30:00'));

    expect(stopped).toEqual({ exitCode: 1, body: { success: false, code: 'conflict', error: `Task ${T} is not running on ${TODAY}.` } });
  });
});
