import type { AiRunLogEntry } from '../../src/services/AiRunLogService';
import type { LogOwner } from '../../src/services/aiRunHistory';
import type { LedgerRun } from '../../src/services/RunLedgerService';
import {
  pickRun, settle, type LedgerLook, type ReportLook, type RunLook, type Settled, type UnreadLog, type WaitRun, type WaitTarget,
} from '../../src/services/aiWaitSettle';

/** Rows of LEV-538 3 (the table of scenes), as the owner settled them for tco ai wait on 2026-12-18 (LEV-483). */

const TASK = 'tc-task-digest';
const A = 'ai-run-1797417985982-1-858f0151';
const B = 'ai-run-1797418290450-2-4cff005b';
const LEDGER = '/home/.taskchute/runtime/0123456789abcdef01234567.json';
const LOG = 'TaskChute/AI/Logs/2026-12/20261216-194625-digest.md';
const T0 = '2026-12-16T10:46:25.982Z';
const T1 = '2026-12-16T10:50:02.114Z';
const T2 = '2026-12-16T10:51:30.450Z';

function runOf(settled: Settled): WaitRun {
  if (settled.kind === 'other-task') throw new Error(`no run: ${settled.because}`);
  return settled.run;
}

const target: WaitTarget = { taskId: TASK, title: 'Digest', runId: A, picked: null };
const pickedEnded: WaitTarget = { ...target, picked: { at: T2, endedBefore: true } };

function run(overrides: Partial<LedgerRun> = {}): LedgerRun {
  return { runId: A, taskId: TASK, mode: 'headless', status: 'running', startedAt: T0, endedAt: null, log: null, ...overrides };
}

const ended = (status: string, log: string, more: Partial<LedgerRun> = {}): LedgerRun => run({ status, endedAt: T1, log, ...more });

function logOf(status: string, more: { taskId?: string; runId?: string } = {}): AiRunLogEntry {
  return {
    run: { logPath: LOG, status, mode: 'headless', startedAt: T0, endedAt: T1, exitCode: 0, costUsd: 0.12, numTurns: 3, error: null },
    at: Date.parse(T0),
    runId: more.runId ?? A,
    taskPath: 'TaskChute/Task/digest.md',
    taskName: 'digest',
    claim: { by: 'taskId', taskId: more.taskId ?? TASK },
    host: 'claude',
    recipePath: null,
  };
}

const ledger = (...runs: LedgerRun[]): LedgerLook => ({ kind: 'read', path: LEDGER, updatedAt: T2, runs });
const report = (outcome: 'succeeded' | 'failed', more: { taskId?: string; runId?: string } = {}): ReportLook => ({
  kind: 'read',
  path: `TaskChute/AI/Logs/${A}.report.json`,
  report: { taskId: more.taskId ?? TASK, runId: more.runId ?? A, outcome, summary: '受信箱の 12 件を 3 つに分けた', artifacts: ['Notes/Inbox.md'], reportedAt: T1 },
});
/** Whose run a log is, as ownersAmong tells it of a log whose task_path names no note with a taskId. */
const ownerOf = ({ claim }: AiRunLogEntry): LogOwner => {
  if (claim.by === 'taskId') return claim.taskId === TASK ? 'this' : 'other';
  return claim.by === 'nobody' ? 'other' : 'untold';
};
const look = (ledgerLook: LedgerLook, logs: AiRunLogEntry[] = [], reportLook: ReportLook = { kind: 'none' }, unread: UnreadLog[] = []): RunLook =>
  ({ ledger: ledgerLook, logs: logs.map(log => ({ log, owner: ownerOf(log) })), unread, report: reportLook, quietLedgerSince: null });

const waitingRun = {
  taskId: TASK, runId: A, title: 'Digest', done: false, queued: false, status: 'running', outcome: null, summary: null, artifacts: [],
  startedAt: T0, endedAt: null, durationSec: null, costUsd: null, exitCode: null, newRunId: null,
};
const loggedRun = (status: string) => ({
  ...waitingRun, done: true, status, endedAt: T1, durationSec: 216, costUsd: 0.12, exitCode: 0,
});
const REPORTED = { outcome: 'succeeded', summary: '受信箱の 12 件を 3 つに分けた', artifacts: ['Notes/Inbox.md'] };

const NOT_IN_LEDGER = (why: string) => ({
  code: 'not-in-ledger',
  message: `${why}, so tco waits for the log of this run alone and cannot tell whether a newer run replaced it.`,
});
const UNLISTED = {
  code: 'not-in-ledger',
  message: `The run ledger ${LEDGER} does not list this run (another window, or another computer, may run it), so tco waits for its log alone and cannot tell whether a newer run replaced it.`,
};
const MAY_STILL_RUN = {
  code: 'may-still-run',
  message: 'The run is interrupted, which is no proof its AI stopped (Obsidian quit or reloaded while it ran): do not start it again before you know it ended.',
};

describe('settle: the usual course', () => {
  it('waits for a run at work', () => {
    expect(settle(target, look(ledger(run())))).toEqual({ kind: 'waiting', run: waitingRun });
  });

  it.each(['succeeded', 'failed'])('returns a run that %s once its log is saved, with the log\'s time and cost', status => {
    expect(settle(target, look(ledger(ended(status, 'saved')), [logOf(status)])))
      .toEqual({ kind: 'done', run: loggedRun(status) });
  });

  it('returns a run that failed to start, logged as failed', () => {
    expect(runOf(settle(target, look(ledger(ended('failed', 'saved')), [logOf('failed')])))).toMatchObject({ done: true, status: 'failed' });
  });

  it('waits for a run in the queue, and says it is queued', () => {
    expect(settle(target, look(ledger(run({ status: 'starting', startedAt: null }))))).toEqual({
      kind: 'waiting',
      run: { ...waitingRun, status: 'starting', startedAt: null, queued: true },
    });
  });

  it('returns a queued run that was taken out of the queue as stopped, with no time', () => {
    expect(settle(target, look(ledger(run({ status: 'stopped', startedAt: null, endedAt: T1, log: 'none' })))))
      .toEqual({ kind: 'done', run: { ...waitingRun, done: true, status: 'stopped', startedAt: null, endedAt: T1 } });
  });

  it('returns a stopped run once its log is saved', () => {
    expect(settle(target, look(ledger(ended('stopped', 'saved')), [logOf('stopped')]))).toEqual({ kind: 'done', run: loggedRun('stopped') });
  });

  it('waits while the log of a run that ended is being saved', () => {
    expect(settle(target, look(ledger(ended('succeeded', 'saving'))))).toEqual({
      kind: 'waiting',
      run: { ...waitingRun, status: 'succeeded', endedAt: T1, durationSec: 216 },
    });
  });

  it('waits on a log state it does not know', () => {
    expect(settle(target, look(ledger(ended('succeeded', 'archived')))).kind).toBe('waiting');
  });

  it('returns a run whose log could not be saved, its cost unknown, with log-unavailable', () => {
    expect(settle(target, look(ledger(ended('succeeded', 'failed')), [logOf('succeeded')]))).toEqual({
      kind: 'done',
      run: {
        ...waitingRun, done: true, status: 'succeeded', endedAt: T1, durationSec: 216,
        warnings: [{ code: 'log-unavailable', message: 'The plugin could not save the log of this run: its cost and exit code are not known.' }],
      },
    });
  });

  it('says so of a run the ledger says was logged when no log has its run_id', () => {
    expect(runOf(settle(target, look(ledger(ended('succeeded', 'saved'))))).warnings).toEqual([{
      code: 'log-unavailable',
      message: `The run ledger says the log of this run was saved, yet no log in the vault has run_id ${A}: its cost and exit code are not known.`,
    }]);
  });

  it('waits on, with log-unavailable, while a log tco could not read may be the one the ledger says was saved', () => {
    expect(settle(target, look(ledger(ended('succeeded', 'saved')), [], { kind: 'none' }, [{ path: LOG, month: '2026-12' }, { path: 'TaskChute/AI/Logs/2026-11', month: '2026-11' }]))).toEqual({
      kind: 'waiting',
      run: {
        ...waitingRun, status: 'succeeded', endedAt: T1, durationSec: 216,
        warnings: [{
          code: 'log-unavailable',
          message: `The run ledger says the log of this run was saved, yet tco could not read ${LOG} and 1 more (another program may hold it): it reads again on the next look.`,
        }],
      },
    });
  });

  it('waits on, with log-unavailable, while the Logs folder itself could not be listed', () => {
    const settled = settle(target, look(ledger(ended('succeeded', 'saved')), [], { kind: 'none' }, [{ path: 'TaskChute/AI/Logs', month: null }]));

    expect(settled.kind).toBe('waiting');
    expect(runOf(settled).warnings).toEqual([{
      code: 'log-unavailable',
      message: 'The run ledger says the log of this run was saved, yet tco could not read TaskChute/AI/Logs (another program may hold it): it reads again on the next look.',
    }]);
  });

  it('does not wait on a note it could not read in a month the log of this run cannot be in', () => {
    const settled = settle(target, look(ledger(ended('succeeded', 'saved')), [], { kind: 'none' }, [{ path: 'TaskChute/AI/Logs/2026-10/old.md', month: '2026-10' }]));

    expect(settled.kind).toBe('done');
    expect(runOf(settled).warnings).toEqual([{
      code: 'log-unavailable',
      message: `The run ledger says the log of this run was saved, yet no log in the vault has run_id ${A}: its cost and exit code are not known.`,
    }]);
  });

  it('waits on a note it could not read in the month after the start, which the time zone of the plugin may have put the log in', () => {
    const settled = settle(target, look(ledger(ended('succeeded', 'saved')), [], { kind: 'none' }, [{ path: 'TaskChute/AI/Logs/2027-01/a.md', month: '2027-01' }]));

    expect(settled.kind).toBe('waiting');
  });

  it('does not take the log of another task with the run_id for its own, and names it', () => {
    const settled = settle(target, look(ledger(ended('succeeded', 'saved')), [logOf('succeeded', { taskId: 'tc-task-other' })]));

    expect(runOf(settled)).toMatchObject({ done: true, costUsd: null });
    expect(runOf(settled).warnings).toEqual([{
      code: 'log-unavailable',
      message: `The run ledger says the log of this run was saved, yet its log ${LOG} is of tc-task-other: its cost and exit code are not known.`,
    }]);
  });
});

describe('settle: a run again and a follow-up', () => {
  it('keeps waiting for A when the plugin refused to start B beside it', () => {
    expect(settle(target, look(ledger(run())))).toEqual({ kind: 'waiting', run: waitingRun });
  });

  it.each(['stopped', 'succeeded', 'failed', 'interrupted'])('returns A that %s, with B as newRunId, when B started after it', status => {
    const settled = settle(target, look(ledger(ended(status, 'saved'), run({ runId: B, startedAt: T2 })), [logOf(status)]));

    expect(settled).toMatchObject({ kind: 'done', run: { done: true, status, newRunId: B } });
  });

  it('says A was replaced when B started before A ended', () => {
    expect(settle(target, look(ledger(run(), run({ runId: B, startedAt: T2 }))))).toEqual({ kind: 'replaced', run: { ...waitingRun, newRunId: B } });
  });

  it('takes the last of the newer runs by their start, not their order in the ledger', () => {
    const C = 'ai-run-1797418290999-3-00000000';
    const settled = settle(target, look(ledger(ended('stopped', 'none'), run({ runId: C, startedAt: '2026-12-16T11:00:00.000Z' }), run({ runId: B, startedAt: T2 }))));

    expect(runOf(settled).newRunId).toBe(C);
  });

  it('is not replaced by a run of another task, nor by one that started before it', () => {
    const settled = settle(target, look(ledger(run({ runId: B, startedAt: '2026-12-16T10:00:00.000Z' }), run(), run({ runId: 'ai-run-x', taskId: 'tc-task-other', startedAt: T2 }))));

    expect(settled).toEqual({ kind: 'waiting', run: waitingRun });
  });
});

describe('settle: a terminal', () => {
  const terminal = (more: Partial<LedgerRun> = {}): LedgerRun => run({ mode: 'terminal', ...more });

  it('returns a run that reported while its tab stays open, with terminal-still-open and no end, time or cost', () => {
    expect(settle(target, look(ledger(terminal()), [], report('succeeded')))).toEqual({
      kind: 'done',
      run: {
        ...waitingRun, ...REPORTED, done: true,
        warnings: [{
          code: 'terminal-still-open',
          message: 'The run reported its work done while its terminal stays open, so its end, time and cost are not known yet: see tco ai logs once its tab is closed.',
        }],
      },
    });
  });

  it('waits for a run that did not report while its tab stays open', () => {
    expect(settle(target, look(ledger(terminal())))).toEqual({ kind: 'waiting', run: waitingRun });
  });

  it('returns a run that reported and then had its tab closed, with the outcome it reported', () => {
    expect(settle(target, look(ledger(terminal({ status: 'stopped', endedAt: T1, log: 'saved' })), [logOf('stopped')], report('failed'))))
      .toEqual({ kind: 'done', run: { ...loggedRun('stopped'), ...REPORTED, outcome: 'failed' } });
  });

  it('returns a run whose tab was closed without a report, with no outcome', () => {
    expect(settle(target, look(ledger(terminal({ status: 'stopped', endedAt: T1, log: 'saved' })), [logOf('stopped')])))
      .toEqual({ kind: 'done', run: loggedRun('stopped') });
  });

  it('waits past a report for a run that ends with its process', () => {
    expect(settle(target, look(ledger(terminal({ endsWithProcess: true })), [], report('succeeded'))).kind).toBe('waiting');
  });

  it('returns a run when its CLI ended, at that time, though the ledger still says running; with log-unavailable while its log is not there', () => {
    expect(settle(target, look(ledger(terminal({ endsWithProcess: true, cliEndedAt: T1 }))))).toEqual({
      kind: 'done',
      run: {
        ...waitingRun, done: true, endedAt: T1, durationSec: 216,
        warnings: [{
          code: 'log-unavailable',
          message: `The CLI of this run ended, yet no log in the vault has run_id ${A} so far: its cost and exit code are not known. See tco ai logs in a moment.`,
        }],
      },
    });
  });

  it('takes the cost of a run whose CLI ended from its log, when the log is there', () => {
    expect(settle(target, look(ledger(terminal({ cliEndedAt: T1 })), [logOf('succeeded')])))
      .toEqual({ kind: 'done', run: loggedRun('succeeded') });
  });

  it('is not replaced by a newer run once its CLI ended', () => {
    expect(runOf(settle(target, look(ledger(terminal({ cliEndedAt: T1 }), run({ runId: B, startedAt: T2 }))))))
      .toMatchObject({ done: true, newRunId: B });
  });
});

describe('settle: a chat', () => {
  const chat = (more: Partial<LedgerRun> = {}): LedgerRun => run({ mode: 'chat', ...more });

  it('returns a run that reported while its chat stays open, with terminal-still-open and no end, time or cost', () => {
    expect(settle(target, look(ledger(chat()), [], report('succeeded')))).toEqual({
      kind: 'done',
      run: {
        ...waitingRun, ...REPORTED, done: true,
        warnings: [{
          code: 'terminal-still-open',
          message: 'The run reported its work done while its chat stays open, so its end, time and cost are not known yet: see tco ai logs once its chat is closed.',
        }],
      },
    });
  });

  it('waits for a run that did not report while its chat stays open', () => {
    expect(settle(target, look(ledger(chat())))).toEqual({ kind: 'waiting', run: waitingRun });
  });

  it('returns a run that reported while it is said to be starting still', () => {
    expect(settle(target, look(ledger(chat({ status: 'starting' })), [], report('succeeded')))).toMatchObject({ kind: 'done', run: { done: true, status: 'starting' } });
  });

  it.each([
    ['with its report', report('failed'), { ...REPORTED, outcome: 'failed' }],
    ['without a report', undefined, {}],
  ])('returns a run whose chat was closed %s as its log says, without terminal-still-open', (_name, reported, fields) => {
    expect(settle(target, look(ledger(chat({ status: 'stopped', endedAt: T1, log: 'saved' })), [logOf('stopped')], reported)))
      .toEqual({ kind: 'done', run: { ...loggedRun('stopped'), ...fields } });
  });

  it.each([['with its report', report('succeeded')], ['without a report', undefined]])('waits while the log of a closed chat is being saved, %s', (_name, reported) => {
    expect(settle(target, look(ledger(chat({ status: 'stopped', endedAt: T1, log: 'saving' })), [], reported)).kind).toBe('waiting');
  });

  it('returns a chat cut off with no log, waits once its log is being saved after all, then returns with the cost', () => {
    const cutOff = (log: string): LedgerRun => chat({ status: 'interrupted', endedAt: T1, log });

    expect(settle(target, look(ledger(cutOff('none'))))).toMatchObject({ kind: 'done', run: { costUsd: null, warnings: [MAY_STILL_RUN] } });
    expect(settle(target, look(ledger(cutOff('saving')))).kind).toBe('waiting');
    expect(settle(target, look(ledger(cutOff('saved')), [logOf('interrupted')]))).toEqual({ kind: 'done', run: { ...loggedRun('interrupted'), warnings: [MAY_STILL_RUN] } });
  });

  it('waits by the ledger, not by a log written before the ledger says the chat is over', () => {
    expect(settle(target, look(ledger(chat()), [logOf('interrupted')]))).toEqual({ kind: 'waiting', run: waitingRun });
  });

  it('waits past a report for a run of a mode it does not know', () => {
    expect(settle(target, look(ledger(run({ mode: 'voice' })), [], report('succeeded'))).kind).toBe('waiting');
  });
});

describe('settle: Obsidian and the computer', () => {
  it('returns a conversation cut by a reload as interrupted, with may-still-run', () => {
    expect(settle(target, look(ledger(ended('interrupted', 'none'))))).toEqual({
      kind: 'done',
      run: { ...waitingRun, done: true, status: 'interrupted', endedAt: T1, durationSec: 216, warnings: [MAY_STILL_RUN] },
    });
  });

  it('keeps waiting for a terminal that a reload reconnected', () => {
    expect(settle(target, look(ledger(run({ mode: 'terminal' })))).kind).toBe('waiting');
  });

  it('returns a terminal that a reload could not reconnect as interrupted, with may-still-run', () => {
    expect(settle(target, look(ledger(run({ mode: 'terminal', status: 'interrupted', endedAt: T1, log: 'saved' })), [logOf('interrupted')])))
      .toEqual({ kind: 'done', run: { ...loggedRun('interrupted'), warnings: [MAY_STILL_RUN] } });
  });

  it('keeps waiting while Obsidian is gone and the ledger still says running', () => {
    expect(settle(target, look(ledger(run())))).toEqual({ kind: 'waiting', run: waitingRun });
  });

  it('returns a queued run that AI tasks being turned off took out as stopped', () => {
    expect(runOf(settle(target, look(ledger(run({ status: 'stopped', startedAt: null, endedAt: T1, log: 'none' }))))))
      .toMatchObject({ done: true, status: 'stopped', queued: false });
  });

  it('waits by its log for a run the ledger lost (a second window), with not-in-ledger', () => {
    expect(settle(target, look(ledger()))).toEqual({
      kind: 'waiting',
      run: { ...waitingRun, status: null, startedAt: null, warnings: [UNLISTED] },
    });
  });

  it('returns a run the ledger lost once its log is there', () => {
    expect(settle(target, look(ledger(), [logOf('succeeded')]))).toEqual({ kind: 'done', run: { ...loggedRun('succeeded'), warnings: [UNLISTED] } });
  });

  it('takes no newRunId for a run the ledger does not list, as its log may be of another clock', () => {
    expect(runOf(settle(target, look(ledger(run({ runId: B, startedAt: T2 })), [logOf('succeeded')]))).newRunId).toBeNull();
  });

  it('reads the last of the logs with its run_id, by the number the plugin adds to a name taken', () => {
    const named = (suffix: string, costUsd: number): AiRunLogEntry => {
      const entry = logOf('succeeded');
      return { ...entry, run: { ...entry.run, logPath: LOG.replace('.md', `${suffix}.md`), costUsd } };
    };

    expect(runOf(settle(target, look(ledger(ended('succeeded', 'saved')), [named('-10', 0.3), named('-2', 0.2), named('', 0.1)]))).costUsd).toBe(0.3);
  });

  it('returns the interrupted log of a run the ledger does not list, with may-still-run', () => {
    expect(runOf(settle(target, look(ledger(), [logOf('interrupted')]))).warnings).toEqual([UNLISTED, MAY_STILL_RUN]);
  });
});

describe('settle: no ledger to use', () => {
  const why = `There is no run ledger at ${LEDGER} (it needs a TaskChute version that writes the run ledger)`;

  it('waits by the log alone, with not-in-ledger', () => {
    expect(settle(target, look({ kind: 'unusable', why }))).toEqual({
      kind: 'waiting',
      run: { ...waitingRun, status: null, startedAt: null, warnings: [NOT_IN_LEDGER(why)] },
    });
  });

  it('returns the run once its log is there, with no newer run', () => {
    expect(settle(target, look({ kind: 'unusable', why }, [logOf('failed')]))).toEqual({
      kind: 'done',
      run: { ...loggedRun('failed'), warnings: [NOT_IN_LEDGER(why)] },
    });
  });
});

describe('settle: whose run it is, and its report', () => {
  it('tells of a run the ledger lists under another task', () => {
    expect(settle(target, look(ledger(run({ taskId: 'tc-task-other' }))))).toEqual({
      kind: 'other-task',
      because: `${A} is a run of tc-task-other in the run ledger ${LEDGER}`,
    });
  });

  it('follows a log of this task over a ledger that lists the run under another task, as tco ai report does', () => {
    expect(settle(target, look(ledger(ended('succeeded', 'saved', { taskId: 'tc-task-other' })), [logOf('succeeded')]))).toEqual({
      kind: 'done',
      run: {
        ...loggedRun('succeeded'),
        warnings: [{
          code: 'not-in-ledger',
          message: `The run ledger ${LEDGER} lists this run as one of tc-task-other, yet its log is of this task: tco follows the log, as tco ai report does, and cannot tell whether a newer run replaced it.`,
        }],
      },
    });
  });

  it('tells of a run the ledger lists under another task while its log names no task', () => {
    const untold = { ...logOf('succeeded'), claim: { by: 'path' as const, taskPath: 'TaskChute/Task/digest.md' } } as AiRunLogEntry;

    expect(settle(target, look(ledger(run({ taskId: 'tc-task-other' })), [untold])).kind).toBe('other-task');
  });

  it('tells of a run only a log of another task has', () => {
    expect(settle(target, look(ledger(), [logOf('succeeded', { taskId: 'tc-task-other' })]))).toEqual({
      kind: 'other-task',
      because: `its log ${LOG} is of tc-task-other`,
    });
  });

  it('tells of a run only a shell session logged, which is no task\'s run, as tco ai report does', () => {
    const shell = { ...logOf('succeeded'), claim: { by: 'nobody' as const } } as AiRunLogEntry;

    expect(settle(target, look(ledger(), [shell]))).toEqual({ kind: 'other-task', because: `its log ${LOG} is of no task (a shell session)` });
  });

  it('leaves out a report of another run, with report-unreadable', () => {
    const settled = settle(target, look(ledger(ended('succeeded', 'saved')), [logOf('succeeded')], report('succeeded', { taskId: 'tc-task-other' })));

    expect(settled).toEqual({
      kind: 'done',
      run: {
        ...loggedRun('succeeded'),
        warnings: [{
          code: 'report-unreadable',
          message: `The report of this run was left out: TaskChute/AI/Logs/${A}.report.json is the report of tc-task-other (${A}), not of ${TASK} (${A}).`,
        }],
      },
    });
  });

  it('leaves out a report it cannot read, with report-unreadable, and waits on', () => {
    expect(settle(target, look(ledger(run()), [], { kind: 'unreadable', why: 'it is not UTF-8 text' }))).toEqual({
      kind: 'waiting',
      run: { ...waitingRun, warnings: [{ code: 'report-unreadable', message: 'The report of this run was left out: it is not UTF-8 text' }] },
    });
  });

  it('waits on, with log-unavailable, for a run whose CLI ended while a log of its month could not be read', () => {
    const settled = settle(target, look(ledger(run({ cliEndedAt: T1 })), [], { kind: 'none' }, [{ path: LOG, month: '2026-12' }]));

    expect(settled.kind).toBe('waiting');
    expect(runOf(settled).warnings).toEqual([{
      code: 'log-unavailable',
      message: `The CLI of this run ended, yet tco could not read ${LOG} (another program may hold it): it reads again on the next look.`,
    }]);
  });

  it('shows what a run reported while it is still at work', () => {
    expect(runOf(settle(target, look(ledger(run()), [], report('succeeded'))))).toMatchObject({ done: false, ...REPORTED });
  });

  it('says a run picked without --run had ended before the wait, with ended-before-wait', () => {
    expect(settle(pickedEnded, look(ledger(ended('succeeded', 'saved')), [logOf('succeeded')]))).toEqual({
      kind: 'done',
      run: {
        ...loggedRun('succeeded'),
        warnings: [{ code: 'ended-before-wait', message: `This run had ended (at ${T1}) before the wait began. To wait for a run you started, give --run <runId>.` }],
      },
    });
  });

  it('says a run taken from its log is no longer in the ledger, which keeps an ended run for a week', () => {
    expect(runOf(settle(pickedEnded, look(ledger(), [logOf('succeeded')]))).warnings).toEqual([
      {
        code: 'not-in-ledger',
        message: `The run ledger ${LEDGER} no longer lists this run (it keeps an ended run for a week), so tco reads its log alone and cannot tell whether a newer run replaced it.`,
      },
      { code: 'ended-before-wait', message: `This run had ended (at ${T1}) before the wait began. To wait for a run you started, give --run <runId>.` },
    ]);
  });
});

describe('pickRun', () => {
  it('takes the run at work over one that ended later', () => {
    expect(pickRun([run({ runId: B, startedAt: T2, status: 'succeeded', endedAt: T2, log: 'saved' }), run()], TASK)).toEqual({ runId: A, endedBeforeWait: false });
  });

  it('takes a queued run over one at work', () => {
    expect(pickRun([run(), run({ runId: B, startedAt: null, status: 'starting' })], TASK)).toEqual({ runId: B, endedBeforeWait: false });
  });

  it('skips a run whose CLI ended for the newer one at work beside it', () => {
    expect(pickRun([run({ runId: B, startedAt: T2 }), run({ cliEndedAt: T1, startedAt: '2026-12-16T12:00:00.000Z' })], TASK))
      .toEqual({ runId: B, endedBeforeWait: false });
  });

  it('takes the run that ended last when all ended, marked as ended before the wait', () => {
    expect(pickRun([ended('succeeded', 'saved', { runId: B, startedAt: T2, endedAt: '2026-12-16T10:55:00.000Z' }), ended('failed', 'saved')], TASK))
      .toEqual({ runId: B, endedBeforeWait: true });
  });

  it('takes a run that ended after a queued one was cancelled, though that was queued after it started', () => {
    const cancelled = run({ runId: B, startedAt: null, status: 'cancelled', endedAt: T1, log: 'none' });

    expect(pickRun([ended('succeeded', 'saved', { endedAt: T2 }), cancelled], TASK)).toEqual({ runId: A, endedBeforeWait: true });
  });

  it('takes none of another task', () => {
    expect(pickRun([run({ taskId: 'tc-task-other' })], TASK)).toBeNull();
  });
});
