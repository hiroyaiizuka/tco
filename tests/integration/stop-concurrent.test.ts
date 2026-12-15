import { readlinkSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { ExecutionSandbox, at, type CommandRun } from './execution-sandbox';
import { RUNNING, after, otherTimer, taskOfKind, timers, type PastTask } from './pastDayStart';
import { itWithPosixPermissions } from '../permissions';

/** Another writer reaches running-task.json after tco stop or tco reset has read it and before tco replaces it. */
describe('taking a timer away while others write the timers (LEV-521)', () => {
  const box = new ExecutionSandbox();
  let task: PastTask;

  beforeEach(async () => {
    await box.setUp();
    task = await taskOfKind(box, 'a task with target_date');
    await box.start(task.taskId, at(task.madeDay, '10:00:00'));
  });
  afterEach(() => box.tearDown());

  const save = (records: unknown[]): void => writeFileSync(box.path(RUNNING), JSON.stringify(records), 'utf-8');
  const commands: Array<[name: string, run: (time: string) => Promise<CommandRun>]> = [
    ['stop', time => box.stop(task.taskId, at(task.madeDay, time))],
    ['reset', time => box.reset(task.taskId, at(task.madeDay, time))],
  ];
  /** Another timer is saved each time tco comes to write, `times` times. */
  const changing = (times: number): void => {
    after('writeFile', RUNNING, () => {
      save([...timers(box), otherTimer(task.madeDay, `other ${times}`)]);
      if (times > 1) changing(times - 1);
    });
  };

  it.each(commands)('tco %s keeps a timer saved meanwhile', async (_name, run) => {
    changing(1);

    expect((await run('10:30:00')).body).toMatchObject({ success: true });
    expect(timers(box)).toEqual([otherTimer(task.madeDay, 'other 1')]);
  });

  it.each(commands)('tco %s does not bring back a timer taken away meanwhile', async (_name, run) => {
    const own = timers(box);
    save([...own, otherTimer(task.madeDay)]);
    after('writeFile', RUNNING, () => save(own));

    expect((await run('10:30:00')).body).toMatchObject({ success: true });
    expect(timers(box)).toEqual([]);
  });

  it.each(commands)('tco %s leaves a timer that was started again meanwhile', async (_name, run) => {
    const again = { ...timers(box)[0], startTime: at(task.madeDay, '10:29:00').toISOString() };
    after('writeFile', RUNNING, () => save([again]));

    expect((await run('10:30:00')).body).toMatchObject({ success: true });
    expect(timers(box)).toEqual([again]);
  });

  it.each(commands)('tco %s gives up after 10 changes, keeping every timer, and goes through when run again', async (name, run) => {
    changing(10);

    const failed = await run('10:30:00');

    expect(failed).toEqual({
      exitCode: 1,
      body: {
        success: false,
        error: `${RUNNING} kept changing, so tco took no timer out of it: the timer may still be running.` +
          (name === 'stop' ? ' The run is in the execution log already, with any comment.' : ''),
        code: 'conflict',
      },
    });
    expect(timers(box)).toHaveLength(11);

    expect((await run('10:31:00')).body).toMatchObject({ success: true });
    expect(timers(box)).toHaveLength(10);
    expect(timers(box).map(timer => timer.taskId)).not.toContain(task.taskId);
  });

  it('logs one execution, to the second stop, when the first one gave up', async () => {
    changing(10);
    await box.stop(task.taskId, at(task.madeDay, '10:30:00'));
    await box.stop(task.taskId, at(task.madeDay, '10:31:00'));

    const { body } = await box.log(task.madeDay, at(task.madeDay, '10:32:00'));

    expect(body.executions).toEqual([expect.objectContaining({ taskId: task.taskId, stopTime: '10:31:00' })]);
  });

  itWithPosixPermissions('tco start puts a file in the place of a link that leads nowhere', async () => {
    unlinkSync(box.path(RUNNING));
    symlinkSync('moved-away.json', box.path(RUNNING));
    expect(readlinkSync(box.path(RUNNING))).toBe('moved-away.json');

    expect((await box.start(task.taskId, at(task.madeDay, '11:00:00'))).body).toMatchObject({ success: true, alreadyRunning: false });

    expect((await lstat(box.path(RUNNING))).isFile()).toBe(true);
    expect(timers(box)).toEqual([expect.objectContaining({ taskId: task.taskId })]);
  });
});

/** running-task.json may hold ids tco does not write: an instanceId that is missing, empty or shared, a taskId that is no text. */
describe('taking a timer away by ids tco does not write (LEV-521)', () => {
  const box = new ExecutionSandbox();
  let task: PastTask;
  let own: Record<string, unknown>;

  beforeEach(async () => {
    await box.setUp();
    task = await taskOfKind(box, 'a task with target_date');
    await box.start(task.taskId, at(task.madeDay, '10:00:00'));
    [own] = timers(box);
  });
  afterEach(() => box.tearDown());

  const save = (records: unknown[]): void => writeFileSync(box.path(RUNNING), JSON.stringify(records), 'utf-8');
  const ANOTHER = { taskId: 'tc-task-another', taskTitle: 'another', taskPath: 'TaskChute/Task/another.md' };

  it.each([
    ['stop', 'an empty instanceId', { instanceId: '' }],
    ['stop', 'null for an instanceId', { instanceId: null }],
    ['stop', 'no instanceId', { instanceId: undefined }],
    ['stop', 'an empty instanceId and no taskId', { instanceId: '', taskId: undefined }],
    ['stop', 'one instanceId for both', { instanceId: 'shared' }],
    ['stop', 'one instanceId for both and no taskId', { instanceId: 'shared', taskId: undefined }],
    ['reset', 'an empty instanceId', { instanceId: '' }],
    ['reset', 'null for an instanceId', { instanceId: null }],
    ['reset', 'no instanceId', { instanceId: undefined }],
    ['reset', 'an empty instanceId and no taskId', { instanceId: '', taskId: undefined }],
  ] as const)('tco %s leaves another task\'s timer that began at the same moment, with %s', async (name, _ids, ids) => {
    const another = JSON.parse(JSON.stringify({ ...own, ...ANOTHER, ...ids })) as Record<string, unknown>;
    save([another, { ...own, ...ids }]);

    expect((await box[name](task.taskId, at(task.madeDay, '10:30:00'))).body).toMatchObject({ success: true });

    expect(timers(box)).toEqual([another]);
  });

  it.each([
    ['stop', 'an object', {}], ['stop', 'an array', []], ['reset', 'an object', {}], ['reset', 'an array', []],
  ] as const)('tco %s takes the timer away when its taskId is %s', async (name, _what, taskId) => {
    save([{ ...own, taskId }]);

    expect((await box[name](task.taskId, at(task.madeDay, '10:30:00'))).body).toMatchObject({ success: true });

    expect(timers(box)).toEqual([]);
  });
});
