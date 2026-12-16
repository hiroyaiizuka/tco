import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { ExecutionSandbox, LOG, at, type CommandRun } from './execution-sandbox';
import { cli } from './externalHarness';
import { after, failing, fileAt, withLine } from './pastDayStart';

const DAY = '2026-02-26';
const NEXT = '2026-02-27';
const STATE = `${LOG}/2026-02-state.json`;
const NOTE = 'TaskChute/Task/下書き.md';
const ID = 'tc-task-changed-001';
const CHANGED = `${NOTE} was changed, moved or removed while tco was updating it, so tco did not write it. ` +
  'Look at the note as it is now before you run the command again.';

/** What e2e/note-changed.test.ts cannot reach: steps that fail, and what a command judges by. */
describe('a task note another writer changes between tco\'s own steps (LEV-535)', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

  const textOf = (path = NOTE): string => readFileSync(box.path(path), 'utf-8');
  const edit = (change: (text: string) => string): void => writeFileSync(box.path(NOTE), change(textOf()), 'utf-8');
  const note = (...frontmatter: string[]): Promise<void> =>
    box.write(NOTE, ['---', `taskId: ${ID}`, 'tags: [task]', ...frontmatter, '---', '', 'body', ''].join('\n'));

  describe('ai schedule', () => {
    const schedule = (): Promise<CommandRun> => box.aiSchedule(ID, at(DAY, '09:00:00'), '10:15');
    const LINK = 'obsidian_sync: { enabled: true, taskTitle: 朝会, matchType: exact }';

    beforeEach(() => note(`target_date: '${DAY}'`, 'ai_task: true'));

    it.each([
      ['linked to a human task', (text: string) => withLine(text, LINK), { code: 'conflict', error: expect.stringContaining('is linked to a human task') }],
      ['made a human task', (text: string) => text.replace('ai_task: true\n', ''), { code: 'ai_task', error: '下書き is not an AI task.' }],
      ['given to another task', (text: string) => text.replace(ID, 'tc-task-other'), { code: 'conflict', reason: 'note_changed', error: CHANGED }],
    ])('refuses a note %s after the day was loaded', async (_what, change, refusal) => {
      const expected = change(textOf());
      after('readFile', NOTE, () => edit(change));

      expect(await schedule()).toEqual({ exitCode: 1, body: { success: false, ...refusal } });
      expect(textOf()).toBe(expected);
    });

    it('does not bring back a note removed after the day was loaded', async () => {
      after('readFile', NOTE, () => unlinkSync(box.path(NOTE)));

      expect(await schedule()).toEqual({ exitCode: 1, body: { success: false, code: 'conflict', reason: 'note_changed', error: CHANGED } });
      expect(box.exists(NOTE)).toBe(false);
    });
  });

  describe('move', () => {
    const move = (): Promise<CommandRun> => cli(box, 'move', ID, '--from', DAY, '--date', NEXT);
    type Month = { days: Record<string, { hiddenRoutines: Array<{ path: string }>; slotOverrides: Record<string, string>; duplicatedInstances: unknown[] }> };
    const daysOf = (): Month['days'] => (JSON.parse(textOf(STATE)) as Month).days;
    /** The moves of the task off the day, as its state holds them. */
    const movedOff = (): unknown[] => daysOf()[DAY].hiddenRoutines.filter(({ path }) => path === NOTE);
    const hide = (routine: { path: string }): void => {
      const month = JSON.parse(textOf(STATE)) as Month;
      month.days[DAY].hiddenRoutines.push(routine);
      writeFileSync(box.path(STATE), JSON.stringify(month), 'utf-8');
    };

    beforeEach(() => note('isRoutine: true', 'routine_type: daily', 'routine_start: \'2026-01-01\''));

    const AS_MOVED = `${DAY} (another writer changed that day meanwhile) or ${NEXT} (left as moved too)`;
    const left = (what: string): CommandRun => ({ exitCode: 1, body: {
      success: false, code: 'conflict', reason: 'note_changed',
      error: `${CHANGED} (tco had begun the move, and part of it may still be there: tco did not put back the state of ${what})`,
    } });

    it('puts back the day it left when the day it moved to cannot be, and names that one only', async () => {
      // The move saves the days three times before the note; the day it moved to is put back last.
      failing('writeFile', STATE, 5);
      after('writeFile', NOTE, () => edit(text => `${text}from Obsidian\n`));

      expect(await move()).toEqual(left(`${NEXT} (EIO: i/o error, writeFile)`));
      expect(movedOff()).toEqual([]);
      expect(textOf()).toMatch(/body\nfrom Obsidian\n$/u);
    });

    it('keeps what another writer saved for a day meanwhile, and says that day is not put back', async () => {
      const other = { path: 'TaskChute/Task/別の.md', instanceId: null, hiddenAt: 1 };
      const { body: { instanceId } } = await cli(box, 'duplicate', ID, '--date', DAY);
      after('writeFile', NOTE, () => {
        edit(text => `${text}from Obsidian\n`);
        hide(other);
      });

      expect(await move()).toEqual(left(AS_MOVED));
      expect(daysOf()[DAY].hiddenRoutines).toContainEqual(other);
      // Taken off the day it left, the duplicate would be on neither if the other day were put back.
      expect(daysOf()[NEXT].duplicatedInstances).toEqual([expect.objectContaining({ instanceId })]);

      // The same command, once the note was looked at, ends the move.
      expect(await move()).toMatchObject({ body: { success: true } });
      expect(textOf()).toContain(`target_date: '${NEXT}'`);
      expect(daysOf()[NEXT].duplicatedInstances).toEqual([expect.objectContaining({ instanceId })]);
    });

    it('fails when the note already had that date but changed while the days were saved', async () => {
      edit(text => withLine(text, `target_date: '${NEXT}'`));
      after('rename', STATE, () => edit(text => text.replace(NEXT, '2026-03-01')));

      expect(await move()).toMatchObject({ exitCode: 1, body: { code: 'conflict', reason: 'note_changed' } });
      expect(movedOff()).toEqual([]);
    });

    it('keeps what another writer saved for a day between two of the move\'s own saves of it', async () => {
      const other = { path: 'TaskChute/Task/別の.md', instanceId: null, hiddenAt: 1 };
      await cli(box, 'move', ID, '--slot', '8:00-12:00', '--date', DAY);
      // With a slot the move saves the day it leaves twice: the third save of the month's file is the first of them.
      after('rename', STATE, () => hide(other), 3);
      after('writeFile', NOTE, () => edit(text => `${text}from Obsidian\n`));

      expect(await move()).toEqual(left(AS_MOVED));
      expect(daysOf()[DAY].hiddenRoutines).toContainEqual(other);
    });

    it('puts back a day whose only slot it had taken off', async () => {
      await cli(box, 'move', ID, '--slot', '8:00-12:00', '--date', DAY);
      const before = daysOf()[DAY];
      after('writeFile', NOTE, () => edit(text => `${text}from Obsidian\n`));

      expect(await move()).toEqual({ exitCode: 1, body: {
        success: false, code: 'conflict', reason: 'note_changed',
        error: `${CHANGED} Nothing was moved: tco put the state of ${NEXT} and ${DAY} back as it was.`,
      } });
      expect(before.slotOverrides).toEqual({ [ID]: '8:00-12:00' });
      expect(daysOf()[DAY]).toEqual(before);
    });

    it('does not speak of a move begun when the first day could not be saved', async () => {
      failing('writeFile', STATE);

      expect(await move()).toEqual({ exitCode: 1, body: { success: false, code: 'io_error', error: 'EIO: i/o error, writeFile' } });
      expect(textOf()).not.toContain('target_date');
    });

    it('gives the write\'s own error, with the days put back, when the note cannot be written', async () => {
      failing('writeFile', NOTE);

      expect(await move()).toEqual({ exitCode: 1, body: { success: false, code: 'io_error', error: 'EIO: i/o error, writeFile' } });
      expect(movedOff()).toEqual([]);
    });
  });

  it('delete --permanent leaves a note put at its path meanwhile, and the one it trashed, when the day cannot be saved', async () => {
    await note();
    const trashed = textOf();
    after('rename', NOTE, () => writeFileSync(box.path(NOTE), 'saved again by Obsidian\n', 'utf-8'));
    failing('writeFile', STATE);

    expect(await box.delete(ID, DAY, true)).toEqual({ exitCode: 1, body: {
      success: false, code: 'io_error',
      error: 'Failed to update DayState after moving task to trash: EIO: i/o error, writeFile. Rollback failed while restoring file: ' +
        `another writer put a file at ${NOTE} meanwhile, so tco left it there and the note in .trash/下書き.md`,
    } });
    expect([textOf(), textOf('.trash/下書き.md')]).toEqual(['saved again by Obsidian\n', trashed]);
  });

  it('leaves the file of a note that already holds what the command writes', async () => {
    await note('reminder_time: \'09:15\'');
    const before = fileAt(box, NOTE);

    expect((await cli(box, 'remind', ID, '--time', '09:15')).body).toMatchObject({ success: true, reminderTime: '09:15' });

    expect(fileAt(box, NOTE)).toEqual(before);
  });
});
