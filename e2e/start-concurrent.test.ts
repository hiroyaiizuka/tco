import { appendFileSync, chmodSync, readFileSync } from 'node:fs';
import { HeldTcoSandbox, KINDS, parsed, type HeldRun, type Timer } from './heldTco';
import { itWithPosixPermissions } from '../tests/permissions';

jest.setTimeout(60_000);

/** tco processes at once, each held between its own steps and let go in a given order. */
describe.each(KINDS)('tco start while another tco writes: %s of yesterday (CLI E2E, LEV-521)', (kind, frontmatter) => {
  let box: HeldTcoSandbox;

  beforeEach(() => {
    box = new HeldTcoSandbox(frontmatter);
  });
  afterEach(() => box.dispose());

  const startPast = (): string[] => ['start', box.taskId, '--date', box.yesterday];
  const otherTimer = (): Timer => ({
    date: box.today, taskTitle: 'other', taskPath: 'TaskChute/Task/other.md', startTime: new Date().toISOString(), instanceId: 'other', futureField: 1,
  });
  const ownTimers = (): Timer[] => box.timers().filter(timer => timer.taskId === box.taskId);

  /** One timer is left, which `won` says it started and `lost` says runs already, and the task is on today only. */
  const expectOneStart = async (won: HeldRun, lost: HeldRun): Promise<void> => {
    const [wonRun, lostRun] = [parsed(await won.exit), parsed(await lost.exit)];
    expect(ownTimers()).toEqual([expect.objectContaining({ date: box.today, instanceId: `${box.taskId}::${box.today}` })]);
    expect([wonRun, lostRun]).toMatchObject([
      { success: true, alreadyRunning: false, date: box.today },
      { success: true, alreadyRunning: true, date: box.today, startTime: wonRun.startTime },
    ]);
    expect(box.targetDates()).toEqual([`target_date: '${box.today}'`]);
    expect(box.states(box.yesterday)).toEqual([]);
    expect(box.states(box.today)).toEqual(['running']);
    expect(box.hidden()).toEqual([]);
  };

  // A start held at "timer" keeps the timers lock, so the other waits 2 seconds, breaks the lock and goes on.
  // The tests that hold both there thus also show that the check of the file's version alone keeps one timer.
  it.each([
    ['the first, without a timers file', 0, false],
    ['the second, without a timers file', 1, false],
    ['the first, with another task\'s timer', 0, true],
    ['the second, with another task\'s timer', 1, true],
  ])('keeps one timer when two starts have read the timers and then write one after the other: %s', async (_which, ahead, withOther) => {
    const others = withOther ? [otherTimer()] : [];
    if (withOther) box.writeTimers(others);
    const runs = [box.hold(['timer'], ...startPast()), box.hold(['timer'], ...startPast())];
    for (const run of runs) await run.reaches('timer');
    const [won, lost] = [runs[ahead], runs[1 - ahead]];

    won.letGo('timer');
    await won.exit;
    lost.letGo('timer');

    await expectOneStart(won, lost);
    expect(box.timers().slice(0, -1)).toEqual(others);
  });

  it('keeps one timer when the second goes on before the first has written the note', async () => {
    const won = box.hold(['timer', 'note'], ...startPast());
    const lost = box.hold(['timer'], ...startPast());
    await won.reaches('timer');
    await lost.reaches('timer');

    won.letGo('timer');
    await won.reaches('note');
    lost.letGo('timer');
    await lost.exit;
    won.letGo('note');

    await expectOneStart(won, lost);
  });

  it('keeps one timer when a whole start comes after the other has read the lists and the note', async () => {
    const lost = box.hold(['checked'], ...startPast());
    await lost.reaches('checked');
    const won = box.hold([], ...startPast());
    await won.exit;

    lost.letGo('checked');

    await expectOneStart(won, lost);
  });

  if (kind === 'a routine') {
    it('keeps one timer when today\'s own row is started after a start from yesterday has read today\'s list', async () => {
      const past = box.hold(['checked'], ...startPast());
      await past.reaches('checked');
      const own = box.json('start', box.taskId);

      past.letGo('checked');
      const run = parsed(await past.exit);

      expect(own).toMatchObject({ success: true, alreadyRunning: false });
      expect(ownTimers()).toHaveLength(1);
      expect(run).toMatchObject({ success: true, alreadyRunning: true, startTime: own.startTime });
      expect(box.targetDates()).toEqual([]);
    });
  }

  it('keeps both timers when two tasks are started at once', async () => {
    const other = box.json('add', '別の仕事');
    const first = box.hold(['timer'], ...startPast());
    const second = box.hold(['timer'], 'start', String(other.taskId));
    await first.reaches('timer');
    await second.reaches('timer');

    first.letGo('timer');
    expect(parsed(await first.exit)).toMatchObject({ success: true, alreadyRunning: false });
    second.letGo('timer');
    expect(parsed(await second.exit)).toMatchObject({ success: true, alreadyRunning: false });

    expect(box.timers().map(timer => timer.taskId)).toEqual([box.taskId, other.taskId]);
  });

  it('does not bring back a timer its start took back while another task\'s start had read it', async () => {
    const other = box.json('add', '別の仕事');
    const past = box.hold(['note'], ...startPast());
    await past.reaches('note');
    const second = box.hold(['timer'], 'start', String(other.taskId));
    await second.reaches('timer');

    appendFileSync(box.note, 'a line another writer saved\n');
    past.letGo('note');
    expect(parsed(await past.exit)).toMatchObject({ success: false, code: 'conflict' });
    expect(box.timers()).toEqual([]);
    second.letGo('timer');
    expect(parsed(await second.exit)).toMatchObject({ success: true, alreadyRunning: false });

    expect(box.timers().map(timer => timer.taskId)).toEqual([other.taskId]);
    expect(box.states(box.today)).not.toContain('running');
  });

  it('says of a timer that a killed start left only that it did not add it, and does not say to reset it', async () => {
    const past = box.hold(['note'], ...startPast());
    await past.reaches('note');
    expect(box.json('reset', box.taskId, '--date', box.today)).toMatchObject({ success: true, was: 'running' });
    expect(box.runKilled(...startPast()).stdout).toBe('');
    const left = box.timers();
    appendFileSync(box.note, 'a line another writer saved\n');

    past.letGo('note');
    const run = parsed(await past.exit);

    expect(run).toMatchObject({ success: false, code: 'conflict' });
    expect(run.error).toContain(`a timer of ${box.taskId} that this start did not add is there`);
    expect(run.error).not.toMatch(/tco reset|success|succeeded|may still be running/u);
    expect(left).toHaveLength(1);
    expect(box.timers()).toEqual(left);
  });

  itWithPosixPermissions('says why it cannot tell whether its timer is gone when it may not look into the Log folder', async () => {
    const logs = box.sandbox.path('TaskChute', 'Log');
    const past = box.hold(['note'], ...startPast());
    await past.reaches('note');
    const left = box.timers();
    appendFileSync(box.note, 'a line another writer saved\n');

    chmodSync(logs, 0o600);
    past.letGo('note');
    const run = parsed(await past.exit.finally(() => chmodSync(logs, 0o755)));

    expect(run).toMatchObject({ success: false, code: 'io_error' });
    expect(run.error).toContain('EACCES');
    expect(run.error).toContain(`A timer of ${box.taskId} may still be running in TaskChute/Log/running-task.json`);
    expect(run.error).not.toMatch(/any more|no longer/u);
    expect(box.timers()).toEqual(left);
    expect(readFileSync(box.note, 'utf8')).toContain('a line another writer saved');
  });
});
