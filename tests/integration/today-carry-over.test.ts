import { chmodSync, statSync } from 'node:fs';
import { addCommand } from '../../src/commands/add';
import { todayCommand } from '../../src/commands/today';
import type { TodayOverview } from '../../src/services/TodayService';
import { formatDate } from '../../src/utils/date';
import { itWithPosixPermissions } from '../permissions';
import { ExecutionSandbox, LOG, at } from './execution-sandbox';

// LEV-527: yesterdayUnfinished against what `tco list <yesterday>` and `tco list <today>` show in the same vault.

const TODAY = '2026-12-10';
const YESTERDAY = '2026-12-09';
const NOW = at(TODAY, '10:00');
const madeOn = (date: string): string => `createdMillis: ${at(date, '12:00').getTime()}`;
const UNDATED = madeOn(YESTERDAY);
const DATED = `target_date: ${YESTERDAY}`;

const notePath = (id: string): string => `TaskChute/Task/${id}.md`;

interface Case {
  id: string;
  title?: string;
  fields: string[];
  doneOn?: string;
  /** The note's name when it was done, if it was renamed since. */
  ranAs?: string;
  deletedOn?: string;
  duplicatedOn?: string;
  running?: boolean;
  /** The note's rows in `tco list` (a duplicate's is marked), then whether it is carried over. */
  yesterday: string[];
  today: string[];
  carried: boolean;
}

const CASES: Case[] = [
  { id: 'undated-open', fields: [UNDATED], yesterday: ['idle'], today: [], carried: true },
  { id: 'undated-done-yesterday', fields: [UNDATED], doneOn: YESTERDAY, yesterday: ['done'], today: [], carried: false },
  { id: 'undated-done-today', fields: [UNDATED], doneOn: TODAY, yesterday: ['idle'], today: ['done'], carried: false },
  { id: 'undated-deleted', fields: [UNDATED], deletedOn: YESTERDAY, yesterday: [], today: [], carried: false },
  { id: 'undated-duplicated-today', fields: [UNDATED], duplicatedOn: TODAY, yesterday: ['idle'], today: ['idle duplicate'], carried: false },
  {
    id: 'undated-done-and-duplicated-yesterday', fields: [UNDATED], doneOn: YESTERDAY, duplicatedOn: YESTERDAY,
    yesterday: ['done', 'idle duplicate'], today: [], carried: false,
  },
  { id: 'undated-running', fields: [UNDATED], running: true, yesterday: ['running'], today: [], carried: false },
  { id: 'undated-moved-to-today', fields: [UNDATED, `target_date: ${TODAY}`], yesterday: [], today: ['idle'], carried: false },
  { id: 'undated-made-2-days-ago', fields: [madeOn('2026-12-08')], yesterday: [], today: [], carried: false },
  { id: 'dated-open', fields: [DATED], yesterday: ['idle'], today: [], carried: true },
  { id: 'dated-done-today', fields: [DATED], doneOn: TODAY, yesterday: ['idle'], today: ['done'], carried: false },
  { id: 'dated-duplicated-today', fields: [DATED], duplicatedOn: TODAY, yesterday: ['idle'], today: ['idle duplicate'], carried: false },
  { id: 'routine-daily', fields: ['isRoutine: true', 'routine_type: daily'], yesterday: ['idle'], today: ['idle'], carried: false },
  {
    id: 'routine-off-dated', fields: [DATED, 'isRoutine: true', 'routine_enabled: false'],
    yesterday: ['idle'], today: [], carried: false,
  },
  {
    id: 'undated-open-and-duplicated-yesterday', fields: [UNDATED], duplicatedOn: YESTERDAY,
    yesterday: ['idle', 'idle duplicate'], today: [], carried: true,
  },
];

/** Unfinished on yesterday's list only as a duplicate: the list shows it and the carry-over leaves it out. */
const DUPLICATE_ONLY: Case[] = [
  { id: 'undated-older', fields: [madeOn('2026-12-04')] },
  { id: 'dated-older', fields: ['target_date: 2026-12-04'] },
  { id: 'dated-own-row-deleted', fields: [DATED], deletedOn: YESTERDAY },
  { id: 'undated-own-row-deleted', fields: [UNDATED], deletedOn: YESTERDAY },
].map(one => ({ ...one, duplicatedOn: YESTERDAY, yesterday: ['idle duplicate'], today: [], carried: false }));

/** Finished today, then the row taken off today's list, as `tco delete` does: the run stays in the log. */
const FINISHED_THEN_DELETED: Case[] = [
  { id: 'finished-then-deleted', fields: [DATED], doneOn: TODAY, deletedOn: TODAY, yesterday: ['idle'], today: [], carried: false },
];

/**
 * tco list gives the run to another note, or to none (LEV-517): to the first of two notes with one title, though the
 * second was done, and to no note once the one done is renamed. The carry-over goes by the log.
 */
const LIST_MISSES_RUN: Case[] = [
  { id: '週報', fields: [DATED], yesterday: ['done'], today: [], carried: true },
  { id: '週報2', title: '週報', fields: [DATED], doneOn: YESTERDAY, yesterday: ['idle'], today: [], carried: false },
  { id: '月報', fields: [DATED], yesterday: ['idle'], today: ['done'], carried: true },
  { id: '月報2', title: '月報', fields: [DATED], doneOn: TODAY, yesterday: ['idle'], today: [], carried: false },
  { id: 'renamed', ranAs: 'old-name', fields: [DATED], doneOn: YESTERDAY, yesterday: ['done', 'idle'], today: [], carried: false },
];

describe('tco today yesterdayUnfinished (LEV-527)', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

  const note = (id: string, fields: string[], title = id): Promise<void> =>
    box.write(notePath(id), ['---', `taskId: tc-task-${id}`, `title: ${title}`, ...fields, 'tags:', '  - task', '---', ''].join('\n'));

  const putCases = async (cases: Case[]): Promise<void> => {
    const executions: Record<string, unknown[]> = {};
    const deletions: Record<string, unknown[]> = { [YESTERDAY]: [], [TODAY]: [] };
    const duplicates: Record<string, unknown[]> = { [YESTERDAY]: [], [TODAY]: [] };
    const running: unknown[] = [];
    for (const { id, title = id, fields, doneOn, ranAs, deletedOn, duplicatedOn, running: isRunning } of cases) {
      await note(id, fields, title);
      const taskId = `tc-task-${id}`;
      const ofNote = { taskId, taskPath: notePath(id), taskTitle: title };
      if (doneOn) {
        (executions[doneOn] ??= []).push({
          ...ofNote, ...(ranAs ? { taskPath: notePath(ranAs), taskTitle: ranAs } : {}), instanceId: `${taskId}::${doneOn}`, startTime: '09:00:00', stopTime: '09:10:00', isCompleted: true,
        });
      }
      if (deletedOn) {
        deletions[deletedOn].push({
          path: notePath(id), taskId, instanceId: `${taskId}::${deletedOn}`,
          deletionType: 'temporary', timestamp: NOW.getTime(), deletedAt: NOW.getTime(),
        });
      }
      if (duplicatedOn) {
        duplicates[duplicatedOn].push({
          instanceId: `${taskId}_${duplicatedOn}_dup-1`, originalPath: notePath(id), originalTaskId: taskId,
          slotKey: 'none', timestamp: NOW.getTime(), createdMillis: NOW.getTime(),
        });
      }
      if (isRunning) {
        running.push({
          ...ofNote, date: YESTERDAY, startTime: at(YESTERDAY, '23:00').toISOString(), slotKey: 'none', instanceId: `${taskId}::${YESTERDAY}`,
        });
      }
    }
    await box.writeJson(`${LOG}/2026-12-tasks.json`, { taskExecutions: executions });
    await box.writeJson(`${LOG}/2026-12-state.json`, {
      days: {
        [YESTERDAY]: { deletedInstances: deletions[YESTERDAY], duplicatedInstances: duplicates[YESTERDAY] },
        [TODAY]: { deletedInstances: deletions[TODAY], duplicatedInstances: duplicates[TODAY] },
      },
      metadata: { version: '1.0' },
    });
    await box.writeJson(`${LOG}/running-task.json`, running);
  };

  const carriedOver = async (now: Date = NOW): Promise<TodayOverview['yesterdayUnfinished']> => {
    const { stdout } = await box.text(services => todayCommand(services, { json: true }, now));
    return (JSON.parse(stdout) as TodayOverview).yesterdayUnfinished;
  };
  const rowsOf = async (date: string, id: string): Promise<string[]> =>
    (await box.list(date)).filter(row => row.taskId === `tc-task-${id}`)
      .map(row => `${String(row.state)}${row.isDuplicate ? ' duplicate' : ''}`);

  const seen = async (one: Case): Promise<Pick<Case, 'yesterday' | 'today' | 'carried'>> => ({
    yesterday: await rowsOf(YESTERDAY, one.id),
    today: await rowsOf(TODAY, one.id),
    carried: (await carriedOver()).some(task => task.taskId === `tc-task-${one.id}`),
  });

  it.each([...CASES, ...DUPLICATE_ONLY, ...FINISHED_THEN_DELETED])('$id: list $yesterday, then $today, carried over $carried', async one => {
    await putCases([one]);

    expect(await seen(one)).toEqual({ yesterday: one.yesterday, today: one.today, carried: one.carried });
  });

  it.each(LIST_MISSES_RUN)('$id, its run given to another note: list $yesterday, then $today, carried over $carried', async one => {
    await putCases(LIST_MISSES_RUN);

    expect(await seen(one)).toEqual({ yesterday: one.yesterday, today: one.today, carried: one.carried });
  });

  it('differs from what tco list shows unfinished only by lone duplicates, finished rows taken off, and runs the list misplaces', async () => {
    await putCases([...CASES, ...DUPLICATE_ONLY, ...FINISHED_THEN_DELETED, ...LIST_MISSES_RUN]);

    const yesterday = (await box.list(YESTERDAY)).filter(row => !row.isRoutine);
    const started = new Set(yesterday.filter(row => row.state !== 'idle').map(row => row.name));
    const onToday = new Set((await box.list(TODAY)).map(row => row.name));
    const open = new Set(yesterday.map(row => row.name as string).filter(name => !started.has(name) && !onToday.has(name)));
    const carried = new Set((await carriedOver()).map(task => task.name));

    expect({
      both: [...open].filter(name => carried.has(name)).sort(),
      listOnly: [...open].filter(name => !carried.has(name)).sort(),
      carriedOnly: [...carried].filter(name => !open.has(name)).sort(),
    }).toEqual({
      both: ['dated-open', 'undated-open', 'undated-open-and-duplicated-yesterday'],
      listOnly: [
        'dated-older', 'dated-own-row-deleted', 'finished-then-deleted', 'renamed', 'undated-older', 'undated-own-row-deleted',
        '月報2', '週報2',
      ],
      carriedOnly: ['月報', '週報'],
    });
  });

  // Whose run, timer or row it is: notesOfRecords.test.ts has each rule; these go through the vault.
  describe('when the log and the notes no longer agree', () => {
    const putNote = (name: string, fields: string[]): Promise<void> =>
      box.write(notePath(name), ['---', ...fields, 'tags:', '  - task', '---', ''].join('\n'));
    const putRun = (date: string, name: string, taskId?: string): Promise<void> => box.writeJson(`${LOG}/2026-12-tasks.json`, {
      taskExecutions: {
        [date]: [{
          taskId, taskPath: notePath(name), taskTitle: name, instanceId: `${taskId ?? notePath(name)}::${date}`,
          startTime: '09:00:00', stopTime: '09:10:00', isCompleted: true,
        }],
      },
    });
    const namesOn = async (date: string): Promise<string[]> =>
      (await box.list(date)).filter(row => !row.isRoutine).map(row => `${String(row.name)} ${String(row.state)}`).sort();
    const carriedNames = async (): Promise<string[]> => (await carriedOver()).map(task => task.name);

    it.each([YESTERDAY, TODAY])('keeps an open copy that kept its taskId when the note it came from was done on %s', async doneOn => {
      await putNote('original', ['taskId: tc-task-one', `target_date: ${doneOn}`]);
      await putNote('copy', ['taskId: tc-task-one', DATED]);
      await putRun(doneOn, 'original', 'tc-task-one');

      expect(await namesOn(doneOn)).toContain('original done');
      expect(await namesOn(YESTERDAY)).toContain('copy idle');
      expect(await carriedNames()).toEqual(['copy']);
    });

    it('keeps a new note at the path of one done yesterday and renamed since', async () => {
      await putNote('memo-old', ['taskId: tc-task-one', DATED]);
      await putNote('memo', ['taskId: tc-task-two', UNDATED]);
      expect(await carriedNames()).toEqual(['memo', 'memo-old']);

      await putRun(YESTERDAY, 'memo', 'tc-task-one');

      expect(await carriedNames()).toEqual(['memo']);
    });

    it.each([YESTERDAY, TODAY])('leaves out both notes a timer of %s may be of, after a rename and a new note at the old path', async date => {
      await putNote('memo-old', ['taskId: tc-task-one', DATED]);
      await putNote('memo', ['taskId: tc-task-two', UNDATED]);
      await box.writeJson(`${LOG}/running-task.json`, [{
        date, taskId: 'tc-task-one', taskPath: notePath('memo'), taskTitle: 'memo', slotKey: 'none',
        startTime: at(date, '09:30').toISOString(), instanceId: `tc-task-one::${date}`,
      }]);

      expect(await carriedNames()).toEqual([]);
    });

    it('leaves out a note done yesterday whose taskId is not the one in the log, as two synced devices can give it two', async () => {
      await putNote('memo', ['taskId: tc-task-two', UNDATED]);
      expect(await carriedNames()).toEqual(['memo']);

      await putRun(YESTERDAY, 'memo', 'tc-task-one');

      expect(await namesOn(YESTERDAY)).toEqual(['memo done']);
      expect(await carriedNames()).toEqual([]);
    });

    it.each<[run: string, runId: string | undefined, noteId: string | undefined, name: string, today: string[], carried: string[]]>([
      ['of the note', 'tc-task-one', 'tc-task-one', 'memo', ['memo done'], []],
      ['of the note, renamed since', 'tc-task-one', 'tc-task-one', 'renamed', ['memo done'], []],
      ['without a taskId', undefined, 'tc-task-one', 'memo', ['memo done'], []],
      ['at the path of a note without a taskId', 'tc-task-one', undefined, 'memo', ['memo done'], []],
      // Two synced devices can give one note two taskIds, too: then this is the done one, on today's list as well.
      ['of another taskId at the path of the note', 'tc-task-one', 'tc-task-two', 'memo', ['memo done'], ['memo']],
    ])('goes by the taskId for a run of today %s', async (_run, runId, noteId, name, onToday, carried) => {
      for (const day of [DATED, UNDATED]) {
        await putNote(name, [...(noteId ? [`taskId: ${noteId}`] : []), day]);
        await putRun(TODAY, 'memo', runId);

        expect(await namesOn(YESTERDAY)).toEqual([`${name} idle`]);
        expect(await namesOn(TODAY)).toEqual(onToday);
        expect(await carriedNames()).toEqual(carried);
      }
    });

    it('leaves out a renamed note whose duplicate on today\'s list still has the old path', async () => {
      await putNote('renamed', ['taskId: tc-task-one', DATED]);
      await box.writeJson(`${LOG}/2026-12-state.json`, {
        days: {
          [TODAY]: {
            duplicatedInstances: [{
              instanceId: `tc-task-one_${TODAY}_dup-1`, originalPath: notePath('old-name'), originalTaskId: 'tc-task-one',
              slotKey: 'none', timestamp: NOW.getTime(), createdMillis: NOW.getTime(),
            }],
          },
        },
        metadata: { version: '1.0' },
      });

      expect(await namesOn(YESTERDAY)).toEqual(['renamed idle']);
      expect(await namesOn(TODAY)).toEqual(['old-name idle']);
      expect(await carriedNames()).toEqual([]);
    });
  });

  it('carries over a new task at the path of one done today and deleted for good, each step by tco itself', async () => {
    const add = async (date: string): Promise<string> => {
      const { stdout } = await box.text(services => addCommand(services, 'memo', { json: true, date }, async () => '', NOW));
      return (JSON.parse(stdout) as { taskId: string }).taskId;
    };
    const memosOn = async (date: string): Promise<unknown[]> =>
      (await box.list(date)).filter(row => row.name === 'memo').map(row => [row.taskId, row.state]);

    const done = await add(TODAY);
    await box.start(done, NOW);
    await box.stop(done, at(TODAY, '10:30'));
    expect(await memosOn(TODAY)).toEqual([[done, 'done']]);
    await box.delete(done, TODAY, true);
    const open = await add(YESTERDAY);

    expect(await memosOn(TODAY)).toEqual([]);
    expect(await memosOn(YESTERDAY)).toEqual([[open, 'idle']]);
    expect((await carriedOver(at(TODAY, '11:00'))).map(task => [task.taskId, task.filePath])).toEqual([[open, notePath('memo')]]);
  });

  it('leaves out a note whose frontmatter does not parse and gives the rest', async () => {
    await note('undated-open', [UNDATED]);
    await box.write(notePath('broken'), `---\ntaskId: tc-task-broken\n${UNDATED}\ntitle: "unclosed\n---\n`);

    expect((await carriedOver()).map(task => task.name)).toEqual(['undated-open']);
  });

  itWithPosixPermissions('leaves out a note it cannot read and gives the rest', async () => {
    await note('undated-open', [UNDATED]);
    await note('unreadable', [UNDATED]);
    chmodSync(box.path(notePath('unreadable')), 0o000);

    expect((await carriedOver()).map(task => task.name)).toEqual(['undated-open']);
  });

  it('gives a task without target_date the day it was made as targetDate, though its note has none', async () => {
    await note('undated-open', [UNDATED]);

    expect((await carriedOver()).filter(task => task.name === 'undated-open')).toEqual([{
      taskId: 'tc-task-undated-open',
      name: 'undated-open',
      title: 'undated-open',
      filePath: notePath('undated-open'),
      targetDate: YESTERDAY,
      scheduledTime: null,
      estimatedMinutes: null,
      project: null,
      isAiTask: false,
    }]);
  });

  it('carries over a task whose file was made yesterday, with no target_date and no createdMillis, the next day only', async () => {
    await note('made-by-file', []);
    const made = formatDate(new Date(Math.round(statSync(box.path(notePath('made-by-file'))).birthtimeMs)));
    const daysLater = (days: number): Date => {
      const noon = at(made, '12:00');
      noon.setDate(noon.getDate() + days);
      return noon;
    };

    expect(await rowsOf(made, 'made-by-file')).toEqual(['idle']);
    expect((await carriedOver(daysLater(1))).map(task => [task.name, task.targetDate])).toContainEqual(['made-by-file', made]);
    expect((await carriedOver(daysLater(2))).map(task => task.name)).not.toContain('made-by-file');
  });
});
