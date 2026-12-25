import { ExecutionSandbox, LOG, at, type CommandRun } from './execution-sandbox';
import { cli } from './externalHarness';

// LEV-750: when tco move answers with success, the row is where it was asked to be, and no timer is left behind.

const DAY = '2026-02-26';
const NEXT = '2026-02-27';
const BEFORE = '2026-02-25';
const ONE_OFF = 'tc-task-daily-001';
const ROUTINE = 'tc-task-routine-001';
const PATHS: Record<string, string> = { [ONE_OFF]: 'TaskChute/Task/daily-task.md', [ROUTINE]: 'TaskChute/Task/routine-task.md' };
const TIMERS = `${LOG}/running-task.json`;
const NOW = at(DAY, '12:00:00');
const PAST_MIDNIGHT = at(NEXT, '00:10:00');
const [MORNING, EVENING] = ['8:00-12:00', '16:00-0:00'];
const baseOf = (taskId: string, day = DAY) => `${PATHS[taskId]}_${day}_base`;

type Json = Record<string, unknown>;

describe('tco move of a row that is running', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

  const timer = (taskId: string, instanceId?: string, over: Json = {}): Json => ({
    date: DAY, taskTitle: 'timer', taskPath: PATHS[taskId], startTime: at(DAY, '09:00:00').toISOString(),
    slotKey: MORNING, instanceId, isRoutine: taskId === ROUTINE, taskId, ...over,
  });
  const writeTimers = (...timers: Json[]) => box.writeJson(TIMERS, timers);
  const timers = () => box.readJson<Json[]>(TIMERS);
  const rows = async (taskId: string, day = DAY): Promise<string[]> => (await box.list(day))
    .filter(row => row.taskId === taskId).map(row => `${row.state as string} ${row.slotKey as string}${row.isDuplicate ? ' copy' : ''}`);
  const duplicated = async (taskId: string): Promise<string> => String((await box.duplicate(taskId, at(DAY, '08:00:00'))).body.instanceId);

  /** `run` is a conflict that touches no file under the vault or HOME; its error. */
  async function refused(run: () => Promise<CommandRun>): Promise<string> {
    const before = await box.files();
    const { exitCode, body } = await run();
    expect({ exitCode, ...body }).toMatchObject({ exitCode: 1, success: false, code: 'conflict' });
    expect(await box.files()).toEqual(before);
    return body.error as string;
  }

  /** Types the `verb` command the error gives, with the instanceId it names. */
  async function follow(error: string, verb: 'stop' | 'reset', now = NOW): Promise<void> {
    const [, taskId, date, named] = new RegExp(`"tco ${verb} (\\S+) --date (\\S+?)( --instance <instanceId>)?"`, 'u').exec(error) ?? [];
    const instance = named && /instanceId: (.+)$/u.exec(error)?.[1];
    const run = verb === 'stop' ? box.stop(taskId, now, date, {}, instance) : box.reset(taskId, now, { date, instance });
    expect((await run).body.success).toBe(true);
  }

  describe('to another day (LEV-750)', () => {
    describe.each([
      ['a one-off task tco started', ONE_OFF, `${ONE_OFF}::${DAY}`],
      ['a one-off task Obsidian started', ONE_OFF, baseOf(ONE_OFF)],
      ['a routine tco started', ROUTINE, `${ROUTINE}::${DAY}`],
      ['a routine Obsidian started', ROUTINE, baseOf(ROUTINE)],
    ])('%s', (_name, taskId, instanceId) => {
      it.each([
        ['stop', NEXT, undefined], ['stop', BEFORE, undefined], ['stop', NEXT, EVENING],
        ['reset', NEXT, undefined], ['reset', BEFORE, undefined], ['reset', NEXT, EVENING],
      ] as const)('is refused with nothing written, and moves after the %s it names: to %s, slot %s', async (verb, to, slot) => {
        await writeTimers(timer(taskId, instanceId));
        const move = () => box.move(taskId, DAY, to, NOW, slot);

        await follow(await refused(move), verb);

        expect((await move()).body).toMatchObject({ success: true, movedDate: { from: DAY, to } });
        expect(await timers()).toEqual([]);
        expect(await rows(taskId, to)).toEqual([expect.stringMatching(slot ? `^idle ${slot}$` : '^idle ')]);
        expect((await rows(taskId)).filter(row => !row.startsWith('done'))).toEqual([]);
      });

      it('is refused the same under --dry-run, by its title and as running', async () => {
        await writeTimers(timer(taskId, instanceId));
        const title = String((await box.list(DAY)).find(row => row.taskId === taskId)?.title);

        const errors = [
          await refused(() => cli(box, 'move', taskId, '--from', DAY, '--date', NEXT)),
          await refused(() => cli(box, 'move', taskId, '--from', DAY, '--date', NEXT, '--slot', EVENING, '--dry-run')),
          await refused(() => box.move(`title:${title}`, DAY, NEXT, NOW)),
          await refused(() => box.move('running', DAY, NEXT, NOW)),
          await refused(() => box.move('running', undefined, NEXT, NOW)),
        ];

        expect(new Set(errors).size).toBe(1);
        expect(errors[0]).toContain(`Task ${taskId} is running on ${DAY}, and moving it would leave the timer, so tco moved nothing.`);
      });
    });

    it.each([['a one-off task', ONE_OFF], ['a routine', ROUTINE]])('refuses %s whose note was renamed while it ran', async (_name, taskId) => {
      await writeTimers(timer(taskId, baseOf(taskId)));
      await box.write('TaskChute/Task/renamed.md', await box.readText(PATHS[taskId]));
      await box.remove(PATHS[taskId]);

      await follow(await refused(() => box.move(taskId, DAY, NEXT, NOW)), 'stop');

      expect((await box.move(taskId, DAY, NEXT, NOW)).body.success).toBe(true);
      expect(await rows(taskId, NEXT)).toEqual([expect.stringMatching('^idle ')]);
    });

    it('refuses an AI task whose timer runs', async () => {
      const { taskId, filePath } = (await cli(box, 'add', 'まとめ', '--ai', '--prompt', '要約して', '--date', DAY)).body as Record<string, string>;
      await writeTimers(timer(taskId, `${taskId}::${DAY}`, { taskPath: filePath }));

      await follow(await refused(() => box.move(taskId, DAY, NEXT, NOW)), 'reset');

      expect((await box.move(taskId, DAY, NEXT, NOW)).body.success).toBe(true);
    });

    it.each(['stop', 'reset'] as const)('goes by the task\'s own timer, not its duplicate\'s, which the %s leaves running', async verb => {
      const copy = await duplicated(ONE_OFF);
      await writeTimers(timer(ONE_OFF, copy), timer(ONE_OFF, baseOf(ONE_OFF)));

      await follow(await refused(() => box.move(ONE_OFF, DAY, NEXT, NOW)), verb);

      expect((await box.move(ONE_OFF, DAY, NEXT, NOW)).body.success).toBe(true);
      expect((await timers()).map(left => left.instanceId)).toEqual([copy]);
      expect((await rows(ONE_OFF)).filter(row => row.startsWith('running'))).toEqual([`running ${MORNING} copy`]);
    });

    it('moves a task to the day its timer is on: so a start from a past day that was cut short is put right', async () => {
      await writeTimers(timer(ONE_OFF, `${ONE_OFF}::${NEXT}`, { date: NEXT }));

      expect((await box.move(ONE_OFF, DAY, NEXT, PAST_MIDNIGHT)).body.success).toBe(true);

      expect([await rows(ONE_OFF), await rows(ONE_OFF, NEXT)]).toEqual([[], [`running ${MORNING}`]]);
      expect((await box.move(ONE_OFF, NEXT, NEXT, PAST_MIDNIGHT)).body.success).toBe(true);
    });

    describe('past midnight', () => {
      const TO = '2026-02-28';

      it.each([
        ['running', ONE_OFF],
        ['running', ROUTINE],
        // A one-off task has one row, which moves from the day it is on, whatever --from is.
        [ONE_OFF, ONE_OFF],
      ])('refuses %s, timed since the day before (%s), with that day', async (selector, taskId) => {
        await writeTimers(timer(taskId, baseOf(taskId)));

        const error = await refused(() => box.move(selector, undefined, TO, PAST_MIDNIGHT));

        expect(error).toContain(`"tco stop ${taskId} --date ${DAY} --instance <instanceId>"`);
        await follow(error, 'stop', PAST_MIDNIGHT);
        expect((await box.move(taskId, undefined, TO, PAST_MIDNIGHT)).body.success).toBe(true);
      });

      it('moves the row a routine has today, and leaves the timer of the day before on its own row', async () => {
        await writeTimers(timer(ROUTINE, baseOf(ROUTINE)));

        expect((await box.move(ROUTINE, undefined, TO, PAST_MIDNIGHT)).body.success).toBe(true);

        expect([await rows(ROUTINE), await rows(ROUTINE, NEXT)]).toEqual([[`running ${MORNING}`], []]);
      });
    });

    it.each([['cut short', '[{"date":'], ['empty', '']])('writes nothing while the timers\' file is %s', async (_name, content) => {
      await box.write(TIMERS, content);
      const before = await box.files();

      expect(await box.move(ONE_OFF, DAY, NEXT, NOW)).toMatchObject({ exitCode: 1, body: { success: false, code: 'io_error' } });

      expect(await box.files()).toEqual(before);
    });
  });
});
