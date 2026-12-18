import { ExecutionSandbox, at } from './execution-sandbox';
import { after } from './pastDayStart';

const DAY = '2026-02-26';
const NOTE = 'TaskChute/Task/読み込み中.md';
const ID = 'tc-task-while-loading-001';
const now = at(DAY, '11:00:00');

/** Another process runs tco stop (the log first, then the timer) while tco is still reading the day's task notes. */
describe('a task that ends while tco reads the task notes (LEV-569)', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
    await box.write(NOTE, ['---', `taskId: ${ID}`, 'tags: [task]', `target_date: '${DAY}'`, '---', '', 'body', ''].join('\n'));
  });
  afterEach(() => box.tearDown());

  const start = async (time: string, instance?: string): Promise<unknown> =>
    (await box.services()).taskExecutionService.start(ID, DAY, at(DAY, time), instance, false);
  const stop = async (time: string, instance?: string): Promise<unknown> =>
    (await box.services()).taskExecutionService.stop(ID, DAY, at(DAY, time), {}, instance);
  /** Runs `act` once, right after tco's first read of the note; `files` is the disk as `act` left it. */
  const whileNotesAreRead = (act: () => Promise<unknown>): { files?: Awaited<ReturnType<ExecutionSandbox['files']>> } => {
    const left: ReturnType<typeof whileNotesAreRead> = {};
    after('readFile', NOTE, async () => {
      await act();
      left.files = await box.files();
    });
    return left;
  };
  const alreadyDone = { exitCode: 1, body: { success: false, code: 'conflict', error: expect.stringContaining('is already done on') as string } };

  it('is done in tco list', async () => {
    await start('10:00:00');
    const left = whileNotesAreRead(() => stop('10:30:00'));

    const rows = (await box.list(DAY)).filter(row => row.taskId === ID);

    expect(left.files).toBeDefined();
    expect(rows).toEqual([expect.objectContaining({ state: 'done' })]);
  });

  it('is not started again when it is a duplicate\'s row', async () => {
    const instance = String((await box.duplicate(ID, at(DAY, '09:00:00'))).body.instanceId);
    await start('10:00:00', instance);
    const left = whileNotesAreRead(() => stop('10:30:00', instance));

    expect(await box.start(ID, now, undefined, instance)).toMatchObject(alreadyDone);
    expect(left.files).toBeDefined();
    expect(await box.files()).toEqual(left.files);
  });

  // tco start looks for the task's own timer before it reads the notes, so only a run that also began meanwhile is missed.
  it('is not started again when it began meanwhile too', async () => {
    const left = whileNotesAreRead(async () => {
      await start('10:00:00');
      await stop('10:30:00');
    });

    expect(await box.start(ID, now)).toMatchObject(alreadyDone);
    expect(left.files).toBeDefined();
    expect(await box.files()).toEqual(left.files);
  });
});
