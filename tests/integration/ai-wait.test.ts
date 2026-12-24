import { aiWaitCommand } from '../../src/commands/aiWait';
import { AiWaitService, type WaitClock } from '../../src/services/AiWaitService';
import type { LedgerRun, RunLedgerReading } from '../../src/services/RunLedgerService';
import { SKILLS } from '../../src/services/skills';
import { runLedgerFile } from '../../src/utils/security';
import { composeLedger, ledgerRun, placeLedger } from '../runLedger';
import { ExecutionSandbox, at, type CommandRun } from './execution-sandbox';

const NOW = at('2026-02-26', '10:00:00');
const LOGS = 'TaskChute/AI/Logs';
const MONTH = `${LOGS}/2026-02`;
const TASK = 'tc-task-digest';
const OTHER = 'tc-task-other';
const RUN = 'ai-run-1772067600000-1-0000000a';
const NEWER = 'ai-run-1772071200000-2-0000000b';
const UPDATED = new Date(NOW.getTime() - 60_000).toISOString();
const time = (clock: string): string => `2026-02-26T${clock}.000Z`;

const note = (taskId: string, ai = true): string => `---\ntaskId: ${taskId}\ntarget_date: "2026-02-26"\nai_task: ${ai}\n---\n\n#task\n`;

/** A clock tests move: each sleep passes its time, then runs what the test set for that moment. */
class FakeClock implements WaitClock {
  at = 0;
  sleeps: number[] = [];
  private readonly events: Array<{ at: number; run: () => Promise<void> | void }> = [];

  now(): number {
    return this.at;
  }

  async sleep(ms: number): Promise<void> {
    this.sleeps.push(ms);
    this.at += ms;
    for (const event of this.events.filter(one => one.at <= this.at)) {
      this.events.splice(this.events.indexOf(event), 1);
      await event.run();
    }
  }

  /** Runs `run` once the clock is at `ms` or past it, before the look that follows. */
  when(ms: number, run: () => Promise<void> | void): void {
    this.events.push({ at: ms, run });
  }
}

describe('tco ai wait (LEV-483)', () => {
  const box = new ExecutionSandbox();
  let clock: FakeClock;
  let notes: string[];

  beforeEach(async () => {
    await box.setUp();
    await box.write('TaskChute/Task/digest.md', note(TASK));
    await box.write('TaskChute/Task/other.md', note(OTHER));
    await box.write('TaskChute/Task/human.md', note('tc-task-human', false));
    clock = new FakeClock();
    notes = [];
  });
  afterEach(() => box.tearDown());

  const wait = (taskIds: string[], options: { run?: string; any?: boolean; timeout?: string } = {}): Promise<CommandRun> =>
    box.aiWait(taskIds, { timeout: '1', ...options }, { clock, note: line => notes.push(line) }, NOW);

  const ledger = (...runs: LedgerRun[]): void => {
    placeLedger(box.vault, composeLedger(UPDATED, runs));
  };
  const saved = (runId: string, taskId: string, status = 'succeeded'): LedgerRun =>
    ledgerRun(runId, taskId, time('01:00:00'), { status, at: time('01:05:30'), log: 'saved' });

  async function log(file: string, runId: string, taskId: string, status = 'succeeded', cost = 0.12): Promise<void> {
    await box.write(`${MONTH}/${file}.md`, ['---', `task_id: ${taskId}`, 'task_name: "digest"', 'host: claude', `status: ${status}`,
      `run_id: ${JSON.stringify(runId)}`, `started_at: "${time('01:00:00')}"`, `ended_at: "${time('01:05:30')}"`, 'exit_code: 0',
      `cost_usd: ${cost}`, '---', ''].join('\n'));
  }

  async function report(runId: string, taskId: string, summary = '3 件を要約した', reportedAt = time('01:05:00')): Promise<void> {
    await box.write(`${LOGS}/${runId}.report.json`, `${JSON.stringify({
      schemaVersion: 1, runId, taskId, outcome: 'succeeded', summary, reportedAt,
    }, null, 2)}\n`);
  }

  const doneRun = {
    taskId: TASK, runId: RUN, title: 'digest', done: true, queued: false, status: 'succeeded', outcome: 'succeeded',
    summary: '3 件を要約した', artifacts: [], startedAt: time('01:00:00'), endedAt: time('01:05:30'), durationSec: 330,
    costUsd: 0.12, exitCode: 0, newRunId: null,
  };
  const openRun = {
    ...doneRun, done: false, status: 'running', outcome: null, summary: null, endedAt: null, durationSec: null, costUsd: null, exitCode: null,
  };

  const stillOpen = (wasOpen: string, closed: string) => ({
    code: 'terminal-still-open',
    message: `The run reported its work done while ${wasOpen}, so this answer has no end, time or cost: see tco ai logs once ${closed}.`,
  });
  const notKnownOpen = (quietSince: string, mode: string) => ({
    code: 'terminal-still-open',
    message: `The run reported its work done, but whether its ${mode} is still open is not known from the run ledger tco read, last written at ${quietSince}, ` +
      'over 3 minutes before: Obsidian may have quit. This answer has no end, time or cost: see tco ai logs later.',
  });
  const reportedBefore = (reportedAt: string, mode: string) => ({
    code: 'ended-before-wait',
    message: `This run had reported its work done (at ${reportedAt}) before the wait began: its report tells nothing of an instruction given to it after that. ` +
      'tco ai wait cannot wait for such a follow-up, as the runId stays the same and --run returns this same report: ' +
      `ask the person, or look at its ${mode} if it is still open. To wait for another run you started, give --run with the runId of that run.`,
  });

  describe('a run that ends', () => {
    it('returns the run, its report and its log in one, at once when it had ended', async () => {
      ledger(saved(RUN, TASK));
      await log('a', RUN, TASK);
      await report(RUN, TASK);

      const result = await wait([TASK], { run: RUN });

      expect(result).toEqual({ exitCode: undefined, body: { success: true, action: 'ai-wait', runs: [doneRun] } });
      expect(clock.sleeps).toEqual([]);
    });

    it('looks every second until the run ends', async () => {
      ledger(ledgerRun(RUN, TASK, time('01:00:00')));
      clock.when(3000, async () => {
        await log('a', RUN, TASK);
        await report(RUN, TASK);
        ledger(saved(RUN, TASK));
      });

      const result = await wait([TASK]);

      expect(result.body).toEqual({ success: true, action: 'ai-wait', runs: [doneRun] });
      expect(clock.sleeps).toEqual([1000, 1000, 1000]);
    });

    it('notes on stderr every 15 seconds that it still waits', async () => {
      ledger(ledgerRun(RUN, TASK, time('01:00:00')));
      clock.when(31_000, () => ledger(ledgerRun(RUN, TASK, time('01:00:00'), { status: 'stopped', at: time('01:05:30'), log: 'none' })));

      expect((await wait([TASK])).exitCode).toBeUndefined();
      expect(notes).toEqual(['tco ai wait: 0 of 1 runs done, 15s of 1m', 'tco ai wait: 0 of 1 runs done, 30s of 1m']);
    });

    it('returns a run picked without --run that had ended already, with ended-before-wait', async () => {
      ledger(saved(RUN, TASK));
      await log('a', RUN, TASK);

      const { body } = await wait([TASK]);

      expect(body.runs).toEqual([{
        ...doneRun, outcome: null, summary: null,
        warnings: [{ code: 'ended-before-wait', message: `This run had ended (at ${time('01:05:30')}) before the wait began. To wait for a run you started, give --run <runId>.` }],
      }]);
    });

    it('returns the last logged run of a task the ledger has none of, with not-in-ledger and ended-before-wait', async () => {
      ledger();
      await log('a', RUN, TASK);

      const { body } = await wait([TASK]);

      expect((body.runs as Array<{ warnings: Array<{ code: string }> }>)[0].warnings.map(({ code }) => code)).toEqual(['not-in-ledger', 'ended-before-wait']);
    });

    describe.each([
      ['terminal', 'its terminal was open', 'its tab is closed'],
      ['chat', 'its chat was open', 'its chat is closed'],
    ])('a %s run picked without --run, returned by its report', (mode, wasOpen, closed) => {
      const reportedRun = {
        ...openRun, outcome: 'succeeded', summary: '3 件を要約した',
      };
      const STILL_OPEN = stillOpen(wasOpen, closed);

      const before = new Date(NOW.getTime() - 1000).toISOString();

      it('adds ended-before-wait when it reported before the wait began', async () => {
        ledger({ ...ledgerRun(RUN, TASK, time('01:00:00')), mode });
        await report(RUN, TASK, '3 件を要約した', before);

        expect((await wait([TASK])).body).toEqual({
          success: true,
          action: 'ai-wait',
          runs: [{
            ...reportedRun,
            done: true,
            warnings: [STILL_OPEN, reportedBefore(before, mode)],
          }],
        });
      });

      it('does not say it stays open when the plugin had not written the ledger for over 3 minutes, as Obsidian left it as it quit', async () => {
        const quietSince = new Date(NOW.getTime() - 600_000).toISOString();
        placeLedger(box.vault, composeLedger(quietSince, [{ ...ledgerRun(RUN, TASK, time('01:00:00')), mode }]));
        await report(RUN, TASK);

        expect((await wait([TASK], { run: RUN })).body).toEqual({
          success: true, action: 'ai-wait', runs: [{ ...reportedRun, done: true, warnings: [notKnownOpen(quietSince, mode)] }],
        });
      });

      it('adds no ended-before-wait when it reported after the wait began', async () => {
        ledger({ ...ledgerRun(RUN, TASK, time('01:00:00')), mode });
        clock.when(2000, () => report(RUN, TASK, '3 件を要約した', new Date(NOW.getTime() + 2000).toISOString()));

        expect((await wait([TASK])).body).toEqual({ success: true, action: 'ai-wait', runs: [{ ...reportedRun, done: true, warnings: [STILL_OPEN] }] });
        expect(clock.sleeps).toEqual([1000, 1000]);
      });

      it('adds no ended-before-wait with --run, whenever it reported', async () => {
        ledger({ ...ledgerRun(RUN, TASK, time('01:00:00')), mode });
        await report(RUN, TASK, '3 件を要約した', before);

        expect((await wait([TASK], { run: RUN })).body).toEqual({ success: true, action: 'ai-wait', runs: [{ ...reportedRun, done: true, warnings: [STILL_OPEN] }] });
      });
    });

    it('gives A as it ended with B as newRunId when B started after A ended', async () => {
      ledger(saved(RUN, TASK), ledgerRun(NEWER, TASK, time('02:00:00')));
      await log('a', RUN, TASK);
      await report(RUN, TASK);

      expect(await wait([TASK], { run: RUN })).toEqual({ exitCode: undefined, body: { success: true, action: 'ai-wait', runs: [{ ...doneRun, newRunId: NEWER }] } });
    });

    it('waits by the log for a run the ledger does not list, as one in another window', async () => {
      ledger();
      clock.when(2000, () => log('a', RUN, TASK));

      const { body } = await wait([TASK], { run: RUN });

      expect(body.runs).toMatchObject([{ done: true, costUsd: 0.12, warnings: [{ code: 'not-in-ledger' }] }]);
      expect(clock.sleeps).toEqual([1000, 1000]);
    });

    it('waits by the log with --run when there is no ledger (a TaskChute that writes none)', async () => {
      clock.when(1000, () => log('a', RUN, TASK));

      const { body } = await wait([TASK], { run: RUN });

      expect(body.runs).toEqual([{
        ...doneRun, outcome: null, summary: null,
        warnings: [{
          code: 'not-in-ledger',
          message: `There is no run ledger at ${runLedgerFile(box.vault)} (it needs a TaskChute version that writes the run ledger), so tco waits for the log of this run alone and cannot tell whether a newer run replaced it.`,
        }],
      }]);
    });

    it('keeps waiting for A of this computer while a log of B, from another computer, comes after it', async () => {
      ledger(ledgerRun(RUN, TASK, time('01:00:00')));
      await log('b', NEWER, TASK);

      const result = await wait([TASK], { run: RUN, timeout: '0.05' });

      expect(result.exitCode).toBe(2);
      expect(result.body.runs).toEqual([openRun]);
    });
  });

  describe('time out', () => {
    it('exits 2 with the runs as they are, after one last look at the deadline', async () => {
      ledger(ledgerRun(RUN, TASK, time('01:00:00')));

      const result = await wait([TASK], { timeout: '0.05' });

      expect(result).toEqual({
        exitCode: 2,
        body: {
          success: false,
          error: 'Timed out after 0.05m: 1 of 1 run has not ended. Nothing was written and tco stopped no run: see tco ai logs to know whether it ended.',
          code: 'conflict',
          reason: 'wait_timed_out',
          timedOut: true,
          runs: [openRun],
        },
      });
      expect(clock.sleeps).toEqual([1000, 1000, 1000]);
    });

    it('says so when the plugin had not written the ledger for over 3 minutes, as Obsidian left it running as it quit', async () => {
      const quietSince = new Date(NOW.getTime() - 600_000).toISOString();
      placeLedger(box.vault, composeLedger(quietSince, [ledgerRun(RUN, TASK, time('01:00:00'))]));

      expect((await wait([TASK], { timeout: '0.05' })).body.error).toBe('Timed out after 0.05m: 1 of 1 run has not ended. ' +
        'Nothing was written and tco stopped no run: see tco ai logs to know whether it ended. ' +
        `The run ledger was last written at ${quietSince}, over 3 minutes before: Obsidian may have quit, and the ledger no longer tells whether a run is at work.`);
    });

    it('says nothing of a quiet ledger when the run open is not in it, as one on another computer', async () => {
      placeLedger(box.vault, composeLedger(new Date(NOW.getTime() - 600_000).toISOString(), []));

      expect((await wait([TASK], { run: RUN, timeout: '0.05' })).body.error)
        .toBe('Timed out after 0.05m: 1 of 1 run has not ended. Nothing was written and tco stopped no run: see tco ai logs to know whether it ended.');
    });

    it('says nothing of a quiet ledger written after now, as with a clock set back', async () => {
      placeLedger(box.vault, composeLedger(new Date(NOW.getTime() + 600_000).toISOString(), [ledgerRun(RUN, TASK, time('01:00:00'))]));

      expect((await wait([TASK], { timeout: '0.05' })).body.error)
        .toBe('Timed out after 0.05m: 1 of 1 run has not ended. Nothing was written and tco stopped no run: see tco ai logs to know whether it ended.');
    });

    it('counts the time it waited to tell a ledger quiet, not the time it began alone', async () => {
      const quietSince = new Date(NOW.getTime() - 150_000).toISOString();
      placeLedger(box.vault, composeLedger(quietSince, [ledgerRun(RUN, TASK, time('01:00:00'))]));

      expect((await wait([TASK], { timeout: '0.4' })).body.error).not.toContain('The run ledger was last written');
      expect((await wait([TASK], { timeout: '0.6' })).body.error).toContain(`The run ledger was last written at ${quietSince}, over 3 minutes before`);
    });

    it('takes a run that ends just at the deadline', async () => {
      ledger(ledgerRun(RUN, TASK, time('01:00:00')));
      clock.when(2400, async () => {
        await log('a', RUN, TASK);
        ledger(saved(RUN, TASK));
      });

      expect((await wait([TASK], { timeout: '0.04' })).exitCode).toBeUndefined();
      expect(clock.sleeps).toEqual([1000, 1000, 400]);
    });

    it('keeps the run that ended among those that did not', async () => {
      ledger(saved(RUN, TASK), ledgerRun(NEWER, OTHER, time('01:00:00')));
      await log('a', RUN, TASK);

      const { exitCode, body } = await wait([TASK, OTHER], { timeout: '0.05' });

      expect(exitCode).toBe(2);
      expect((body.runs as Array<{ runId: string; done: boolean }>).map(({ runId, done }) => [runId, done])).toEqual([[RUN, true], [NEWER, false]]);
    });

    it('writes nothing in the vault or HOME while it waits', async () => {
      ledger(ledgerRun(RUN, TASK, time('01:00:00')));
      await report(RUN, TASK);
      const before = await box.files();

      expect((await wait([TASK], { timeout: '0.05' })).exitCode).toBe(2);
      expect(await box.files()).toEqual(before);
    });
  });

  describe('several runs', () => {
    it('keeps each task its own when two come to one run, from one log named after both', async () => {
      await box.write('TaskChute/Task/sub/digest.md', note('tc-task-digest-2'));
      ledger(saved(NEWER, OTHER));
      await box.write(`${MONTH}/20260226-010000-digest.md`, ['---', 'task_name: "digest"', 'status: succeeded', `run_id: ${JSON.stringify(RUN)}`,
        `started_at: "${time('01:00:00')}"`, `ended_at: "${time('01:05:30')}"`, '---', ''].join('\n'));

      const { exitCode, body } = await wait([TASK, 'tc-task-digest-2']);

      expect(exitCode).toBeUndefined();
      expect((body.runs as Array<{ taskId: string; runId: string }>).map(({ taskId, runId }) => [taskId, runId]))
        .toEqual([[TASK, RUN], ['tc-task-digest-2', RUN]]);
    });

    it('returns with --any once one run ended, the other not done', async () => {
      ledger(ledgerRun(RUN, TASK, time('01:00:00')), ledgerRun(NEWER, OTHER, time('01:00:00')));
      clock.when(2000, async () => {
        await log('b', NEWER, OTHER);
        ledger(ledgerRun(RUN, TASK, time('01:00:00')), saved(NEWER, OTHER));
      });

      const { exitCode, body } = await wait([TASK, OTHER], { any: true });

      expect(exitCode).toBeUndefined();
      expect((body.runs as Array<{ runId: string; done: boolean }>).map(({ runId, done }) => [runId, done])).toEqual([[RUN, false], [NEWER, true]]);
    });

    it('returns with --any once one of two open chats reported, the other not done', async () => {
      ledger({ ...ledgerRun(RUN, TASK, time('01:00:00')), mode: 'chat' }, { ...ledgerRun(NEWER, OTHER, time('01:00:00')), mode: 'chat' });
      clock.when(2000, () => report(NEWER, OTHER));

      const { exitCode, body } = await wait([TASK, OTHER], { any: true });

      expect(exitCode).toBeUndefined();
      expect(body.runs).toMatchObject([{ runId: RUN, done: false }, { runId: NEWER, done: true, status: 'running', outcome: 'succeeded' }]);
      expect(clock.sleeps).toHaveLength(2);
    });

    it('waits for the reports of all the open chats without --any', async () => {
      ledger({ ...ledgerRun(RUN, TASK, time('01:00:00')), mode: 'chat' }, { ...ledgerRun(NEWER, OTHER, time('01:00:00')), mode: 'chat' });
      await report(NEWER, OTHER);
      clock.when(3000, () => report(RUN, TASK));

      const { exitCode, body } = await wait([TASK, OTHER]);

      expect(exitCode).toBeUndefined();
      expect(body.runs).toMatchObject([{ runId: RUN, done: true }, { runId: NEWER, done: true }]);
      expect(clock.sleeps).toHaveLength(3);
    });

    it('waits for all without --any', async () => {
      ledger(ledgerRun(RUN, TASK, time('01:00:00')), saved(NEWER, OTHER));
      await log('b', NEWER, OTHER);
      clock.when(4000, async () => {
        await log('a', RUN, TASK);
        ledger(saved(RUN, TASK), saved(NEWER, OTHER));
      });

      expect((await wait([TASK, OTHER])).exitCode).toBeUndefined();
      expect(clock.sleeps).toHaveLength(4);
    });

    it('exits 2 at once when one run waited for is replaced, with what ended so far', async () => {
      ledger(ledgerRun(RUN, TASK, time('01:00:00')), saved('ai-run-other', OTHER));
      await log('o', 'ai-run-other', OTHER);
      clock.when(1000, () => ledger(ledgerRun(RUN, TASK, time('01:00:00')), ledgerRun(NEWER, TASK, time('02:00:00')), saved('ai-run-other', OTHER)));

      const result = await wait([TASK, OTHER], { timeout: '0.05' });

      expect(result.exitCode).toBe(2);
      expect(result.body).toMatchObject({
        success: false,
        code: 'conflict',
        reason: 'run_replaced',
        superseded: true,
        error: `A newer run of the task started before the run waited for ended: ${RUN} by ${NEWER}. Nothing was written.`,
        runs: [{ ...openRun, newRunId: NEWER }, { runId: 'ai-run-other', done: true }],
      });
      expect(clock.sleeps).toEqual([1000]);
    });

    it('waits on with --any while one run is replaced and another is still at work', async () => {
      ledger(ledgerRun(RUN, TASK, time('01:00:00')), ledgerRun(NEWER, TASK, time('02:00:00')), ledgerRun('ai-run-other', OTHER, time('01:00:00')));

      const result = await wait([TASK, OTHER], { run: undefined, any: true, timeout: '0.05' });

      expect(result.body.reason).toBe('wait_timed_out');
    });
  });

  describe('a run returned by its report while another is waited for (LEV-681)', () => {
    const chat = (runId: string, taskId: string): LedgerRun => ({ ...ledgerRun(runId, taskId, time('01:00:00')), mode: 'chat' });
    const closed = (taskId = TASK, logState = 'saved'): LedgerRun => ({ ...chat(RUN, taskId), status: 'stopped', endedAt: time('01:05:30'), log: logState });
    const B = chat(NEWER, OTHER);
    const OPEN = { ...openRun, done: true, outcome: 'succeeded', summary: '3 件を要約した', warnings: [stillOpen('its chat was open', 'its chat is closed')] };
    const CLOSED = { ...doneRun, status: 'stopped' };

    /** A as it is returned when A reports at 2 s, `then` runs at 4 s, and B, which the wait ends with, reports at 6 s. */
    async function firstOfTwo(then: () => Promise<void> | void): Promise<unknown> {
      ledger(chat(RUN, TASK), B);
      clock.when(2000, () => report(RUN, TASK, '3 件を要約した', new Date(NOW.getTime() + 2000).toISOString()));
      clock.when(4000, then);
      clock.when(6000, () => report(NEWER, OTHER));

      const { exitCode, body } = await wait([TASK, OTHER]);

      expect(exitCode).toBeUndefined();
      const [first, second] = body.runs as unknown[];
      expect(second).toMatchObject({ runId: NEWER, done: true });
      return first;
    }

    it('gives its end, time and cost when its chat was closed before the other reported', async () => {
      expect(await firstOfTwo(async () => {
        await log('a', RUN, TASK, 'stopped');
        ledger(closed(), B);
      })).toEqual(CLOSED);
      expect(clock.sleeps).toEqual(Array(6).fill(1000));
    });

    it('gives it as before while its chat stays open', async () => {
      expect(await firstOfTwo(() => {})).toEqual(OPEN);
      expect(clock.sleeps).toEqual(Array(6).fill(1000));
    });

    it('does not say its chat stays open when Obsidian quit after it reported', async () => {
      const quietSince = new Date(NOW.getTime() - 178_000).toISOString();

      expect(await firstOfTwo(() => {
        placeLedger(box.vault, composeLedger(quietSince, [chat(RUN, TASK), B]));
      })).toEqual({ ...OPEN, warnings: [notKnownOpen(quietSince, 'chat')] });
    });

    it('still says it reported before the wait began once its chat was closed', async () => {
      const before = new Date(NOW.getTime() - 1000).toISOString();
      ledger(chat(RUN, TASK), B);
      await report(RUN, TASK, '3 件を要約した', before);
      clock.when(2000, async () => {
        await log('a', RUN, TASK, 'stopped');
        ledger(closed(), B);
      });
      clock.when(3000, () => report(NEWER, OTHER));

      const { body } = await wait([TASK, OTHER]);

      expect((body.runs as unknown[])[0]).toEqual({ ...CLOSED, warnings: [reportedBefore(before, 'chat')] });
    });

    it('is not taken for a newer run of its task, which it names', async () => {
      const again = 'ai-run-1772074800000-3-0000000c';

      expect(await firstOfTwo(async () => {
        await log('a', RUN, TASK, 'stopped');
        await log('c', again, TASK, 'failed', 9);
        await report(again, TASK, 'the newer run');
        ledger(closed(), B, { ...saved(again, TASK, 'failed'), startedAt: time('02:00:00') });
      })).toEqual({ ...CLOSED, newRunId: again });
    });

    it('keeps what it reported when its report cannot be read again', async () => {
      expect(await firstOfTwo(async () => {
        await log('a', RUN, TASK, 'stopped');
        await box.write(`${LOGS}/${RUN}.report.json`, '{');
        ledger(closed(), B);
      })).toEqual(CLOSED);
    });

    it.each<[string, () => void]>([
      ['the ledger is broken', () => void placeLedger(box.vault, '{')],
      ['the ledger lists it no more', () => ledger(B)],
      ['the ledger lists it under another task', () => ledger(closed('tc-task-else'), B)],
      ['the ledger says its log is being saved', () => ledger(closed(TASK, 'saving'), B)],
    ])('gives it as before when %s', async (_name, change) => {
      expect(await firstOfTwo(async () => {
        await log('a', RUN, TASK, 'interrupted');
        // B is done by its log where the ledger is of no use.
        await log('b', NEWER, OTHER);
        change();
      })).toEqual(OPEN);
    });

    /** A as it is returned when it becomes `ended`, with no log yet, at 1 s, `then` runs at 3 s, and B reports at 5 s. */
    async function endedWithNoLog(ended: LedgerRun, then: () => Promise<void> | void, ...others: LedgerRun[]): Promise<unknown> {
      ledger({ ...ended, status: 'running', endedAt: null, log: null, cliEndedAt: undefined }, B);
      clock.when(1000, () => ledger(ended, B, ...others));
      clock.when(3000, then);
      clock.when(5000, () => report(NEWER, OTHER));

      const { exitCode, body } = await wait([TASK, OTHER]);

      expect(exitCode).toBeUndefined();
      expect(clock.sleeps).toEqual(Array(5).fill(1000));
      return (body.runs as unknown[])[0];
    }
    const cliEnded: LedgerRun = { ...ledgerRun(RUN, TASK, time('01:00:00')), mode: 'terminal', endsWithProcess: true, cliEndedAt: time('01:05:30') };
    const cutOff = (logState: string): LedgerRun => ({ ...closed(TASK, logState), status: 'interrupted' });
    const unreported = { outcome: null, summary: null };
    const MAY_STILL_RUN = { code: 'may-still-run', message: expect.any(String) as string };
    const NO_LOG_YET = {
      code: 'log-unavailable',
      message: `The CLI of this run ended, yet no log in the vault has run_id ${RUN} so far: its cost and exit code are not known. See tco ai logs in a moment.`,
    };
    const unlogged = { ...doneRun, status: 'running', costUsd: null, exitCode: null, warnings: [NO_LOG_YET] };

    it('gives the cost of a run returned as its CLI ended once its log is there, with no log-unavailable', async () => {
      expect(await endedWithNoLog(cliEnded, () => log('a', RUN, TASK))).toEqual({ ...doneRun, ...unreported });
    });

    it('gives the cost of a run cut off with no log once that is saved after all', async () => {
      expect(await endedWithNoLog(cutOff('none'), async () => {
        await log('a', RUN, TASK, 'interrupted');
        ledger(cutOff('saved'), B);
      })).toEqual({ ...doneRun, ...unreported, status: 'interrupted', warnings: [MAY_STILL_RUN] });
    });

    it('gives a run returned as its CLI ended as before while it still has no log', async () => {
      expect(await endedWithNoLog(cliEnded, () => {})).toEqual({ ...unlogged, ...unreported });
    });

    it('gives a run cut off with no log as before while that is being saved', async () => {
      expect(await endedWithNoLog(cutOff('none'), () => ledger(cutOff('saving'), B)))
        .toEqual({ ...doneRun, ...unreported, status: 'interrupted', costUsd: null, exitCode: null, warnings: [MAY_STILL_RUN] });
    });

    it('gives what a run returned as its CLI ended reported after that, with the cost its log tells', async () => {
      expect(await endedWithNoLog(cliEnded, async () => {
        await log('a', RUN, TASK);
        await report(RUN, TASK);
      })).toEqual(doneRun);
    });

    it('gives what a run returned as its CLI ended reported after that, while it still has no log', async () => {
      expect(await endedWithNoLog(cliEnded, () => report(RUN, TASK))).toEqual(unlogged);
    });

    it('gives the report that could not be read when its CLI ended, with no report-unreadable', async () => {
      await box.write(`${LOGS}/${RUN}.report.json`, '{');

      expect(await endedWithNoLog(cliEnded, async () => {
        await log('a', RUN, TASK);
        await report(RUN, TASK);
      })).toEqual(doneRun);
    });

    it('says the report of a cut off chat, read later, was made before the wait began', async () => {
      const before = new Date(NOW.getTime() - 1000).toISOString();
      await box.write(`${LOGS}/${RUN}.report.json`, '{');

      expect(await endedWithNoLog(cutOff('none'), () => report(RUN, TASK, '3 件を要約した', before))).toEqual({
        ...doneRun, status: 'interrupted', costUsd: null, exitCode: null, warnings: [MAY_STILL_RUN, reportedBefore(before, 'chat')],
      });
    });

    it('says the report could not be read when that is all the later look tells of it', async () => {
      expect(await endedWithNoLog(cliEnded, () => box.write(`${LOGS}/${RUN}.report.json`, '{')))
        .toEqual({ ...unlogged, ...unreported, warnings: [expect.objectContaining({ code: 'report-unreadable' }), NO_LOG_YET] });
    });

    describe('a newer run of its task', () => {
      const again = ledgerRun('ai-run-1772074800000-3-0000000c', TASK, time('02:00:00'));
      const interrupted = { ...doneRun, ...unreported, status: 'interrupted', costUsd: null, exitCode: null, warnings: [MAY_STILL_RUN] };

      it.each<[string, LedgerRun, LedgerRun, object]>([
        ['cut off with no log', cutOff('none'), cutOff('none'), interrupted],
        ['cut off, its log being saved since', cutOff('none'), cutOff('saving'), interrupted],
        ['returned as its CLI ended', cliEnded, cliEnded, { ...unlogged, ...unreported }],
        ['returned as its CLI ended, its tab closed since', cliEnded, { ...cliEnded, status: 'stopped', endedAt: time('01:40:00'), log: 'failed' }, { ...unlogged, ...unreported }],
      ])('is named when it started after this one was settled, the rest as before: %s', async (_name, ended, later, asBefore) => {
        expect(await endedWithNoLog(ended, () => ledger(later, B, again))).toEqual({ ...asBefore, newRunId: again.runId });
      });

      it('is still named when the later ledger lists it no more', async () => {
        expect(await endedWithNoLog(cutOff('none'), () => ledger(cutOff('none'), B), again)).toEqual({ ...interrupted, newRunId: again.runId });
      });
    });

    describe.each(['stopped', 'interrupted'])('its log not saved, its tab closed later (%s)', status => {
      const tabClosed: LedgerRun = { ...cliEnded, status, endedAt: time('01:40:00'), log: 'failed' };

      it('keeps the end of its CLI', async () => {
        expect(await endedWithNoLog(cliEnded, () => ledger(tabClosed, B))).toEqual({ ...unlogged, ...unreported });
      });

      it('keeps the end of its CLI with a report read since', async () => {
        expect(await endedWithNoLog(cliEnded, async () => {
          await report(RUN, TASK);
          ledger(tabClosed, B);
        })).toEqual(unlogged);
      });

      it('keeps the end of its CLI when the ledger says so of a log that is there', async () => {
        expect(await endedWithNoLog(cliEnded, async () => {
          await log('a', RUN, TASK);
          ledger(tabClosed, B);
        })).toEqual({ ...unlogged, ...unreported });
      });
    });

    it('gives it as before when another program holds its log', async () => {
      const services = await box.services();
      const read = services.vault.readFrontmatterText.bind(services.vault);
      jest.spyOn(services.vault, 'readFrontmatterText').mockImplementation(async (...args: Parameters<typeof read>) => {
        if (args[0] === `${MONTH}/a.md`) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
        return read(...args);
      });
      jest.spyOn(box, 'services').mockResolvedValue(services);

      expect(await firstOfTwo(async () => {
        await log('a', RUN, TASK, 'stopped');
        ledger(closed(), B);
      })).toEqual(OPEN);
    });
  });

  describe('no run to wait for', () => {
    it('is run_record_unavailable without --run when there is no ledger, after reading it 3 times', async () => {
      const { exitCode, body } = await wait([TASK]);

      expect(exitCode).toBe(1);
      expect(body).toEqual({
        success: false,
        error: `There is no run ledger at ${runLedgerFile(box.vault)} (it needs a TaskChute version that writes the run ledger), so tco cannot tell which run to wait for. Give the run with --run <runId>.`,
        code: 'conflict',
        reason: 'run_record_unavailable',
      });
      expect(clock.sleeps).toEqual([200, 200]);
    });

    it('is not_running when neither the ledger nor a log has a run of the task', async () => {
      ledger(saved(RUN, OTHER));

      expect(await wait([TASK])).toEqual({
        exitCode: 1,
        body: {
          success: false,
          error: `digest (${TASK}) has no AI run on this computer: neither the run ledger ${runLedgerFile(box.vault)} nor a log in the vault has one.`,
          code: 'conflict',
          reason: 'not_running',
        },
      });
    });

    it('is not_running when the last log of the task has no run_id, and says so', async () => {
      ledger(saved(RUN, OTHER));
      await box.write(`${MONTH}/old.md`, ['---', `task_id: ${TASK}`, 'status: succeeded', `started_at: "${time('01:00:00')}"`, '---', ''].join('\n'));

      const { exitCode, body } = await wait([TASK]);

      expect(exitCode).toBe(1);
      expect(body).toMatchObject({
        error: `digest (${TASK}) has no AI run on this computer: the run ledger ${runLedgerFile(box.vault)} has none, and its last log ${MONTH}/old.md has no run_id (an older TaskChute wrote it).`,
        reason: 'not_running',
      });
    });

    it('is not_running when --run names a run of another task', async () => {
      ledger(saved(RUN, OTHER));

      const { exitCode, body } = await wait([TASK], { run: RUN });

      expect(exitCode).toBe(1);
      expect(body).toMatchObject({ code: 'conflict', reason: 'not_running' });
    });
  });

  describe('a log with no task_id (TaskChute 3.1.6 and before, or a note without a taskId), as tco ai report takes it', () => {
    async function pathLog(taskPath: string): Promise<void> {
      await box.write(`${MONTH}/p.md`, ['---', `task_path: ${JSON.stringify(taskPath)}`, 'task_name: "digest"', 'status: succeeded',
        `run_id: ${JSON.stringify(RUN)}`, `started_at: "${time('01:00:00')}"`, `ended_at: "${time('01:05:30')}"`, 'exit_code: 0', 'cost_usd: 0.12',
        '---', ''].join('\n'));
    }

    it('is not_running when its task_path names the note of another task', async () => {
      ledger();
      await pathLog('TaskChute/Task/other.md');

      expect(await wait([TASK], { run: RUN })).toEqual({
        exitCode: 1,
        body: {
          success: false,
          error: `digest (${TASK}) has no run ${RUN}: its log ${MONTH}/p.md is of another task (its task_path is TaskChute/Task/other.md).`,
          code: 'conflict',
          reason: 'not_running',
        },
      });
    });

    it('reads again on the next look a note another program held, so the log stays another task\'s', async () => {
      ledger(ledgerRun(RUN, TASK, time('01:00:00')));
      await pathLog('TaskChute/Task/other.md');
      clock.when(1000, () => ledger(saved(RUN, TASK)));
      const services = await box.services();
      const readFile = services.vault.readFile.bind(services.vault);
      // Held through the first look, which reads it by its path and then by the index of task notes.
      let held = 2;
      jest.spyOn(services.vault, 'readFile').mockImplementation(async (path: string) => {
        if (path !== 'TaskChute/Task/other.md' || held === 0) return readFile(path);
        held -= 1;
        throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      });

      const { kind, runs } = await new AiWaitService({ ...services, clock, note: line => notes.push(line) }).wait({
        tasks: [{ taskId: TASK, title: 'digest', note: { taskId: TASK, filePath: 'TaskChute/Task/digest.md', name: 'digest' } }],
        runId: RUN, any: false, timeoutMs: 5000, timeoutText: '5s', begunAt: NOW,
      });

      expect(kind).toBe('done');
      expect(runs[0]).toMatchObject({ done: true, costUsd: null, exitCode: null });
      expect(runs[0].warnings?.map(({ message }) => message)).toEqual([
        `The run ledger says the log of this run was saved, yet its log ${MONTH}/p.md is of another task (its task_path is TaskChute/Task/other.md): its cost and exit code are not known.`,
      ]);
    });

    it('returns the run when its task_path names the note of this task', async () => {
      ledger();
      await pathLog('TaskChute/Task/digest.md');

      const { exitCode, body } = await wait([TASK], { run: RUN });

      expect(exitCode).toBeUndefined();
      expect((body.runs as Array<{ done: boolean; costUsd: number }>)[0]).toMatchObject({ done: true, costUsd: 0.12 });
    });
  });

  describe('arguments', () => {
    it.each([
      [undefined, 'Invalid --timeout: none given.'],
      ['0', 'Invalid --timeout: "0".'],
      ['1441', 'Invalid --timeout: "1441".'],
      ['1e1', 'Invalid --timeout: "1e1".'],
      ['-1', 'Invalid --timeout: "-1".'],
      ['abc', 'Invalid --timeout: "abc".'],
    ])('refuses --timeout %s', async (timeout, start) => {
      const { exitCode, body } = await box.aiWait([TASK], { timeout }, { clock }, NOW);

      expect(exitCode).toBe(1);
      expect(body.code).toBe('invalid_argument');
      expect(body.error).toBe(`${start} Give the minutes to wait at most, more than 0 and at most 1440 (decimals too, as 0.5).`);
    });

    it.each(['1440', '0.5', '.5'])('takes --timeout %s', async timeout => {
      ledger(saved(RUN, TASK));
      await log('a', RUN, TASK);

      expect((await wait([TASK], { run: RUN, timeout })).exitCode).toBeUndefined();
    });

    it.each([
      [[TASK, OTHER], { run: RUN }, 'invalid_argument', '--run waits for one run of one task: give one <taskId> with it.'],
      [[TASK], { run: 'run-1' }, 'invalid_argument', 'Invalid --run: "run-1". Expected "ai-run-" followed by lowercase letters, digits, "-" or "_", at most 128 characters in all.'],
      [[TASK, 'title:digest'], {}, 'invalid_argument', `title:digest is ${TASK}, which is given already: give each task once.`],
      [['tc-task-human'], {}, 'ai_task', 'human is not an AI task.'],
      [['tc-task-none'], {}, 'not_found', 'Task not found: tc-task-none'],
    ])('refuses %j %j with %s', async (taskIds, options, code, error) => {
      ledger(saved(RUN, TASK));

      expect(await wait(taskIds, options)).toEqual({ exitCode: 1, body: { success: false, error, code } });
    });
  });

  describe('the ledger, logs and report coming in any order (LEV-538 T3)', () => {
    const steps = {
      ledger: () => ledger(saved(RUN, TASK)),
      log: () => log('a', RUN, TASK, 'succeeded', 0.5),
      report: () => report(RUN, TASK, 'this run'),
    };
    const orders = [
      ['ledger', 'log', 'report'], ['ledger', 'report', 'log'], ['log', 'ledger', 'report'],
      ['log', 'report', 'ledger'], ['report', 'ledger', 'log'], ['report', 'log', 'ledger'],
    ] as const;

    it.each(orders)('never gives the values of the run before: %s, %s, %s', async (...order) => {
      ledger(saved('ai-run-before', TASK), ledgerRun(RUN, TASK, time('02:00:00')));
      await log('before', 'ai-run-before', TASK, 'failed', 9);
      await report('ai-run-before', TASK, 'the run before');
      order.forEach((step, i) => clock.when(1000 * (i + 1), steps[step]));

      const { body } = await wait([TASK], { run: RUN });
      const [run] = body.runs as Array<Record<string, unknown>>;

      expect(run.runId).toBe(RUN);
      expect([null, 0.5]).toContain(run.costUsd);
      expect([null, 'this run']).toContain(run.summary);
      expect(run.status).toBe('succeeded');
    });
  });

  describe('one look', () => {
    it('looks again when the ledger changed while it read the logs, so it never puts a saved run with no log', async () => {
      const services = await box.services();
      const reading = (run: LedgerRun): RunLedgerReading => ({ kind: 'read', path: runLedgerFile(box.vault), updatedAt: UPDATED, runs: [run] });
      let reads = 0;
      const runLedgerService = {
        read: async (): Promise<RunLedgerReading> => {
          reads += 1;
          if (reads > 1) {
            // The plugin saves the log, then says so in the ledger: here just after tco read the logs.
            await log('a', RUN, TASK);
            return reading(saved(RUN, TASK));
          }
          return reading(ledgerRun(RUN, TASK, time('01:00:00')));
        },
      };
      const waiting = new AiWaitService({ ...services, runLedgerService, clock, note: line => notes.push(line) });

      const { kind, runs } = await waiting.wait({
        tasks: [{ taskId: TASK, title: 'digest', note: { taskId: TASK, filePath: 'TaskChute/Task/digest.md', name: 'digest' } }],
        runId: RUN, any: false, timeoutMs: 60_000, timeoutText: '1m', begunAt: NOW,
      });

      expect(kind).toBe('done');
      expect(runs).toEqual([{ ...doneRun, outcome: null, summary: null }]);
      expect(reads).toBe(3);
    });

    const flaky = (cannot: (read: number) => boolean) => {
      const path = runLedgerFile(box.vault);
      const state = { reads: 0 };
      const runLedgerService = {
        read: async (): Promise<RunLedgerReading> => {
          state.reads += 1;
          return cannot(state.reads)
            ? { kind: 'unreadable', path, reason: 'EBUSY: resource busy or locked' }
            : { kind: 'read', path, updatedAt: UPDATED, runs: [ledgerRun(RUN, TASK, time('01:00:00'))] };
        },
      };
      return { state, runLedgerService };
    };
    const waitFor = (service: AiWaitService) => service.wait({
      tasks: [{ taskId: TASK, title: 'digest', note: { taskId: TASK, filePath: 'TaskChute/Task/digest.md', name: 'digest' } }],
      runId: RUN, any: false, timeoutMs: 1000, timeoutText: '1s', begunAt: NOW,
    });

    it('looks again a moment later at a ledger it read before and cannot read now, so a run at work gets no not-in-ledger', async () => {
      const { state, runLedgerService } = flaky(read => read === 3 || read === 4);
      const service = new AiWaitService({ ...(await box.services()), runLedgerService, clock, note: line => notes.push(line) });

      const { kind, runs } = await waitFor(service);

      expect(kind).toBe('timed-out');
      expect(runs).toEqual([openRun]);
      expect(clock.sleeps).toEqual([1000, 200, 200]);
      expect(state.reads).toBe(6);
    });

    it('takes a ledger that stays unreadable as it is on the last try of a look', async () => {
      const { runLedgerService } = flaky(read => read >= 3);
      const service = new AiWaitService({ ...(await box.services()), runLedgerService, clock, note: line => notes.push(line) });

      const { runs } = await waitFor(service);

      expect(runs).toEqual([{
        ...openRun, status: null, startedAt: null,
        warnings: [{
          code: 'not-in-ledger',
          message: `The run ledger ${runLedgerFile(box.vault)} cannot be read: EBUSY: resource busy or locked, so tco waits for the log of this run alone and cannot tell whether a newer run replaced it.`,
        }],
      }]);
    });

    const holdOnce = (services: Awaited<ReturnType<typeof box.services>>, path: string): void => {
      const read = services.vault.readFrontmatterText.bind(services.vault);
      let held = true;
      jest.spyOn(services.vault, 'readFrontmatterText').mockImplementation(async (...args: Parameters<typeof read>) => {
        if (args[0] === path && held) {
          held = false;
          throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
        }
        return read(...args);
      });
    };

    it('waits a look on for a log the ledger says was saved while another program holds it, then takes its cost', async () => {
      const services = await box.services();
      ledger(saved(RUN, TASK));
      await log('a', RUN, TASK);
      holdOnce(services, `${MONTH}/a.md`);
      const service = new AiWaitService({ ...services, clock, note: line => notes.push(line) });

      const { kind, runs } = await service.wait({
        tasks: [{ taskId: TASK, title: 'digest', note: { taskId: TASK, filePath: 'TaskChute/Task/digest.md', name: 'digest' } }],
        runId: RUN, any: false, timeoutMs: 5000, timeoutText: '5s', begunAt: NOW,
      });

      expect(kind).toBe('done');
      expect(runs).toEqual([{ ...doneRun, outcome: null, summary: null }]);
      expect(clock.sleeps).toEqual([1000]);
    });

    it('reads again next look a log another program held, though it stays as it is', async () => {
      const services = await box.services();
      await log('a', RUN, TASK);
      holdOnce(services, `${MONTH}/a.md`);
      const service = new AiWaitService({ ...services, clock, note: line => notes.push(line) });

      const { kind, runs } = await service.wait({
        tasks: [{ taskId: TASK, title: 'digest', note: { taskId: TASK, filePath: 'TaskChute/Task/digest.md', name: 'digest' } }],
        runId: RUN, any: false, timeoutMs: 5000, timeoutText: '5s', begunAt: NOW,
      });

      expect(kind).toBe('done');
      expect(runs[0]).toMatchObject({ done: true, costUsd: 0.12 });
      expect(clock.sleeps).toEqual([1000]);
    });

    const service = (services: Awaited<ReturnType<typeof box.services>>) => new AiWaitService({ ...services, clock, note: line => notes.push(line) })
      .wait({
        tasks: [{ taskId: TASK, title: 'digest', note: { taskId: TASK, filePath: 'TaskChute/Task/digest.md', name: 'digest' } }],
        runId: RUN, any: false, timeoutMs: 5000, timeoutText: '5s', begunAt: NOW,
      });

    it('waits a look on while the Logs folder cannot be listed, then takes the cost of the run the ledger says was saved', async () => {
      const services = await box.services();
      ledger(saved(RUN, TASK));
      await log('a', RUN, TASK);
      await report(RUN, TASK);
      const list = services.vault.listFolders.bind(services.vault);
      jest.spyOn(services.vault, 'listFolders')
        .mockImplementationOnce(() => Promise.reject(Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })))
        .mockImplementation(list);

      const { kind, runs } = await service(services);

      expect(kind).toBe('done');
      expect(runs).toEqual([doneRun]);
      expect(clock.sleeps).toEqual([1000]);
    });

    it('waits a look on while a log cannot be looked at, then takes its cost', async () => {
      const services = await box.services();
      ledger(saved(RUN, TASK));
      await log('a', RUN, TASK);
      await report(RUN, TASK);
      const stat = services.vault.stat.bind(services.vault);
      jest.spyOn(services.vault, 'stat')
        .mockImplementationOnce(() => Promise.reject(Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })))
        .mockImplementation(stat);

      const { kind, runs } = await service(services);

      expect(kind).toBe('done');
      expect(runs).toEqual([doneRun]);
      expect(clock.sleeps).toEqual([1000]);
    });

    const holdReport = (services: Awaited<ReturnType<typeof box.services>>, reads: number): void => {
      const read = services.vault.readFileBytes.bind(services.vault);
      let held = reads;
      jest.spyOn(services.vault, 'readFileBytes').mockImplementation(async (...args: Parameters<typeof read>) => {
        if (held > 0) {
          held -= 1;
          throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
        }
        return read(...args);
      });
    };

    it.each([1, 2])('reads again in the same look a report another program holds for %i reads, then gives what it reported', async reads => {
      const services = await box.services();
      ledger(saved(RUN, TASK));
      await log('a', RUN, TASK);
      await report(RUN, TASK);
      holdReport(services, reads);

      const { kind, runs } = await service(services);

      expect(kind).toBe('done');
      expect(runs).toEqual([doneRun]);
      expect(clock.sleeps).toEqual(Array(reads).fill(200));
    });

    it('gives an ended run with report-unreadable, not replaced, when its report is held on all 3 reads', async () => {
      const services = await box.services();
      ledger(saved(RUN, TASK), ledgerRun(NEWER, TASK, time('01:10:00')));
      await log('a', RUN, TASK);
      await report(RUN, TASK);
      holdReport(services, 3);

      const { kind, runs } = await service(services);

      expect(kind).toBe('done');
      expect(runs).toEqual([{
        ...doneRun, outcome: null, summary: null, newRunId: NEWER,
        warnings: [{
          code: 'report-unreadable',
          message: `The report of this run was left out: tco cannot read the AI run report ${LOGS}/${RUN}.report.json (EBUSY: resource busy or locked), and left it as it is.`,
        }],
      }]);
      expect(clock.sleeps).toEqual([200, 200]);
    });

    (process.platform === 'win32' ? it.skip : it)('does not wait on a log that gives EPERM, a lasting refusal off Windows', async () => {
      const services = await box.services();
      ledger(saved(RUN, TASK));
      await log('a', RUN, TASK);
      jest.spyOn(services.vault, 'readFrontmatterText').mockRejectedValue(Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }));

      const { kind, runs } = await service(services);

      expect(kind).toBe('done');
      expect(runs[0]).toMatchObject({ done: true, costUsd: null, warnings: [{ code: 'log-unavailable' }] });
      expect(clock.sleeps).toEqual([]);
    });

    it('gives an ended run at once with report-unreadable when its report can never be read', async () => {
      const services = await box.services();
      ledger(saved(RUN, TASK));
      await log('a', RUN, TASK);
      jest.spyOn(services.vault, 'readFileBytes').mockRejectedValue(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }));

      const { kind, runs } = await service(services);

      expect(kind).toBe('done');
      expect(runs).toEqual([{
        ...doneRun, outcome: null, summary: null,
        warnings: [{
          code: 'report-unreadable',
          message: `The report of this run was left out: tco cannot read the AI run report ${LOGS}/${RUN}.report.json (EACCES: permission denied), and left it as it is.`,
        }],
      }]);
      expect(clock.sleeps).toEqual([]);
    });

    it('gives an ended run at once with log-unavailable when its log can never be read', async () => {
      const services = await box.services();
      ledger(saved(RUN, TASK));
      await log('a', RUN, TASK);
      jest.spyOn(services.vault, 'readFrontmatterText').mockRejectedValue(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }));

      const { kind, runs } = await service(services);

      expect(kind).toBe('done');
      expect(runs[0]).toMatchObject({ done: true, costUsd: null, warnings: [{ code: 'log-unavailable' }] });
      expect(clock.sleeps).toEqual([]);
    });

    it('reads a log it cannot take once while it stays as it is', async () => {
      const services = await box.services();
      await box.write(`${MONTH}/broken.md`, '---\nstatus: succeeded\n---\n');
      await log('a', 'ai-run-before', TASK);
      ledger(ledgerRun(RUN, TASK, time('01:00:00')));
      const entryAt = jest.spyOn(services.aiRunLogService, 'entryAt');
      const waiting = new AiWaitService({ ...services, clock, note: line => notes.push(line) });

      const { kind } = await waiting.wait({
        tasks: [{ taskId: TASK, title: 'digest', note: { taskId: TASK, filePath: 'TaskChute/Task/digest.md', name: 'digest' } }],
        runId: RUN, any: false, timeoutMs: 5000, timeoutText: '5s', begunAt: NOW,
      });

      expect(kind).toBe('timed-out');
      expect(entryAt.mock.calls.map(([path]) => path).sort()).toEqual([`${MONTH}/a.md`, `${MONTH}/broken.md`]);
    });
  });

  describe('the fields of a run', () => {
    const ORDER = ['taskId', 'runId', 'title', 'done', 'queued', 'status', 'outcome', 'summary', 'artifacts', 'startedAt', 'endedAt',
      'durationSec', 'costUsd', 'exitCode', 'newRunId'];
    const keysOf = (body: Record<string, unknown>): string[][] => (body.runs as Array<Record<string, unknown>>).map(run => Object.keys(run));

    it('lists them in the order of the docs, warnings last, for a run that ended and one that did not', async () => {
      ledger(saved(RUN, TASK, 'interrupted'), ledgerRun(NEWER, OTHER, time('02:00:00')));
      await log('a', RUN, TASK, 'interrupted');

      expect(keysOf((await wait([TASK, OTHER], { timeout: '0.02' })).body)).toEqual([[...ORDER, 'warnings'], ORDER]);
    });

    it('lists them in the order of the docs for a terminal run returned by its report', async () => {
      ledger({ ...ledgerRun(RUN, TASK, time('01:00:00')), mode: 'terminal' });
      await report(RUN, TASK);

      expect(keysOf((await wait([TASK], { run: RUN })).body)).toEqual([[...ORDER, 'warnings']]);
    });
  });

  describe('as people read it', () => {
    const text = (options: { run?: string } = {}) =>
      box.text(services => aiWaitCommand(services, [TASK], { json: false, timeout: '1', ...options }, { clock, note: line => notes.push(line) }, NOW));

    it.each([
      ['terminal', 'its terminal was open', 'its tab is closed'],
      ['chat', 'its chat was open', 'its chat is closed'],
    ])('says a %s run that reported has no known end, and by its warning alone whether it was open', async (mode, wasOpen, closed) => {
      const linesWith = (warning: string): string =>
        [`digest (${RUN}): reported, end not known`, '  reported succeeded: 3 件を要約した', `  Warning: ${warning}`].join('\n');
      const open = { ...ledgerRun(RUN, TASK, time('01:00:00')), mode };
      await report(RUN, TASK);

      ledger(open);
      expect((await text({ run: RUN })).stdout).toBe(linesWith(stillOpen(wasOpen, closed).message));

      const quietSince = new Date(NOW.getTime() - 600_000).toISOString();
      placeLedger(box.vault, composeLedger(quietSince, [open]));
      expect((await text({ run: RUN })).stdout).toBe(linesWith(notKnownOpen(quietSince, mode).message));
    });

    it('says with the words the tco guide tells agents to look for that an open chat is not known, and only then', async () => {
      const words = 'is still open is not known';
      const open = { ...ledgerRun(RUN, TASK, time('01:00:00')), mode: 'chat' };
      await report(RUN, TASK);

      ledger(open);
      expect((await text({ run: RUN })).stdout).not.toContain(words);
      placeLedger(box.vault, composeLedger(new Date(NOW.getTime() - 600_000).toISOString(), [open]));
      expect((await text({ run: RUN })).stdout).toContain(words);
      expect(SKILLS.find(({ name }) => name === 'tco')?.body).toMatch(new RegExp(`\\| \`terminal-still-open\` \\|.*\`${words}\``));
    });

    it('says a run whose CLI ended, which the ledger still says is running, is one whose CLI ended', async () => {
      ledger({ ...ledgerRun(RUN, TASK, time('01:00:00')), cliEndedAt: time('01:05:30') });

      expect((await text({ run: RUN })).stdout.split('\n')[0]).toBe(`digest (${RUN}): its CLI ended, 330s`);
    });

    it('prints no control character of an error that is no TcoError', async () => {
      ledger();
      const services = await box.services();
      jest.spyOn(services.vault, 'listFolders').mockRejectedValue(new Error('EIO: i/o error, scandir TaskChute/AI/Logs/\u001b]0;x\u0007'));
      const run = await box.text(() => aiWaitCommand(services, [TASK], { json: false, timeout: '0.01' }, { clock }, NOW));

      expect(run.stderr).toBe('Error: EIO: i/o error, scandir TaskChute/AI/Logs/]0;x');
    });

    it('prints no control character a ledger holds', async () => {
      ledger(ledgerRun(RUN, 'tc-task-\u001b]0;x\u0007', time('01:00:00')));

      expect((await text({ run: RUN })).stderr)
        .toBe(`Error: digest (${TASK}) has no run ${RUN}: ${RUN} is a run of tc-task-]0;x in the run ledger ${runLedgerFile(box.vault)}.`);
    });
  });
});
