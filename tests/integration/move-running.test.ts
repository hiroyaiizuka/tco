import { isDeepStrictEqual } from 'node:util';
import { ExecutionSandbox, LOG, at, type CommandRun } from './execution-sandbox';
import { cli } from './externalHarness';
import { after, before as rightBefore, failing } from './pastDayStart';

// LEV-750, LEV-751: when tco move answers with success, the row is where it was asked to be, and no timer is left behind.

const DAY = '2026-02-26';
const NEXT = '2026-02-27';
const LATER = '2026-02-28';
const BEFORE = '2026-02-25';
const ONE_OFF = 'tc-task-daily-001';
const ROUTINE = 'tc-task-routine-001';
const PATHS: Record<string, string> = { [ONE_OFF]: 'TaskChute/Task/daily-task.md', [ROUTINE]: 'TaskChute/Task/routine-task.md' };
const TIMERS = `${LOG}/running-task.json`;
const STATE = `${LOG}/2026-02-state.json`;
const NOW = at(DAY, '12:00:00');
const PAST_MIDNIGHT = at(NEXT, '00:10:00');
const [MORNING, NOON, EVENING] = ['8:00-12:00', '12:00-16:00', '16:00-0:00'];
const baseOf = (taskId: string, day = DAY) => `${PATHS[taskId]}_${day}_base`;

/** What the refusal says to type once the duplicate is stopped: no day of its own, for the task's row may be on another than the duplicate's. */
const COPIES_ALONE = /it again with (\S+) in the place of running and --from <date> \(a day its own row is on the list\), which names the task, not a duplicate\./u;

type Json = Record<string, unknown>;

describe('tco move of a row that is running or done', () => {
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
  const duplicated = async (taskId: string, now = at(DAY, '08:00:00')): Promise<string> => String((await box.duplicate(taskId, now)).body.instanceId);
  async function done(taskId: string, instanceId?: string): Promise<void> {
    await box.start(taskId, at(DAY, '10:00:00'), undefined, instanceId);
    expect((await box.stop(taskId, at(DAY, '10:30:00'), undefined, {}, instanceId)).body.success).toBe(true);
  }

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

  describe('when the timer and the listed row disagree (LEV-767)', () => {
    it.each([
      [ONE_OFF, undefined],
      [ONE_OFF, EVENING],
      [ROUTINE, EVENING],
    ] as const)('the running hint repairs a start cut short for %s, slot %s', async (taskId, slot) => {
      if (taskId === ROUTINE) {
        await box.write(PATHS[taskId], (await box.readText(PATHS[taskId])).replace('isRoutine: true', 'isRoutine: true\nroutine_enabled: false'));
      }
      const own = timer(taskId, baseOf(taskId, NEXT), { date: NEXT, startTime: at(NEXT, '00:05:00').toISOString() });
      await writeTimers(own);
      const error = await refused(() => box.move('running', undefined, NEXT, PAST_MIDNIGHT, slot));
      const selector = /give (\S+) in the place of running/u.exec(error)?.[1] ?? 'running';
      const from = /--from (\d{4}-\d{2}-\d{2})/u.exec(error)?.[1];
      expect(from).toBe(DAY);
      const again = await box.move(selector, from, NEXT, PAST_MIDNIGHT, slot);
      expect(again.body).toEqual({
        success: true, taskId, movedDate: { from: DAY, to: NEXT },
        ...(slot ? { movedSlot: { date: NEXT, slot } } : {}),
      });
      expect(await rows(taskId, DAY)).toEqual([]);
      expect(await rows(taskId, NEXT)).toEqual([`running ${slot ?? MORNING}`]);
      expect(await timers()).toEqual([{ ...own, slotKey: slot ?? MORNING }]);

      expect((await box.move('running', undefined, NEXT, PAST_MIDNIGHT, NOON)).body).toMatchObject({
        success: true, movedDate: { from: NEXT, to: NEXT }, movedSlot: { date: NEXT, slot: NOON },
      });
      expect(await timers()).toEqual([{ ...own, slotKey: NOON }]);
    });

    it.each([true, false])('finds the previous timer at a reused path, other task first: %s', async otherFirst => {
      const other = timer(ONE_OFF, 'another-row', { taskId: 'tc-task-before-000' });
      const own = timer(ONE_OFF, baseOf(ONE_OFF));
      const records = otherFirst ? [other, own] : [own, other];
      await writeTimers(...records);
      const error = await refused(async () => {
        const result = await box.move(ONE_OFF, undefined, undefined, PAST_MIDNIGHT, EVENING);
        expect(await timers()).toEqual(records);
        return result;
      });
      expect(error).toContain(`--from ${DAY}`);
    });

    it('refuses to leave a disabled routine running yesterday', async () => {
      await box.write(PATHS[ROUTINE], (await box.readText(PATHS[ROUTINE])).replace('isRoutine: true', 'isRoutine: true\nroutine_enabled: false'));
      await writeTimers(timer(ROUTINE, baseOf(ROUTINE)));
      expect(await refused(() => box.move(ROUTINE, undefined, LATER, PAST_MIDNIGHT))).toContain(DAY);
    });

    it('points to the previous day of a timer with no taskId', async () => {
      await writeTimers(timer(ONE_OFF, baseOf(ONE_OFF), { taskId: undefined }));
      expect(await refused(() => box.move(ONE_OFF, undefined, undefined, PAST_MIDNIGHT, EVENING))).toContain(`--from ${DAY}`);
    });

    it.each([ONE_OFF, 'tc-task-new'])('refuses a reused path when moving %s', async selector => {
      await writeTimers(timer(ONE_OFF, baseOf(ONE_OFF)));
      const note = await box.readText(PATHS[ONE_OFF]);
      await box.write('TaskChute/Task/renamed.md', note);
      await box.write(PATHS[ONE_OFF], note.replace(ONE_OFF, 'tc-task-new'));
      expect(await rows('tc-task-new')).toEqual([`running ${MORNING}`]);
      expect(await refused(() => box.move(selector, DAY, undefined, NOW, EVENING))).toContain(ONE_OFF);
    });

    it('does not change the timer of a second note with the same taskId', async () => {
      const copy = 'TaskChute/Task/second.md';
      await box.write(copy, await box.readText(PATHS[ONE_OFF]));
      await writeTimers(timer(ONE_OFF, `${copy}_${DAY}_base`, { taskPath: copy }));
      expect(await refused(() => box.move(ONE_OFF, DAY, undefined, NOW, EVENING))).toContain(ONE_OFF);
    });

    it.each(['renamed', 'hidden', 'deleted'])('refuses a timer missing from the destination list (%s) before either write', async reason => {
      const id = baseOf(ONE_OFF, NEXT);
      await writeTimers(timer(ONE_OFF, id, { date: NEXT }));
      if (reason === 'renamed') {
        await box.write('TaskChute/Task/renamed.md', await box.readText(PATHS[ONE_OFF]));
        await box.remove(PATHS[ONE_OFF]);
      } else {
        const state = await box.readJson<{ days: Record<string, Json> }>(STATE);
        const mark = { path: PATHS[ONE_OFF], instanceId: id, taskId: ONE_OFF };
        state.days[NEXT] = reason === 'hidden'
          ? { hiddenRoutines: [{ ...mark, hiddenAt: 1 }] }
          : { deletedInstances: [{ ...mark, deletionType: 'temporary', deletedAt: 1 }] };
        await box.writeJson(STATE, state);
      }
      expect(await rows(ONE_OFF, NEXT)).toEqual([]);
      expect(await refused(() => box.move(ONE_OFF, DAY, NEXT, PAST_MIDNIGHT, EVENING))).toContain(NEXT);
    });

    it('refuses --date today --slot when today is hidden and yesterday is running', async () => {
      await box.move(ROUTINE, NEXT, LATER, PAST_MIDNIGHT);
      await writeTimers(timer(ROUTINE, baseOf(ROUTINE)));
      expect(await refused(() => box.move(ROUTINE, undefined, NEXT, PAST_MIDNIGHT, EVENING))).toContain(DAY);
    });

    it('treats an empty --from as absent when running names yesterday', async () => {
      await writeTimers(timer(ONE_OFF, baseOf(ONE_OFF)));
      expect((await box.move('running', '', undefined, PAST_MIDNIGHT, EVENING)).body).toMatchObject({ movedSlot: { date: DAY } });
      expect(await rows(ONE_OFF)).toEqual([`running ${EVENING}`]);
    });

    it('asks for the source when a one-off is still on another day', async () => {
      expect(await refused(() => box.move(ONE_OFF, undefined, NEXT, PAST_MIDNIGHT))).toContain(`--from ${DAY}`);
    });

    it('asks for the day a one-off was created on when it has no target date', async () => {
      await box.write(PATHS[ONE_OFF], (await box.readText(PATHS[ONE_OFF])).replace(`target_date: "${DAY}"`, `createdMillis: ${NOW.getTime()}`));
      expect(await rows(ONE_OFF, NEXT)).toEqual([]);
      expect(await refused(() => box.move(ONE_OFF, undefined, NEXT, PAST_MIDNIGHT))).toContain(`--from ${DAY}`);
    });
  });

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
        ];
        const running = [
          await refused(() => box.move('running', DAY, NEXT, NOW)),
          await refused(() => box.move('running', undefined, NEXT, NOW)),
        ];

        expect(new Set(errors).size).toBe(1);
        expect(errors[0]).toContain(`Task ${taskId} is running on ${DAY}, and moving it would leave the timer, so tco moved nothing.`);
        // After the stop, `running` finds no timer.
        expect(new Set(running)).toEqual(new Set([errors[0].replace(
          'then move it again.', `then move it again with ${taskId} in the place of running and --from ${DAY}, which names the task, not a duplicate.`)]));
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

  describe('to another time slot (LEV-751)', () => {
    describe.each([
      ['a one-off task tco started', ONE_OFF, `${ONE_OFF}::${DAY}`],
      ['a one-off task Obsidian started', ONE_OFF, baseOf(ONE_OFF)],
      ['a routine', ROUTINE, `${ROUTINE}::${DAY}`],
      ['a timer without an instanceId', ONE_OFF, undefined],
    ])('while it runs: %s', (_name, taskId, instanceId) => {
      const other = { ...timer(ROUTINE, 'other', { date: BEFORE }), unknown: 1 };
      const own = timer(taskId, instanceId, { originalSlotKey: NOON, taskDescription: 'kept' });

      it.each([EVENING, 'none'])('moves the row to %s, and nothing else in the timers\' file changes', async slot => {
        await writeTimers(other, own);

        expect((await box.move(taskId, DAY, undefined, NOW, slot)).body).toEqual({ success: true, taskId, movedSlot: { date: DAY, slot } });

        expect(await rows(taskId)).toEqual([`running ${slot}`]);
        expect(await box.readText(TIMERS)).toBe(JSON.stringify([other, { ...own, slotKey: slot }], null, 2));
      });

      it.each([['stop', 'done'], ['reset', 'idle']] as const)('keeps the row there after a %s', async (verb, state) => {
        await writeTimers(own);
        await box.move(taskId, DAY, undefined, NOW, EVENING);

        await (verb === 'stop' ? box.stop(taskId, NOW, DAY, {}, instanceId) : box.reset(taskId, NOW, { date: DAY }));

        expect(await rows(taskId)).toEqual([`${state} ${EVENING}`]);
        expect((await box.log(DAY, NOW)).body.executions).toMatchObject(verb === 'stop' ? [{ slotKey: EVENING, startTime: '09:00:00', durationSec: 10800 }] : []);
      });
    });

    it('refuses a done row, which keeps the slot it ran in, with nothing written', async () => {
      await done(ONE_OFF);

      const errors = [
        await refused(() => box.move(ONE_OFF, DAY, undefined, NOW, EVENING)),
        await refused(() => cli(box, 'move', ONE_OFF, '--from', DAY, '--slot', EVENING, '--dry-run')),
        // The slot is of the day moved to: refused there, the days are not written either.
        await refused(() => box.move(ONE_OFF, NEXT, DAY, NOW, EVENING)),
      ];

      expect(new Set(errors).size).toBe(1);
      expect(errors[0]).toContain(`Task ${ONE_OFF} is done on ${DAY}`);
      expect((await box.move(ONE_OFF, DAY, NEXT, NOW, EVENING)).body.success).toBe(true);
      expect([await rows(ONE_OFF), await rows(ONE_OFF, NEXT)]).toEqual([[expect.stringMatching('^done ')], [`idle ${EVENING}`]]);
    });

    it('refuses a done row beside a duplicate to do, which the taskId does not name', async () => {
      await done(ONE_OFF);
      await duplicated(ONE_OFF);

      await refused(() => box.move(ONE_OFF, DAY, undefined, NOW, EVENING));
    });

    it.each(['running', 'done'])('moves the row to do beside a %s duplicate, which stays', async state => {
      const copy = await duplicated(ONE_OFF);
      if (state === 'done') await done(ONE_OFF, copy);
      else await writeTimers(timer(ONE_OFF, copy));
      const left = (await rows(ONE_OFF)).filter(row => row.endsWith(' copy'));
      const before = await timers();

      expect((await box.move(ONE_OFF, DAY, undefined, NOW, EVENING)).body.success).toBe(true);

      expect((await rows(ONE_OFF)).sort()).toEqual([...left, `idle ${EVENING}`].sort());
      expect(await timers()).toEqual(before);
    });

    it('moves the row running since the day before on that day; a taskId without --from is sent there', async () => {
      await writeTimers(timer(ONE_OFF, baseOf(ONE_OFF)));

      const error = await refused(() => box.move(ONE_OFF, undefined, undefined, PAST_MIDNIGHT, EVENING));

      expect(error).toContain(`--from ${DAY}`);
      expect((await box.move('running', undefined, undefined, PAST_MIDNIGHT, EVENING)).body).toMatchObject({ movedSlot: { date: DAY, slot: EVENING } });
      expect(await rows(ONE_OFF)).toEqual([`running ${EVENING}`]);
      expect((await box.move(ONE_OFF, DAY, undefined, PAST_MIDNIGHT, 'none')).body.success).toBe(true);
      expect(await rows(ONE_OFF)).toEqual(['running none']);
    });

    it.each([
      ['timers are cut short', TIMERS, '[{"date":'],
      ['timers\' file is empty', TIMERS, ''],
      ['log is cut short', `${LOG}/2026-02-tasks.json`, '{"taskExecutions":'],
    ])('writes nothing while the %s', async (_name, path, content) => {
      await box.write(path, content);
      const before = await box.files();

      expect(await box.move(ONE_OFF, DAY, undefined, NOW, EVENING)).toMatchObject({ exitCode: 1, body: { success: false, code: 'io_error' } });

      expect(await box.files()).toEqual(before);
    });

    // The first two reads are the list's and the write's own.
    it.each([1, 2])('keeps a timer another writer starts after read %i of the timers', async nth => {
      const [own, started] = [timer(ONE_OFF, baseOf(ONE_OFF)), timer(ROUTINE, baseOf(ROUTINE))];
      await writeTimers(own);
      const writer = after('readFile', TIMERS, () => writeTimers(own, started), nth);

      expect((await box.move(ONE_OFF, DAY, undefined, NOW, EVENING)).body.success).toBe(true);

      expect(writer.ran).toBe(true);
      expect(await timers()).toEqual([{ ...own, slotKey: EVENING }, started]);
    });

    it.each([1, 2])('writes nothing when the timer is stopped after read %i of the timers', async nth => {
      await writeTimers(timer(ONE_OFF, baseOf(ONE_OFF)));
      const state = await box.readText(STATE);
      const writer = after('readFile', TIMERS, () => writeTimers(), nth);

      expect(await box.move(ONE_OFF, DAY, undefined, NOW, EVENING)).toMatchObject({ exitCode: 1, body: { success: false, code: 'conflict' } });

      expect(writer.ran).toBe(true);
      expect([await timers(), await box.readText(STATE)]).toEqual([[], state]);
    });

    describe('names another day only for a timer of the task\'s own there', () => {
      const none = (from: string | undefined, now = NOW, selector = ONE_OFF) => box.move(selector, from, undefined, now, 'none');

      it('says nothing of a duplicate that stayed when the task was moved', async () => {
        const copy = await duplicated(ONE_OFF);
        await writeTimers(timer(ONE_OFF, copy));
        await box.move(ONE_OFF, DAY, NEXT, NOW);

        expect((await none(DAY)).body).toMatchObject({ success: true, movedSlot: { date: DAY } });
        expect((await none(undefined, at(LATER, '10:00:00'))).body).toMatchObject({ success: true, movedSlot: { date: LATER } });
        expect(await timers()).toEqual([timer(ONE_OFF, copy)]);
      });

      it.each([ROUTINE, 'running'])('says nothing of the day it looked at, whose row is hidden: %s', async selector => {
        await writeTimers(timer(ROUTINE, baseOf(ROUTINE)));
        const state = await box.readJson<{ days: Record<string, Json> }>(STATE);
        state.days[DAY].hiddenRoutines = [{ path: PATHS[ROUTINE], instanceId: null, hiddenAt: NOW.getTime() }];
        await box.writeJson(STATE, state);
        expect(await rows(ROUTINE)).toEqual([]);

        expect((await none(selector === 'running' ? undefined : DAY, NOW, selector)).body).toMatchObject({ success: true, movedSlot: { date: DAY } });
        expect(await timers()).toEqual([timer(ROUTINE, baseOf(ROUTINE), { slotKey: 'none' })]);
      });

      it('says nothing of the day it looked at, for a renamed note whose start was cut short', async () => {
        await writeTimers(timer(ONE_OFF, `${ONE_OFF}::${NEXT}`, { date: NEXT }));
        await box.write('TaskChute/Task/renamed.md', await box.readText(PATHS[ONE_OFF]));
        await box.remove(PATHS[ONE_OFF]);

        expect((await none(NEXT, PAST_MIDNIGHT)).body).toMatchObject({ success: true, movedSlot: { date: NEXT } });
        expect(await timers()).toEqual([timer(ONE_OFF, `${ONE_OFF}::${NEXT}`, { date: NEXT, slotKey: 'none' })]);
      });

      it('says nothing of a timer at its place that names another taskId', async () => {
        const other = timer(ONE_OFF, 'another-row', { taskId: 'tc-task-before-000' });
        await writeTimers(other);

        expect((await none(NEXT)).body).toMatchObject({ success: true, movedSlot: { date: NEXT } });
        expect(await timers()).toEqual([other]);
      });

      it('finds no task when the note is gone and its timer is left', async () => {
        await writeTimers(timer(ONE_OFF, baseOf(ONE_OFF)));
        await box.remove(PATHS[ONE_OFF]);
        const before = await box.files();

        for (const run of [await none(DAY), await none(undefined, PAST_MIDNIGHT), await box.move(ONE_OFF, DAY, NEXT, NOW, 'none')]) {
          expect(run).toMatchObject({ exitCode: 1, body: { success: false, code: 'not_found', error: `Task not found: ${ONE_OFF}` } });
        }
        expect(await box.files()).toEqual(before);
      });
    });

    describe.each([
      ['a routine', ROUTINE],
      ['a one-off task', ONE_OFF],
    ])('running, of %s whose duplicate runs since the day before', (_name, taskId) => {
      const own = timer(taskId, `${taskId}::${NEXT}`, { date: NEXT });
      const slotOf = async (now: Date) => (await box.move('running', undefined, undefined, now, EVENING)).body;

      it.each(['the duplicate', 'the task'])('moves the task\'s own running row of today, with %s first in the file', async first => {
        const copy = await duplicated(taskId);
        if (taskId === ONE_OFF) await box.write(PATHS[ONE_OFF], (await box.readText(PATHS[ONE_OFF])).replace(DAY, NEXT));
        const both = first === 'the task' ? [own, timer(taskId, copy)] : [timer(taskId, copy), own];
        await writeTimers(...both);

        expect(await slotOf(PAST_MIDNIGHT)).toMatchObject({ success: true, movedSlot: { date: NEXT, slot: EVENING } });

        expect(await rows(taskId, NEXT)).toEqual([`running ${EVENING}`]);
        expect(await timers()).toEqual(both.map(entry => (entry === own ? { ...own, slotKey: EVENING } : entry)));
      });

      it.each([
        ['--slot', undefined, undefined, EVENING],
        ['--date', undefined, LATER, undefined],
        ['--date --slot', undefined, LATER, EVENING],
        ['--from --slot', DAY, undefined, EVENING],
        ['--from --date', DAY, LATER, undefined],
        ['--from --date --slot', DAY, LATER, EVENING],
        ['--from --date, the day it is on', DAY, DAY, undefined],
      ])('is refused with nothing written while duplicates alone run, and moves the task as the error says: %s (LEV-708)', async (_options, from, to, slot) => {
        const copies = [await duplicated(taskId), await duplicated(taskId)];
        for (const ids of [copies, [...copies].reverse()]) {
          await writeTimers(...ids.map(id => timer(taskId, id)));
          await refused(() => box.move('running', from, to, PAST_MIDNIGHT, slot));
        }

        let error = '';
        while ((await timers()).length > 0) {
          error = await refused(() => box.move('running', from, to, PAST_MIDNIGHT, slot));
          expect(error).toContain(`Task ${taskId} is running on ${DAY}`);
          await follow(error, 'stop', PAST_MIDNIGHT);
        }
        const [, again] = COPIES_ALONE.exec(error) ?? [];
        expect((await box.move(again, DAY, to, PAST_MIDNIGHT, slot)).body).toMatchObject({ success: true, taskId });
        expect((await rows(taskId, to ?? DAY)).filter(row => !row.endsWith(' copy'))).toEqual([expect.stringMatching(slot ? `^idle ${slot}$` : '^idle ')]);
        expect((await rows(taskId)).filter(row => row.endsWith(' copy'))).toHaveLength(2);
      });

      it.each([['--date', LATER, undefined], ['--slot', undefined, EVENING], ['--date --slot', LATER, EVENING]])('names no day while duplicates alone run, for the task\'s own row may be on another: %s (LEV-708)', async (_options, to, slot) => {
        const copy = await duplicated(taskId);
        if (taskId === ONE_OFF) await box.write(PATHS[ONE_OFF], (await box.readText(PATHS[ONE_OFF])).replace(DAY, NEXT));
        await writeTimers(timer(taskId, copy));

        const error = await refused(() => box.move('running', undefined, to, PAST_MIDNIGHT, slot));

        await follow(error, 'stop', PAST_MIDNIGHT);
        const [, again] = COPIES_ALONE.exec(error) ?? [];
        expect((await box.move(again, NEXT, to, PAST_MIDNIGHT, slot)).body).toMatchObject({ success: true, taskId });
        expect((await rows(taskId, to ?? NEXT)).filter(row => !row.endsWith(' copy'))).toEqual([expect.stringMatching(slot ? `^idle ${slot}$` : '^idle ')]);
      });

      it('is refused under --dry-run too, and beside the task\'s own timer of a day --from leaves out (LEV-708)', async () => {
        const copy = timer(taskId, await duplicated(taskId));
        await writeTimers(copy);
        await refused(() => cli(box, 'move', 'running', '--from', DAY, '--slot', EVENING, '--dry-run'));
        await writeTimers(copy, own);

        await refused(() => box.move('running', DAY, undefined, PAST_MIDNIGHT, EVENING));
      });

      it('says that the task\'s own row is done before it asks to stop the duplicate (LEV-708)', async () => {
        const copy = await duplicated(taskId);
        await done(taskId);
        await writeTimers(timer(taskId, copy));

        expect(await refused(() => box.move('running', DAY, undefined, NOW, EVENING))).toContain(`Task ${taskId} is done on ${DAY}`);
      });
    });

    describe.each([['a routine', ROUTINE], ['a one-off task', ONE_OFF]])('running --date, to the day of the timer, of %s (LEV-708)', (_name, taskId) => {
      const idle = async (day: string) => (await rows(taskId, day)).filter(row => row.startsWith('idle ') && !row.endsWith(' copy'));
      const REFUSED = `running names a timer of ${DAY}, whose row is on that day already, so tco moved nothing. ` +
        `Only if "tco list ${NEXT}" has a row of ${taskId} that is not a duplicate, move that one: give ${taskId} in the place of running and --from ${NEXT}.`;

      it.each([
        ['its own timer', undefined, [] as string[]],
        ['its own timer, with --slot', EVENING, []],
        ['its duplicate\'s too', undefined, [DAY]],
        ['and its duplicate\'s of today', undefined, [NEXT]],
        ['and its duplicate\'s of today, with --slot', EVENING, [NEXT]],
        ['and its duplicates\' of both days', undefined, [DAY, NEXT]],
      ])('is refused with nothing written, and moves the row of today as the error says: %s', async (_timers, slot, days) => {
        const own = timer(taskId, baseOf(taskId));
        const copies: Json[] = [];
        for (const date of [DAY, NEXT]) {
          if (taskId === ONE_OFF) await box.write(PATHS[ONE_OFF], (await box.readText(PATHS[ONE_OFF])).replace(DAY, date));
          if (days.includes(date)) copies.push(timer(taskId, await duplicated(taskId, at(date, '00:05:00')), { date }));
        }
        expect(copies.map(copy => copy.instanceId)).not.toContain('undefined');
        const errors = new Set<string>();
        for (const both of [[own, ...copies], [...copies, own]]) {
          await writeTimers(...both);
          errors.add(await refused(() => box.move('running', undefined, DAY, PAST_MIDNIGHT, slot)));
        }

        const [error] = errors;
        expect(errors.size).toBe(1);
        expect(error).toBe(REFUSED);
        const [, again, from] = /give (\S+) in the place of running and --from (\S+)\.$/u.exec(error) ?? [];
        expect([again, from]).toEqual([taskId, NEXT]);
        expect(await idle(NEXT)).toHaveLength(1);
        expect((await box.move(again, from, DAY, PAST_MIDNIGHT, slot)).body).toMatchObject({ success: true, taskId });
        expect(await idle(NEXT)).toEqual([]);
      });

      it.each([
        ['its own timer', undefined, false],
        ['its own timer, with --slot', EVENING, false],
        ['its duplicate\'s alone', undefined, true],
      ])('says on what condition the row of today moves, when the list of today has none: %s', async (_timers, slot, copyAlone) => {
        const instanceId = copyAlone ? await duplicated(taskId) : baseOf(taskId);
        if (taskId === ROUTINE) expect((await box.move(taskId, NEXT, LATER, PAST_MIDNIGHT)).body.success).toBe(true);
        await writeTimers(timer(taskId, instanceId));
        expect(await rows(taskId, NEXT)).toEqual([]);

        expect(await refused(() => box.move('running', undefined, DAY, PAST_MIDNIGHT, slot))).toBe(REFUSED);
      });

      it.each([
        ['alone', undefined, false],
        ['beside its duplicate\'s of the day before', undefined, true],
        ['beside its duplicate\'s of the day before, with --slot', EVENING, true],
      ])('names the reset when its own timer is of today, and moves the row after it: %s', async (_timers, slot, beside) => {
        const own = timer(taskId, baseOf(taskId, NEXT), { date: NEXT, startTime: at(NEXT, '00:05:00').toISOString() });
        const copies = beside ? [timer(taskId, await duplicated(taskId))] : [];
        if (taskId === ONE_OFF) await box.write(PATHS[ONE_OFF], (await box.readText(PATHS[ONE_OFF])).replace(DAY, NEXT));
        const errors = new Set<string>();
        for (const both of [[own, ...copies], [...copies, own]]) {
          await writeTimers(...both);
          errors.add(await refused(() => box.move('running', undefined, DAY, PAST_MIDNIGHT, slot)));
        }

        const [error] = errors;
        expect(errors.size).toBe(1);
        await follow(error, 'reset', PAST_MIDNIGHT);
        const [, again, from] = /it again with (\S+) in the place of running and --from (\S+), which names the task/u.exec(error) ?? [];
        expect([again, from]).toEqual([taskId, NEXT]);
        expect((await box.move(again, from, DAY, PAST_MIDNIGHT, slot)).body).toMatchObject({ success: true, taskId });
        expect(await idle(NEXT)).toEqual([]);
        expect(await timers()).toEqual(copies);
      });
    });

    // A timer left running yesterday, and the one of today.
    it.each([[DAY, NEXT], [NEXT, DAY]])('running moves the row tco show running gives, with the timers of %s and %s', async (...days) => {
      const both = days.map(date => timer(ROUTINE, baseOf(ROUTINE, date), { date }));
      await writeTimers(...both);
      expect((await box.show('running', PAST_MIDNIGHT)).body.date).toBe(NEXT);

      expect((await box.move('running', undefined, undefined, PAST_MIDNIGHT, EVENING)).body).toMatchObject({ success: true, movedSlot: { date: NEXT, slot: EVENING } });

      expect([await rows(ROUTINE), await rows(ROUTINE, NEXT)]).toEqual([[`running ${MORNING}`], [`running ${EVENING}`]]);
    });

    it('running moves the task\'s own row of the day before, though its duplicate runs today', async () => {
      const copy = await duplicated(ROUTINE);
      const own = timer(ROUTINE, baseOf(ROUTINE, BEFORE), { date: BEFORE });
      await writeTimers(timer(ROUTINE, copy), own);

      expect((await box.move('running', undefined, undefined, NOW, EVENING)).body).toMatchObject({ success: true, movedSlot: { date: BEFORE } });

      expect(await timers()).toEqual([timer(ROUTINE, copy), { ...own, slotKey: EVENING }]);
    });

    it('takes an empty --date for none, as with an unset variable', async () => {
      await writeTimers(timer(ONE_OFF, baseOf(ONE_OFF)));

      expect((await box.move(ONE_OFF, DAY, '', PAST_MIDNIGHT, EVENING)).body).toEqual({ success: true, taskId: ONE_OFF, movedSlot: { date: DAY, slot: EVENING } });

      expect(await rows(ONE_OFF)).toEqual([`running ${EVENING}`]);
    });

    describe('with --date, to the day of the timer', () => {
      const own = timer(ONE_OFF, `${ONE_OFF}::${NEXT}`, { date: NEXT });
      const move = () => box.move(ONE_OFF, DAY, NEXT, PAST_MIDNIGHT, 'none');
      const left = async () => [await box.readText(PATHS[ONE_OFF]), (await box.readJson<{ days: Json }>(STATE)).days[DAY], await timers()];

      it('moves both', async () => {
        await writeTimers(own);

        expect((await move()).body).toMatchObject({ success: true, movedDate: { to: NEXT }, movedSlot: { date: NEXT, slot: 'none' } });

        expect([await rows(ONE_OFF), await rows(ONE_OFF, NEXT), await timers()]).toEqual([[], ['running none'], [{ ...own, slotKey: 'none' }]]);
      });

      it('moves the row of that very day to the slot, when the day is the one it is on', async () => {
        await writeTimers(own);
        await box.write(PATHS[ONE_OFF], (await box.readText(PATHS[ONE_OFF])).replace(DAY, NEXT));

        expect((await box.move(ONE_OFF, NEXT, NEXT, PAST_MIDNIGHT, EVENING)).body).toMatchObject({ success: true, movedSlot: { date: NEXT, slot: EVENING } });

        expect([await rows(ONE_OFF, NEXT), await timers()]).toEqual([[`running ${EVENING}`], [{ ...own, slotKey: EVENING }]]);
      });

      // The list's read, the refusal's and the write's own.
      it.each([1, 2, 3])('moves neither when the timer is stopped after read %i of the timers', async nth => {
        await writeTimers(own);
        const [note, state] = await left();
        const writer = after('readFile', TIMERS, () => writeTimers(), nth);

        expect(await move()).toMatchObject({ exitCode: 1, body: { success: false, code: 'conflict' } });

        expect(writer.ran).toBe(true);
        expect(await left()).toEqual([note, state, []]);
      });

      it.each([
        ['the timers', TIMERS, 1],
        ['the note', PATHS[ONE_OFF], 1],
        ['the state of the days', STATE, 1],
      ])('moves neither when %s cannot be written', async (_name, path, nth) => {
        await writeTimers(own);
        const before = await left();
        const writer = failing('rename', path, nth);

        expect(await move()).toMatchObject({ exitCode: 1, body: { success: false } });

        expect(writer.ran).toBe(true);
        expect(await left()).toEqual(before);
      });

      describe('when the note cannot be written', () => {
        const begun = (...left: string[]) => `ENOSPC: no space left (tco had begun the move, and part of it may still be there: ${left.join('; ')})`;
        const daysLeft = `tco could not put the state of ${DAY} and ${NEXT} back. EIO: i/o error, rename`;
        const slotLeft = (why: string) => `tco could not put the time slot of the timer back. ${why}`;
        const none = { ...own, slotKey: 'none' };
        const evening = { ...own, slotKey: EVENING };
        const changed = slotLeft(`${TIMERS} changed while tco was moving a timer to another time slot, so tco left the timer as it is. Look at "tco today", then move it again.`);

        it.each<[string, () => unknown, string, boolean, Json[]]>([
          ['puts back both', () => undefined, 'ENOSPC: no space left', true, [own]],
          ['puts back the slot when it cannot put back the days, and names them', () => failing('rename', STATE), begun(daysLeft), false, [own]],
          ['puts back the days when it cannot put back the slot, and names it', () => failing('rename', TIMERS), begun(slotLeft('EIO: i/o error, rename')), true, [none]],
          ['names both when it can put back neither', () => [failing('rename', STATE), failing('rename', TIMERS)], begun(daysLeft, slotLeft('EIO: i/o error, rename')), false, [none]],
          ['leaves a timer stopped meanwhile stopped, and says so', () => writeTimers(), begun(changed), true, []],
          ['leaves a timer put in another slot meanwhile there, and says so', () => writeTimers(evening), begun(changed), true, [evening]],
        ])('%s', async (_name, meanwhile, error, isDayBack, timersLeft) => {
          await writeTimers(own);
          const state = await box.readJson<{ days: Record<string, Json> }>(STATE);
          state.days[DAY].slotOverrides = { [ONE_OFF]: NOON };
          await box.writeJson(STATE, state);
          const [note, day] = await left();
          const writer = rightBefore('rename', PATHS[ONE_OFF], async () => {
            await meanwhile();
            throw Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' });
          });

          expect(await move()).toEqual({ exitCode: 1, body: { success: false, code: 'io_error', error } });

          expect(writer.ran).toBe(true);
          const [noteLeft, dayLeft, timersNow] = await left();
          expect([noteLeft, isDeepStrictEqual(dayLeft, day), timersNow]).toEqual([note, isDayBack, timersLeft]);
        });

        it('keeps the reason of a note that changed, and what is left, in one answer', async () => {
          await writeTimers(own);
          after('writeFile', PATHS[ONE_OFF], async () => {
            await box.write(PATHS[ONE_OFF], 'the text of another writer');
            await writeTimers();
          });

          const { body } = await move();

          expect(body).toMatchObject({ success: false, code: 'conflict', reason: 'note_changed' });
          expect(body.error).toMatch(/part of it may still be there: tco could not put the time slot of the timer back\. /u);
          expect(await box.readText(PATHS[ONE_OFF])).toBe('the text of another writer');
          expect(await timers()).toEqual([]);
        });
      });

      it('is done by the same command again when only its last write, of the day, fails', async () => {
        await writeTimers(own);
        const writer = after('rename', PATHS[ONE_OFF], () => failing('rename', STATE, 1));

        expect(await move()).toMatchObject({ exitCode: 1, body: { success: false, code: 'io_error' } });
        expect(writer.ran).toBe(true);
        expect([await rows(ONE_OFF, NEXT), await timers()]).toEqual([['running none'], [{ ...own, slotKey: 'none' }]]);

        expect((await move()).body).toMatchObject({ success: true, movedSlot: { date: NEXT, slot: 'none' } });
        expect(await rows(ONE_OFF, NEXT)).toEqual(['running none']);
      });

      it('moves neither when another timer of the task\'s own refuses it', async () => {
        await writeTimers(own, timer(ONE_OFF, baseOf(ONE_OFF)));

        await refused(move);
      });

      it('moves neither while the state of the days cannot be read', async () => {
        await writeTimers(own);
        await box.write(STATE, '{"days":');
        const before = await box.files();

        expect(await move()).toMatchObject({ exitCode: 1, body: { success: false, code: 'io_error' } });

        expect(await box.files()).toEqual(before);
      });
    });
  });
});
