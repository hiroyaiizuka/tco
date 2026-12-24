import { writeFileSync } from 'node:fs';
import { ExecutionSandbox, LOG, at, type CommandRun } from './execution-sandbox';
import { cli } from './externalHarness';
import { after, before, RUNNING, timers } from './pastDayStart';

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

/** What the error says is wrong with each, and what to do about it. */
const SAID: Record<string, { problem: string; advice: string }> = {
  'empty': {
    problem: `${RUNNING} is empty`,
    advice: 'Another program may be writing it right now. Do not remove it: look with "tco today" in a moment. If it stays empty, ' +
      'starting a TaskChute task in Obsidian writes it anew, but timers that ran before may not come back: check what was running.',
  },
  'cut short': {
    problem: `Failed to parse ${RUNNING}: `,
    advice: 'Another program may be writing it right now. Do not remove it: look with "tco today" in a moment. If it stays so, look at ' +
      'what is in it first: starting a TaskChute task in Obsidian writes it anew, without the timers of other days that are in it.',
  },
};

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

  describe.each(UNSETTLED)('a file that stays %s', (name, cut) => {
    it.each(COMMANDS)('fails tco %s with nothing written, and says what to do about the file', async (_command, run) => {
      await box.write(RUNNING, cut(whole));
      const files = await box.files();

      const { exitCode, body } = await run();

      expect({ exitCode, body }).toEqual({ exitCode: 1, body: { success: false, code: 'io_error', error: expect.stringContaining(SAID[name].problem) } });
      expect(String(body.error).endsWith(`. ${SAID[name].advice}`)).toBe(true);
      expect(await box.files()).toEqual(files);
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

  describe.each(UNSETTLED)('a file that is %s once the command has written the log', (name, cut) => {
    const LEFT = ', so tco took no timer out of it: the timer may still be running.';
    const CHECK = ` Do not run the command again before you have checked "tco today" and "tco log". ${SAID[name].advice}`;
    const ops = async (): Promise<string[]> =>
      (await box.readText(INBOX)).trimEnd().split('\n').map(line => (JSON.parse(line) as { op: string }).op);

    it.each<[command: string, run: () => Promise<CommandRun>, log: string[], saved: string]>([
      ['stop', () => box.stop(DAILY, NOW), ['upsert', 'upsert'], ' The run is in the execution log already, with any comment.'],
      ['reset', () => box.reset(DAILY, NOW), ['upsert', 'delete'], ' The run that was in the execution log is out of it already, with any comment.'],
    ])('fails tco %s, and says what is written and to check before running it again', async (_command, run, log, saved) => {
      after('readFile', RUNNING, save(cut(whole)));

      const { exitCode, body } = await run();

      expect({ exitCode, body }).toEqual({ exitCode: 1, body: { success: false, code: 'io_error', error: expect.stringContaining(SAID[name].problem) } });
      expect(String(body.error).endsWith(`${LEFT}${saved}${CHECK}`)).toBe(true);
      expect(await ops()).toEqual(log);
      expect(await box.readText(RUNNING)).toBe(cut(whole));
    });

    it('does not say that tco reset took a run out of the log when there was none', async () => {
      await box.write(RUNNING, '[]');
      await box.start(OTHER, at(DAY, '09:45:00'));
      after('readFile', RUNNING, save(cut(whole)));

      const { exitCode, body } = await box.reset(OTHER, NOW);

      expect({ exitCode, code: body.code }).toEqual({ exitCode: 1, code: 'io_error' });
      expect(String(body.error).endsWith(`${LEFT}${CHECK}`)).toBe(true);
      expect(await ops()).toEqual(['upsert']);
    });
  });

  describe('a file that goes away after tco saw it and before it read it', () => {
    it.each<[command: string, run: () => Promise<CommandRun>, body: unknown]>([
      ['list', () => cli(box, 'list', DAY), { tasks: expect.arrayContaining([expect.objectContaining({ taskId: DAILY, state: 'done' })]) }],
      ['show', () => box.show(DAILY, NOW), { success: true }],
      ['review', () => box.review(DAILY, NOW, { focus: '3' }), { success: true }],
      ['duplicate', () => box.duplicate(DAILY, NOW), { success: true }],
      ['today', () => box.today(NOW), { success: true, runningTasks: [] }],
      ['start', () => box.start(OTHER, NOW), { success: true, alreadyRunning: false }],
    ])('means to tco %s that no timer runs, as one that never was there', async (_command, run, body) => {
      const gone = before('readFile', RUNNING, () => box.remove(RUNNING));

      const answer = await run();

      expect(gone.ran).toBe(true);
      expect(answer).toMatchObject({ exitCode: undefined, body });
    });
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
