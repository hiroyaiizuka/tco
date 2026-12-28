import { createServices } from '../../src/cli';
import { addCommand, type AddOptions } from '../../src/commands/add';
import { startCommand } from '../../src/commands/start';
import { WritePlan } from '../../src/utils/writePlan';
import { ExecutionSandbox, LOG, at } from './execution-sandbox';
import { pluginBoard } from './plugin-board';

// LEV-742: a permanent deletion hides whatever note is at its place, as do a deleted routine's hide and, on the board, a
// temporary deletion of the place's own row. A task added that day takes the next name then: it must be on both lists,
// and no row of the deleted task may come back.

const DAY = '2026-02-26';
const NEXT = '2026-02-27';
const NOW = at(DAY, '12:00:00');
const STATE = `${LOG}/2026-02-state.json`;
const SNAPSHOT = `${LOG}/2026-02-tasks.json`;
const TIMERS = `${LOG}/running-task.json`;
const NAME = '議事録を書く';
const PLACE = `TaskChute/Task/${NAME}.md`;
const NEXT_PLACE = `TaskChute/Task/${NAME} (1).md`;
const ELSEWHERE = 'TaskChute/Task/前の名前.md';
const ROW = `${PLACE}_${DAY}_base`;
const PARENT = 'tc-task-parent-1';
const A = 'tc-task-before-1';
const PAST = 1_772_000_000_000;

interface Mark { instanceId?: string; deletionType?: string; deletedAt?: number; timestamp?: number; restoredAt?: number; path?: string; taskId?: string }
interface Hidden { path: string; instanceId: string | null; hiddenAt?: number; restoredAt?: number }
interface Day { deletedInstances: Mark[]; hiddenRoutines: Array<Hidden | string>; duplicatedInstances: Array<Record<string, unknown>>; [key: string]: unknown }
interface Added { success: boolean; taskId: string; filePath: string; alreadyExists?: boolean; error?: string }

const ROUTINE = ['isRoutine: true', 'routine_type: "daily"', 'routine_interval: 1', 'routine_start: "2026-01-01"'];
const KINDS: Record<string, string[]> = { 'one-off task': [], 'routine': ROUTINE };
const LEFT = {
  'nothing': { ran: false, copied: false },
  'a done run': { ran: true, copied: false },
  'a duplicate': { ran: false, copied: true },
  'a done run and a duplicate': { ran: true, copied: true },
};
const HOWS: Record<string, AddOptions> = {
  'add': { json: true, date: DAY },
  'add --source --source-id': { json: true, date: DAY, source: 'gcal', sourceId: '010' },
  'add --parent': { json: true, date: DAY, parent: PARENT },
  'add --date another day': { json: true, date: NEXT },
};

describe('tco add where a task was deleted the same day (LEV-742)', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
    await box.write('TaskChute/Task/親.md', note(PARENT));
  });
  afterEach(() => box.tearDown());

  function note(taskId: string, more: string[] = [], date = DAY): string {
    return ['---', `taskId: ${taskId}`, `target_date: "${date}"`, ...more, 'tags:', '  - task', '---', '', '# note', ''].join('\n');
  }
  async function editDay(edit: (day: Day) => void): Promise<void> {
    const state = await box.readJson<{ days: Record<string, Day> }>(STATE);
    edit(state.days[DAY]);
    await box.writeJson(STATE, state);
  }
  const writeRun = (over: Record<string, unknown> = {}): Promise<void> => box.writeJson(SNAPSHOT, {
    taskExecutions: {
      [DAY]: [{ taskId: A, taskTitle: NAME, taskPath: PLACE, instanceId: ROW, slotKey: '8:00-12:00', startTime: '09:00:00', stopTime: '09:10:00', durationSec: 600, ...over }],
    },
    dailySummary: {},
  });
  const writeCopy = (): Promise<void> => editDay(day => {
    day.duplicatedInstances = [{ instanceId: `${A}_${DAY}_dup-1`, originalPath: PLACE, originalTaskId: A, slotKey: 'none', timestamp: PAST, createdMillis: PAST }];
  });

  async function add(options: AddOptions = HOWS.add, name = NAME, readStdin?: () => Promise<string>): Promise<Added> {
    await addCommand(await box.services(), name, options, readStdin, NOW);
    return JSON.parse(jest.mocked(console.log).mock.calls.at(-1)?.[0] as string) as Added;
  }
  const listed = async (day = DAY): Promise<string[]> => (await box.list(day)).map(row => `${row.state as string} ${row.taskId as string}`);
  async function canStart(taskId: string, day = DAY): Promise<boolean> {
    jest.mocked(process.exit).mockClear();
    await startCommand(await createServices(box.vault, new WritePlan(true)), taskId, { json: true, date: day }, at(day, '12:00:00'));
    return jest.mocked(process.exit).mock.calls.length === 0;
  }
  /** What the day has of the task added, and of the deleted one, on tco's list and on the plugin's board. */
  async function rowsAfter({ taskId }: Added, day = DAY): Promise<Record<string, unknown>> {
    const [list, board] = [await listed(day), await pluginBoard(box, day)];
    return {
      listed: list.filter(row => row.endsWith(taskId)),
      board: board.filter(row => row.endsWith(taskId)),
      canStart: await canStart(taskId, day),
      ofDeleted: [...list, ...board].filter(row => row.endsWith(A)),
    };
  }
  /** The answer names the place, and the task is in the very file there. */
  async function expectAt(added: Added, path: string): Promise<void> {
    expect(added).toMatchObject({ success: true, filePath: path });
    expect(await box.readText(path)).toContain(added.taskId);
  }
  const shown = (taskId: string) => ({ listed: [`idle ${taskId}`], board: [`idle ${taskId}`], canStart: true, ofDeleted: [] });

  /** What each deletes the note with; then the note is gone. */
  const DELETIONS: Record<string, (isRoutine: boolean) => Promise<void>> = {
    'tco delete --permanent': async () => {
      expect((await box.delete(A, DAY, true)).body.success).toBe(true);
    },
    'tco delete, and by hand': async () => {
      expect((await box.delete(A, DAY)).body.success).toBe(true);
      await box.remove(PLACE);
    },
    'the plugin': isRoutine => deletedBy(isRoutine, { deletedAt: PAST, timestamp: PAST, taskId: A }),
    'an older plugin, without a taskId': isRoutine => deletedBy(isRoutine, { deletedAt: PAST, timestamp: PAST }),
    'an older plugin, without a time': isRoutine => deletedBy(isRoutine, { taskId: A }),
  };
  async function deletedBy(isRoutine: boolean, mark: Mark): Promise<void> {
    await box.remove(PLACE);
    await editDay(day => {
      day.deletedInstances = [{ path: PLACE, deletionType: 'permanent', ...mark }];
      // The plugin takes a routine's row off by its id and hides its path; the note is moved to the trash by hand.
      if (isRoutine) {
        day.deletedInstances.push({ path: PLACE, deletionType: 'temporary', instanceId: ROW, ...mark });
        day.hiddenRoutines = [{ path: PLACE, instanceId: null, ...(mark.deletedAt ? { hiddenAt: mark.deletedAt } : {}) }];
      }
    });
  }

  describe.each(Object.keys(HOWS))('tco %s', how => {
    const cases = Object.keys(KINDS).flatMap(kind => Object.keys(DELETIONS).flatMap(by =>
      Object.keys(LEFT).map(left => [kind, by, left as keyof typeof LEFT] as const)));

    it.each(cases)('a %s deleted by %s, which left %s: the new task alone is on both lists, and can start', async (kind, by, what) => {
      const { ran, copied } = LEFT[what];
      await box.write(PLACE, note(A, KINDS[kind]));
      if (ran) await writeRun();
      if (copied) await writeCopy();
      await DELETIONS[by](kind === 'routine');
      const day = HOWS[how].date ?? DAY;
      const [state, log] = [await box.readText(STATE), ran ? await box.readText(SNAPSHOT) : ''];
      // A temporary deletion leaves the task's duplicates on the day.
      const left = [...await listed(day), ...await pluginBoard(box, day)].filter(row => row.endsWith(A));
      if (by !== 'tco delete, and by hand') expect(left).toEqual([]);

      const added = await add(HOWS[how]);

      // Only the marks of the day added to count.
      await expectAt(added, day === DAY ? NEXT_PLACE : PLACE);
      expect(await rowsAfter(added, day)).toEqual({ ...shown(added.taskId), ofDeleted: left });
      expect(ran ? await box.readText(SNAPSHOT) : '').toBe(log);
      expect(await box.readText(STATE)).toBe(state);
    });
  });

  it('adding and deleting for good three times over: the last one alone is on both lists', async () => {
    const gone: string[] = [];
    for (let i = 0; i < 3; i++) {
      const { taskId } = await add();
      expect((await box.delete(taskId, DAY, true)).body.success).toBe(true);
      gone.push(taskId);
    }

    const last = await add();

    await expectAt(last, `TaskChute/Task/${NAME} (3).md`);
    expect(await rowsAfter(last)).toEqual(shown(last.taskId));
    expect([...await listed(), ...await pluginBoard(box, DAY)].filter(row => gone.some(id => row.endsWith(id)))).toEqual([]);
  });

  it('goes on past a next name that has a mark, or a note', async () => {
    await box.write(`TaskChute/Task/${NAME} (2).md`, note('tc-task-other-1', [], NEXT));
    await editDay(day => {
      day.deletedInstances = [PLACE, NEXT_PLACE].map(path => ({ path, deletionType: 'permanent', deletedAt: PAST, taskId: A }));
    });

    const added = await add();

    await expectAt(added, `TaskChute/Task/${NAME} (3).md`);
    expect(await rowsAfter(added)).toEqual(shown(added.taskId));
  });

  it('a second add with the marker answers with the task of the first, wherever it was made', async () => {
    await box.write(PLACE, note(A, ['external_source: gcal', 'external_id: \'010\'']));
    await writeRun();
    await box.delete(A, DAY, true);
    const options = HOWS['add --source --source-id'];
    const first = await add(options);
    const files = await box.files();

    expect(first).toMatchObject({ alreadyExists: false, filePath: NEXT_PLACE });
    expect(await add(options)).toMatchObject({ success: true, alreadyExists: true, taskId: first.taskId, filePath: NEXT_PLACE });
    expect(await box.files()).toEqual(files);
  });

  it('brings no run back that was in a log tco could not read', async () => {
    await box.write(PLACE, note(A));
    await box.delete(A, DAY, true);
    await box.write(SNAPSHOT, '{"taskExecutions":');
    const before = await box.readText(STATE);

    const added = await add();

    expect(added.filePath).toBe(NEXT_PLACE);
    expect(await box.readText(STATE)).toBe(before);
    await writeRun();
    expect(await rowsAfter(added)).toEqual(shown(added.taskId));
  });

  it.each<[string, Record<string, unknown>]>([
    ['of the deleted task at another place', { taskPath: ELSEWHERE, instanceId: `${A}::${DAY}` }],
    ['at the place, without a taskId', { taskId: undefined }],
    ['with the place in its id alone', { taskId: undefined, taskPath: undefined }],
  ])('brings no run back %s', async (_name, over) => {
    await box.write(PLACE, note(A));
    await writeRun(over);
    await box.delete(A, DAY, true);
    // tco lists a run with neither a taskId nor a path whatever is deleted.
    const doneRows = async () => [...await listed(), ...await pluginBoard(box, DAY)].filter(row => row.startsWith('done'));
    const before = await doneRows();

    const added = await add();

    expect(added.filePath).toBe(NEXT_PLACE);
    expect(await rowsAfter(added)).toEqual(shown(added.taskId));
    expect(await doneRows()).toEqual(before);
  });

  it('keeps a copy of the deleted note, with its taskId, off the lists', async () => {
    await box.write(PLACE, note(A));
    await box.write('TaskChute/Task/議事録を書く（写し）.md', note(A));
    await box.delete(A, DAY, true);

    const added = await add();

    expect(await rowsAfter(added)).toEqual(shown(added.taskId));
  });

  it('does not start the new task by a timer the deleted one left', async () => {
    await box.write(PLACE, note(A));
    await box.delete(A, DAY, true);
    await box.writeJson(TIMERS, [{ date: DAY, taskTitle: NAME, taskPath: PLACE, taskId: A, instanceId: ROW, startTime: at(DAY, '11:00:00').toISOString(), slotKey: '8:00-12:00' }]);

    const added = await add();

    expect(await listed()).toContain(`idle ${added.taskId}`);
    expect((await listed()).filter(row => row.startsWith('running'))).toEqual([]);
  });

  it.each([['NFD', 'NFC'], ['NFC', 'NFD']])('a mark in %s, a name in %s', async (ofMark, ofName) => {
    const name = 'が';
    const path = `TaskChute/Task/${name.normalize(ofMark)}.md`;
    await box.write(path, note(A));
    await box.delete(A, DAY, true);

    const added = await add(HOWS.add, name.normalize(ofName));

    await expectAt(added, `TaskChute/Task/${name.normalize(ofName)} (1).md`);
    expect(await rowsAfter(added)).toEqual(shown(added.taskId));
  });

  it('in the task folder of the settings', async () => {
    const place = `Work/${PLACE}`;
    await box.writeJson('.obsidian/plugins/taskchute-plus/data.json', { locationMode: 'specifiedFolder', specifiedFolder: 'Work' });
    await box.write(`Work/${STATE}`, await box.readText(STATE));
    await box.write(place, note(A));
    await box.delete(A, DAY, true);

    const added = await add();

    await expectAt(added, `Work/${NEXT_PLACE}`);
    expect(await listed()).toContain(`idle ${added.taskId}`);
    expect(await pluginBoard(box, DAY, 'Work/')).toEqual([`idle ${added.taskId}`]);
  });

  it('goes by the marks as they are after the prompt was read from stdin', async () => {
    await box.write(PLACE, note(A));

    const added = await add({ json: true, date: DAY, ai: true, host: 'claude', promptFile: '-' }, NAME, async () => {
      await box.delete(A, DAY, true);
      return 'やること';
    });

    await expectAt(added, NEXT_PLACE);
    // tco start leaves an AI task to Obsidian.
    expect(await rowsAfter(added)).toEqual({ ...shown(added.taskId), canStart: false });
  });

  it.each<[string, Hidden | string]>([
    ['the path itself, as an older plugin wrote it', PLACE],
    ['the id of the row there', { path: ELSEWHERE, instanceId: ROW, hiddenAt: PAST }],
  ])('a hide of %s', async (_name, hidden) => {
    await editDay(day => {
      day.hiddenRoutines = [hidden];
    });

    const added = await add();

    await expectAt(added, NEXT_PLACE);
    expect(await rowsAfter(added)).toEqual(shown(added.taskId));
  });

  it('writes the note alone where the place has no mark, one no longer in force, or one on another row', async () => {
    await editDay(day => {
      day.deletedInstances = [
        { path: PLACE, deletionType: 'permanent', deletedAt: PAST, restoredAt: PAST + 1, taskId: A },
        { path: PLACE, deletionType: 'temporary', instanceId: `${A}_${DAY}_dup-1`, deletedAt: PAST, taskId: A },
        { path: NEXT_PLACE, deletionType: 'permanent', deletedAt: PAST },
      ];
      day.hiddenRoutines = [{ path: PLACE, instanceId: null, hiddenAt: PAST, restoredAt: PAST + 1 }, { path: PLACE, instanceId: ROW.replace('_base', '_other'), hiddenAt: PAST }];
    });
    const before = await box.files();

    const added = await add();

    const after = await box.files();
    await expectAt(added, PLACE);
    after.delete(`vault/${PLACE}`);
    expect(after).toEqual(before);
    expect(await rowsAfter(added)).toEqual(shown(added.taskId));
  });
});
