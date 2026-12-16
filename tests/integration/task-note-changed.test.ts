import { readFileSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { editCommand } from '../../src/commands/edit';
import { VaultService } from '../../src/services/VaultService';
import { itOnMac, itWhereCaseIsIgnored } from '../birthTime';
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

    const changed = { exitCode: 1, body: { success: false, code: 'conflict', reason: 'note_changed', error: CHANGED } };
    // tco reads the note once, with the day; from then on it judges and writes that version.
    const loaded = (act: () => void): unknown => after('readFile', NOTE, act);

    it.each([
      ['linked to a human task', (text: string) => withLine(text, LINK)],
      ['made a human task', (text: string) => text.replace('ai_task: true\n', '')],
      ['given to another task', (text: string) => text.replace(ID, 'tc-task-other')],
      ['scheduled at another time', (text: string) => withLine(text, 'scheduled_time: \'12:56\'')],
    ])('refuses a note %s after the day was loaded', async (_what, change) => {
      const expected = change(textOf());
      loaded(() => edit(change));

      expect(await schedule()).toEqual(changed);
      expect(textOf()).toBe(expected);
    });

    it('does not bring back a note removed after the day was loaded', async () => {
      loaded(() => unlinkSync(box.path(NOTE)));

      expect(await schedule()).toEqual(changed);
      expect(box.exists(NOTE)).toBe(false);
    });
  });

  describe('running', () => {
    const text = (body: string): string => ['---', `taskId: ${ID}`, 'tags: [task]', '---', '', body, ''].join('\n');
    const timers = (...taskPaths: string[]): Promise<void> => box.write(`${LOG}/running-task.json`, JSON.stringify(taskPaths.map((taskPath, row) => (
      { date: DAY, taskTitle: 'ガード Note', taskPath, taskId: ID, startTime: `${DAY}T00:00:00.000Z`, instanceId: `row-${row}` }))));
    const remind = async (...taskPaths: string[]): Promise<CommandRun> => {
      await timers(...taskPaths);
      return cli(box, 'remind', 'running', '--time', '09:15');
    };

    describe('with two notes of the task (LEV-555)', () => {
      const [FIRST, SECOND] = ['TaskChute/Task/a.md', 'TaskChute/Task/b.md'];
      const refused = { exitCode: 1, body: { success: false, code: 'conflict', error: expect.stringMatching(/^2 notes have the same taskId, /u) as string } };
      const bodies = (): string[] => [FIRST, SECOND].map(path => textOf(path));

      beforeEach(async () => {
        for (const path of [FIRST, SECOND]) await box.write(path, text(path));
      });

      it.each([
        ['one timer on the first', [FIRST]],
        ['two timers on the first', [FIRST, FIRST]],
        ['a timer that spells the path of the first another way', ['TaskChute/Task/./a.md']],
      ])('writes the first for %s', async (_what, named) => {
        expect(await remind(...named)).toMatchObject({ body: { success: true, filePath: FIRST } });
        expect(bodies()).toEqual([expect.stringContaining('reminder_time: \'09:15\''), text(SECOND)]);
      });

      it.each([
        ['one timer on the second', [SECOND]],
        ['timers on both', [FIRST, SECOND]],
        ['timers on both, the second first', [SECOND, FIRST]],
        ['a timer on a note that is gone', ['TaskChute/Task/gone.md']],
      ])('writes neither for %s', async (_what, named) => {
        expect(await remind(...named)).toEqual(refused);
        expect(bodies()).toEqual([text(FIRST), text(SECOND)]);
      });

      it('names every note that has the taskId', async () => {
        await box.write('TaskChute/Task/c.md', text('c'));

        expect((await remind(SECOND)).body.error).toMatch(new RegExp(`^3 notes have the same taskId, ${ID}: ${FIRST}, ${SECOND}, TaskChute/Task/c.md\\. `, 'u'));
      });

      it('goes by the timers of the day given', async () => {
        const row = { taskTitle: 'a', taskId: ID, startTime: `${DAY}T00:00:00.000Z` };
        await box.write(`${LOG}/running-task.json`, JSON.stringify([
          { ...row, date: DAY, taskPath: FIRST, instanceId: 'a' }, { ...row, date: NEXT, taskPath: SECOND, instanceId: 'b' },
        ]));

        expect(await cli(box, 'delete', 'running', '--date', NEXT)).toEqual(refused);
        expect(await cli(box, 'delete', 'running', '--date', DAY)).toMatchObject({ body: { success: true, date: DAY } });
      });

      it('refuses edit before it reads stdin', async () => {
        await timers(SECOND);
        const readStdin = jest.fn(() => Promise.resolve('new body'));
        const edited = async (selector: string): Promise<number> => {
          await editCommand(await box.services(), selector, { json: true, bodyFile: '-' }, readStdin);
          return readStdin.mock.calls.length;
        };

        // process.exit does nothing here, so what follows the refusal would still run.
        expect([await edited('running'), await edited(ID)]).toEqual([0, 1]);
      });

      const WRITES: Array<[name: string, args: string[]]> = [
        ['edit', ['edit', 'running', '--title', '新しい名前']],
        ['remind', ['remind', 'running', '--time', '09:15']],
        ['routinize', ['routinize', 'running', '--type', 'daily']],
        ['move', ['move', 'running', '--from', DAY, '--date', NEXT]],
        ['delete --permanent', ['delete', 'running', '--permanent', '--date', DAY]],
      ];

      it.each(WRITES)('%s writes the note it checked, not one put in front of it after the check', async (_name, args) => {
        unlinkSync(box.path(FIRST));
        await timers(SECOND);
        // The timer's note is read for its taskId, and then with the folder, for the notes that have it.
        const put = after('readFile', SECOND, () => writeFileSync(box.path(FIRST), text(FIRST)), 2);

        expect(await cli(box, ...args)).toMatchObject({ body: { success: true } });
        expect([put.ran, textOf(FIRST)]).toEqual([true, text(FIRST)]);
        expect(box.exists(SECOND) && textOf(SECOND)).not.toBe(text(SECOND));
      });

      it('writes neither when the other note is put there before the check', async () => {
        unlinkSync(box.path(FIRST));
        await timers(SECOND);
        after('readFile', SECOND, () => writeFileSync(box.path(FIRST), text(FIRST)));

        expect(await cli(box, 'remind', 'running', '--time', '09:15')).toEqual(refused);
        expect(bodies()).toEqual([text(FIRST), text(SECOND)]);
      });
    });

    it.each([
      ['a file that is not a note', '下書き.txt', false],
      ['a link to such a file', 'リンク.md', true],
    ])('finds no task by a timer on %s, which the folder does not list', async (_what, name, linked) => {
      const file = box.path('TaskChute/Task/下書き.txt');
      await box.write('TaskChute/Task/下書き.txt', text('body'));
      if (linked) symlinkSync(file, box.path(`TaskChute/Task/${name}`));
      await timers(`TaskChute/Task/${name}`);
      const days = textOf(STATE);

      for (const args of [['edit', 'running', '--title', '新しい名前'], ['remind', 'running', '--time', '09:15'], ['delete', 'running', '--permanent']]) {
        expect(await cli(box, ...args)).toMatchObject({ exitCode: 1, body: { success: false, code: 'not_found' } });
      }
      expect(readFileSync(file, 'utf-8')).toBe(text('body'));
      expect([box.exists('.trash'), textOf(STATE)]).toEqual([false, days]);
    });

    describe('with one note of the task (LEV-555)', () => {
      const writesIt = async (named: string, filePath: string): Promise<void> => {
        expect(await remind(named)).toMatchObject({ body: { success: true, filePath } });
        expect(textOf(filePath)).toContain('reminder_time: \'09:15\'');
      };

      it.each(['TaskChute/Archive/前の.md', 'TaskChute/Task/.old/前の.md'])('leaves it when the timer is on %s, which is there and not in the list', async outside => {
        await box.write(NOTE, text('body'));
        await box.write(outside, text('old'));

        expect(await remind(outside)).toEqual({ exitCode: 1, body: { success: false, code: 'conflict', error:
          `The running timer points at ${outside}, but tco would take ${NOTE} by its taskId, so it did nothing. ` +
          'Do not run the command again with the taskId or title:, which may take another note.' } });
        expect([NOTE, outside].map(path => textOf(path))).toEqual([text('body'), text('old')]);
      });

      it.each([
        ['renamed', 'TaskChute/Task/前の名前.md'],
        ['moved out of a folder that is gone', 'TaskChute/Task/gone/下書き.md'],
        ['moved out of a folder that is a file now', 'TaskChute/Task/daily-task.md/下書き.md'],
      ])('writes it when it was %s', async (_what, before) => {
        await box.write(NOTE, text('body'));

        await writesIt(before, NOTE);
      });

      /** One file under two paths: the one the timer has, and the one tco lists. Each first shows that the disk takes it so. */
      const spelled = (named: string, listed: string): Promise<void> => {
        expect(textOf(named)).toBe(text('body'));
        return writesIt(named, listed);
      };

      itOnMac('writes it when the timer spells its name in other code points (NFC for NFD)', async () => {
        const [composed, decomposed] = ['NFC', 'NFD'].map(form => 'TaskChute/Task/がぎぐ.md'.normalize(form));
        expect(composed).not.toBe(decomposed);
        await box.write(decomposed, text('body'));

        await spelled(composed, decomposed);
      });

      itWhereCaseIsIgnored('writes it when the timer spells its name in another letter case', async () => {
        await box.write('TaskChute/Task/Draft.md', text('body'));

        await spelled('taskchute/task/DRAFT.md', 'TaskChute/Task/Draft.md');
      });

      it('writes it when the timer has the path behind a linked task folder', async () => {
        const tasks = box.path('TaskChute/Task');
        renameSync(tasks, box.path('Real'));
        symlinkSync(box.path('Real'), tasks, 'junction');
        await box.write('Real/下書き.md', text('body'));

        await spelled('Real/下書き.md', NOTE);
      });

      it('writes it when the disk cannot tell whether it is the file of the timer, but with two notes neither', async () => {
        await box.write(NOTE, text('body'));
        jest.spyOn(VaultService.prototype, 'realPath').mockImplementation(() => {
          throw Object.assign(new Error('EIO: i/o error, realpath'), { code: 'EIO' });
        });
        await box.write('TaskChute/Archive/前の.md', text('old'));
        await writesIt('TaskChute/Archive/前の.md', NOTE);

        await box.write('TaskChute/Task/もう一枚.md', text('two'));
        expect(await remind('TaskChute/Archive/前の.md')).toMatchObject({ exitCode: 1, body: { code: 'conflict' } });
      });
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

    const refused = (what: string): CommandRun => ({ exitCode: 1, body: {
      success: false, code: 'conflict', reason: 'note_changed', error: `${CHANGED} ${what}`,
    } });
    const other = { path: 'TaskChute/Task/別の.md', instanceId: null, hiddenAt: 1 };
    const row = (instanceId: string, originalPath = NOTE): unknown => ({ instanceId, originalPath });

    it('puts back the day it left when the day it moved to cannot be, and names that one only', async () => {
      const { body: { instanceId } } = await cli(box, 'duplicate', ID, '--date', DAY);
      // The move saves the days five times before the note, then takes back its two changes of the day it left.
      failing('writeFile', STATE, 8);
      after('writeFile', NOTE, () => edit(text => `${text}from Obsidian\n`));

      expect(await move()).toEqual(refused('(tco had begun the move, and part of it may still be there: ' +
        `tco could not put the state of ${NEXT} back. EIO: i/o error, writeFile)`));
      expect(movedOff()).toEqual([]);
      expect(daysOf()[DAY].duplicatedInstances).toEqual([expect.objectContaining({ instanceId })]);
      expect(textOf()).toMatch(/body\nfrom Obsidian\n$/u);
    });

    it('takes back only what it saved itself when another writer saved the days meanwhile', async () => {
      const { body: { instanceId } } = await cli(box, 'duplicate', ID, '--date', DAY);
      await cli(box, 'move', ID, '--slot', '8:00-12:00', '--date', DAY);
      after('writeFile', NOTE, () => {
        edit(text => `${text}from Obsidian\n`);
        hide(other);
      });

      expect(await move()).toEqual(refused('Nothing was moved.'));
      expect(daysOf()[DAY]).toMatchObject({
        hiddenRoutines: [other], slotOverrides: { [ID]: '8:00-12:00' }, duplicatedInstances: [expect.objectContaining({ instanceId })],
      });
      expect(daysOf()[NEXT]).toMatchObject({ hiddenRoutines: [], slotOverrides: {}, duplicatedInstances: [] });
    });

    it('says what may be left when Obsidian renamed the note, and the path in the days with it', async () => {
      const renamed = 'TaskChute/Task/改名.md';
      after('writeFile', NOTE, () => {
        renameSync(box.path(NOTE), box.path(renamed));
        writeFileSync(box.path(STATE), textOf(STATE).replaceAll(NOTE, renamed), 'utf-8');
      });

      expect(await move()).toEqual(refused('(tco had begun the move, and part of it may still be there: ' +
        `tco could not put the state of ${DAY} and ${NEXT} back. another writer changed what tco saved there)`));
    });

    it('fails when the note already had that date but changed while the days were saved', async () => {
      edit(text => withLine(text, `target_date: '${NEXT}'`));
      after('rename', STATE, () => edit(text => text.replace(NEXT, '2026-03-01')));

      expect(await move()).toMatchObject({ exitCode: 1, body: { code: 'conflict', reason: 'note_changed' } });
      expect(movedOff()).toEqual([]);
    });

    it('keeps what another writer saved for a day between two of the move\'s own saves of it', async () => {
      await cli(box, 'move', ID, '--slot', '8:00-12:00', '--date', DAY);
      // With a slot the move saves the day it leaves twice: the third save of the month's file is the first of them.
      after('rename', STATE, () => hide(other), 3);
      after('writeFile', NOTE, () => edit(text => `${text}from Obsidian\n`));

      expect(await move()).toEqual(refused('Nothing was moved.'));
      expect(daysOf()[DAY]).toMatchObject({ hiddenRoutines: [other], slotOverrides: { [ID]: '8:00-12:00' } });
    });

    it('puts back a day whose only slot it had taken off', async () => {
      await cli(box, 'move', ID, '--slot', '8:00-12:00', '--date', DAY);
      const before = daysOf()[DAY];
      after('writeFile', NOTE, () => edit(text => `${text}from Obsidian\n`));

      expect(await move()).toEqual(refused('Nothing was moved.'));
      expect(before.slotOverrides).toEqual({ [ID]: '8:00-12:00' });
      expect(daysOf()[DAY]).toEqual(before);
    });

    it('does not speak of a move begun when the first day could not be saved', async () => {
      failing('writeFile', STATE);

      expect(await move()).toEqual({ exitCode: 1, body: { success: false, code: 'io_error', error: 'EIO: i/o error, writeFile' } });
      expect(textOf()).not.toContain('target_date');
    });

    it('saves no day for a note whose new date cannot be written without touching the rest', async () => {
      await box.duplicate(ID, at(DAY, '09:00:00'));
      edit(text => withLine(text, `target_date: &date '${DAY}'\nalias: *date`));
      const before = [textOf(), textOf(STATE)];
      const undo = failing('writeFile', STATE, 6);

      expect(await move()).toEqual({ exitCode: 1, body: {
        success: false, code: 'io_error', error: 'tco could not change these fields without touching the rest of the frontmatter; nothing was written.',
      } });
      expect(undo.ran).toBe(false);
      expect([textOf(), textOf(STATE)]).toEqual(before);
    });

    it('never says that nothing was written when a day could not be put back', async () => {
      await box.duplicate(ID, at(DAY, '09:00:00'));
      failing('writeFile', NOTE);
      failing('writeFile', STATE, 6);

      expect(await move()).toEqual({ exitCode: 1, body: { success: false, code: 'io_error',
        error: 'EIO: i/o error, writeFile (tco had begun the move, and part of it may still be there: ' +
          `tco could not put the state of ${DAY} and ${NEXT} back. EIO: i/o error, writeFile)` } });
      expect(movedOff()).toHaveLength(1);
    });

    it.each([
      ['something else of that day', (day: Month['days'][string]) => Object.assign(day, { orders: { new: 123 } }), ['mine', 'second']],
      ['a row of their own', (day: Month['days'][string]) => day.duplicatedInstances.push(row('theirs')), ['mine', 'second', 'theirs']],
    ])('puts the rows back in their order when another writer saved %s', async (_what, save, order) => {
      const month: Month = { days: { [DAY]: { hiddenRoutines: [], slotOverrides: {}, duplicatedInstances: [row('mine'), row('second', 'TaskChute/Task/別の.md')] } } };
      await box.write(STATE, JSON.stringify(month));
      after('writeFile', NOTE, () => {
        edit(text => `${text}from Obsidian\n`);
        const now = JSON.parse(textOf(STATE)) as Month;
        save(now.days[DAY]);
        writeFileSync(box.path(STATE), JSON.stringify(now), 'utf-8');
      });

      expect(await move()).toEqual(refused('Nothing was moved.'));
      expect(daysOf()[DAY].duplicatedInstances.map(entry => (entry as { instanceId: string }).instanceId)).toEqual(order);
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
