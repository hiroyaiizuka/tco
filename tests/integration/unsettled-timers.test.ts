import { writeFileSync } from 'node:fs';
import { ExecutionSandbox, LOG, at, type CommandRun } from './execution-sandbox';
import { cli } from './externalHarness';
import { after, RUNNING, timers } from './pastDayStart';

const DAILY = 'tc-task-daily-001';
const OTHER = 'tc-task-weekly-001';
const DAY = '2026-02-26';
const DEVICE = 'tc-dev-tco-test';
const INBOX = `${LOG}/inbox/${DEVICE}/2026-02.jsonl`;
const NOW = at(DAY, '10:00:00');

/** What a reader sees while another program writes running-task.json over in place. */
const UNSETTLED: Array<[name: string, cut: (whole: string) => string]> = [
  ['empty', () => ''],
  ['cut short', whole => whole.slice(0, whole.length / 2)],
];

describe('running-task.json read while another program writes it (LEV-533)', () => {
  const box = new ExecutionSandbox();
  let whole: string;

  /** The task's run is in the log with a comment, and its timer is in the file all the same. */
  beforeEach(async () => {
    await box.setUp();
    await box.writeTcorc({ vaultPath: '/v', deviceId: DEVICE });
    await box.start(DAILY, at(DAY, '09:00:00'));
    whole = await box.readText(RUNNING);
    await box.stop(DAILY, at(DAY, '09:30:00'), undefined, { comment: 'memo' });
    await box.write(RUNNING, whole);
  });
  afterEach(() => box.tearDown());

  const save = (text: string) => (): void => writeFileSync(box.path(RUNNING), text, 'utf-8');

  const COMMANDS: Array<[name: string, run: () => Promise<CommandRun>]> = [
    ['reset', () => box.reset(DAILY, NOW)],
    ['review', () => box.review(DAILY, NOW, { focus: '3' })],
    ['edit --ai', () => cli(box, 'edit', DAILY, '--ai')],
    ['start', () => box.start(OTHER, NOW)],
    ['stop', () => box.stop(DAILY, NOW)],
    ['comment', () => box.comment(DAILY, 'x', NOW)],
    ['today', () => box.today(NOW)],
    ['show', () => box.show(DAILY, NOW)],
    ['list', () => cli(box, 'list', DAY)],
  ];

  describe.each(UNSETTLED)('a file that stays %s', (_name, cut) => {
    it.each(COMMANDS)('fails tco %s with nothing written, and does not say to remove the file', async (_command, run) => {
      await box.write(RUNNING, cut(whole));
      const before = await box.files();

      const { exitCode, body } = await run();

      expect({ exitCode, body }).toEqual({ exitCode: 1, body: { success: false, code: 'io_error', error: expect.stringContaining(RUNNING) } });
      expect(body.error).toContain('Do not remove it');
      expect(await box.files()).toEqual(before);
    });
  });

  describe.each(UNSETTLED)('a file that is %s for a moment', (_name, cut) => {
    it('is read again: reset takes the timer away with the run', async () => {
      await box.write(RUNNING, cut(whole));
      after('readFile', RUNNING, save(whole));

      const run = await box.reset(DAILY, NOW);

      expect(run).toMatchObject({ exitCode: undefined, body: { was: 'running' } });
      expect(timers(box)).toEqual([]);
      expect((await box.readText(INBOX)).trimEnd().split('\n').map(line => (JSON.parse(line) as { op: string }).op)).toEqual(['upsert', 'delete']);
    });

    it('is read again before it is written over: start keeps the timers the other program was writing', async () => {
      // tco looks for a running timer twice, and then reads the file it writes over.
      after('readFile', RUNNING, save(cut(whole)), 2);
      const read = after('readFile', RUNNING, () => setTimeout(save(whole), 50), 3);

      const run = await box.start(OTHER, NOW);

      expect(read.ran).toBe(true);
      expect(run).toMatchObject({ exitCode: undefined, body: { alreadyRunning: false } });
      expect(timers(box).map(timer => timer.taskId)).toEqual([DAILY, OTHER]);
    });

    it('is a failure when it is gone by the second read, not a file without timers', async () => {
      await box.write(RUNNING, cut(whole));
      after('readFile', RUNNING, () => box.remove(RUNNING));

      expect(await box.reset(DAILY, NOW)).toMatchObject({ exitCode: 1, body: { success: false, code: 'io_error' } });
    });
  });

  it.each(UNSETTLED)('a file that is %s once stop has logged the run is not one without the timer', async (_name, cut) => {
    after('readFile', RUNNING, save(cut(whole)));

    const run = await box.stop(DAILY, NOW);

    expect(run).toMatchObject({ exitCode: 1, body: { success: false, code: 'io_error' } });
    expect(await box.readText(RUNNING)).toBe(cut(whole));
  });

  it.each([
    ['is not there', () => box.remove(RUNNING)],
    ['holds an empty array', () => box.write(RUNNING, '[]')],
  ])('a file that %s still means that no timer runs', async (_name, make) => {
    await make();

    expect(await box.reset(DAILY, NOW)).toMatchObject({ exitCode: undefined, body: { was: 'done' } });
    expect(await box.list(DAY)).toContainEqual(expect.objectContaining({ taskId: DAILY, state: 'idle' }));
    expect(await box.start(OTHER, NOW)).toMatchObject({ exitCode: undefined, body: { alreadyRunning: false } });
  });
});
