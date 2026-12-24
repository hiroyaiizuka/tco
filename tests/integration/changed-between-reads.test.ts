import type { PathLike } from 'node:fs';
import fsp from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { ExecutionSandbox, at } from './execution-sandbox';
import { RUNNING } from './pastDayStart';

const DAY = '2026-02-26';
const NOTE = 'TaskChute/Task/読み込みの間.md';
const ID = 'tc-task-between-reads-001';

type Kind = 'state' | 'notes' | 'log' | 'timers';

function kindOf(path: string): Kind | undefined {
  const name = basename(path);
  if (name.endsWith('-state.json')) return 'state';
  if (name.endsWith('-tasks.json') || name.endsWith('.jsonl')) return 'log';
  if (name === basename(RUNNING)) return 'timers';
  return basename(dirname(path)) === 'Task' ? 'notes' : undefined;
}

/** Another process gets in once tco has read the files of `kind`, right before it reads one of another kind. */
function onceRead(kind: Kind, act: () => Promise<unknown>): { ran: boolean } {
  const spy = jest.spyOn(fsp, 'readFile') as unknown as jest.SpyInstance<Promise<unknown>, unknown[]>;
  const real = spy.getMockImplementation()!;
  const state = { ran: false };
  let last: Kind | undefined;
  spy.mockImplementation(async (...args: unknown[]) => {
    const reading = kindOf(String(args[0] as PathLike));
    if (reading && !state.ran) {
      if (last === kind && reading !== kind) {
        state.ran = true;
        await act();
      }
      last = reading;
    }
    return real(...args);
  });
  return state;
}

const ownRunning = { rows: ['own running'], again: { exitCode: 1, code: 'conflict', error: 'is already running on' } };
const duplicateRunning = { ...ownRunning, rows: ['duplicate running'] };
// The run is the duplicate's: the task's own row stays to do (LEV-747).
const duplicateDone = { rows: ['duplicate done', 'own idle'], again: { exitCode: 1, code: 'conflict', error: 'is already done on' } };
const stopMissed = { rows: ['own idle', 'duplicate idle'], again: 'started' } as const;

/**
 * tco reads a day's state, then the notes, the log and the timers, and another process stops or starts a timer between
 * two of them. What tco comes to was taken from tco before LEV-569 (bfc5b1a), its gaps too: a stop between the log and
 * the timers is in neither, and a duplicate made after the state is read takes over the task's own row.
 */
describe('a timer stopped or started between two reads of a day (LEV-569)', () => {
  const box = new ExecutionSandbox();
  let duplicate: string | undefined;

  beforeEach(async () => {
    await box.setUp();
    await box.write(NOTE, ['---', `taskId: ${ID}`, 'tags: [task]', `target_date: '${DAY}'`, '---', '', 'body', ''].join('\n'));
    await box.write(RUNNING, '[]');
    duplicate = undefined;
  });
  afterEach(() => box.tearDown());

  const makeDuplicate = async (time: string): Promise<string> =>
    (duplicate = (await (await box.services()).taskDuplicateService.duplicate(ID, DAY, at(DAY, time))).instanceId);
  const start = async (time: string, instance?: string): Promise<unknown> =>
    (await box.services()).taskExecutionService.start(ID, DAY, at(DAY, time), instance, false);
  const stop = async (time: string, instance?: string): Promise<unknown> =>
    (await box.services()).taskExecutionService.stop(ID, DAY, at(DAY, time), {}, instance);

  const ACTS = {
    'a running duplicate is stopped': {
      before: async (): Promise<unknown> => start('10:00:00', await makeDuplicate('09:00:00')),
      act: () => stop('10:30:00', duplicate),
    },
    'the task is started': {
      before: () => Promise.resolve(),
      act: () => start('10:30:00'),
    },
    'a duplicate is made and started': {
      before: () => Promise.resolve(),
      act: async () => start('10:30:00', await makeDuplicate('10:29:00')),
    },
  };

  describe.each([
    ['a running duplicate is stopped', 'state', duplicateDone],
    ['a running duplicate is stopped', 'notes', duplicateDone],
    ['a running duplicate is stopped', 'log', stopMissed],
    ['the task is started', 'state', ownRunning],
    ['the task is started', 'notes', ownRunning],
    ['the task is started', 'log', ownRunning],
    ['a duplicate is made and started', 'state', duplicateRunning],
    ['a duplicate is made and started', 'notes', duplicateRunning],
    ['a duplicate is made and started', 'log', duplicateRunning],
  ] as const)('%s right after tco reads the %s', (name, kind, expected) => {
    const { before, act } = ACTS[name];

    it(`tco list shows ${expected.rows.join(' and ')}`, async () => {
      await before();
      const meanwhile = onceRead(kind, act);

      const rows = (await box.list(DAY)).filter(row => row.taskId === ID);

      expect(meanwhile.ran).toBe(true);
      expect(rows.map(row => `${row.instanceId === duplicate ? 'duplicate' : 'own'} ${String(row.state)}`)).toEqual(expected.rows);
    });

    it(expected.again === 'started' ? 'tco start starts it again' : `tco start is refused: it ${expected.again.error} the day`, async () => {
      await before();
      const stopped = duplicate;
      let left: Awaited<ReturnType<ExecutionSandbox['files']>> | undefined;
      onceRead(kind, async () => {
        await act();
        left = await box.files();
      });

      const { exitCode, body } = await box.start(ID, at(DAY, '11:00:00'), undefined, stopped);

      expect(left).toBeDefined();
      if (expected.again === 'started') {
        expect(body).toMatchObject({ success: true, alreadyRunning: false, instanceId: stopped });
      } else {
        const { error, ...refused } = expected.again;
        expect({ exitCode, code: body.code }).toEqual(refused);
        expect(body.error).toContain(error);
        expect(await box.files()).toEqual(left);
      }
    });
  });

  // A stop writes the log before it drops the timer: with the log read first, it could be in neither.
  it.each(['timers', 'log'] as const)('tco move leaves a duplicate on its day that is stopped right after tco reads the %s', async kind => {
    const { before, act } = ACTS['a running duplicate is stopped'];
    await before();
    const meanwhile = onceRead(kind, act);

    expect((await box.move(ID, DAY, '2026-02-27', at(DAY, '11:00:00'))).body).toMatchObject({ success: true });

    expect(meanwhile.ran).toBe(true);
    const duplicatesOn = async (date: string): Promise<unknown[]> =>
      (await box.list(date)).filter(row => row.instanceId === duplicate).map(row => [row.state, row.isDuplicate]);
    expect([await duplicatesOn(DAY), await duplicatesOn('2026-02-27')]).toEqual([[['done', true]], []]);
  });
});
