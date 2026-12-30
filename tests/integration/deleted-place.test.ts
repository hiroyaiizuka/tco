import { chmod, rename } from 'node:fs/promises';
import { addCommand } from '../../src/commands/add';
import { VaultService } from '../../src/services/VaultService';
import { ExecutionSandbox, LOG, at, type CommandRun } from './execution-sandbox';
import { pluginBoard } from './plugin-board';

// LEV-711: the plugin gives a note's row that has not run an id made of its place, `<path>_<date>_base`, and hides a row
// by a deletion's id alone. So a deletion stays on the place: whose note is there now makes no difference to the board.

const DAY = '2026-02-26';
const NEXT = '2026-02-27';
const NOW = at(DAY, '12:00:00');
const STATE = `${LOG}/2026-02-state.json`;
const SNAPSHOT = `${LOG}/2026-02-tasks.json`;
const NAME = '議事録を書く';
const PLACE = `TaskChute/Task/${NAME}.md`;
const ELSEWHERE = 'TaskChute/Task/議事録（旧）.md';
const ROW = `${PLACE}_${DAY}_base`;
/** A name in NFD on the disk. The plugin holds and writes it in NFC. */
const NFD = 'TaskChute/Task/か\u3099.md';
const A = 'tc-task-before-1';
const B = 'tc-task-now-1';

interface Mark { instanceId?: string; deletionType?: string; deletedAt?: number; timestamp?: number; restoredAt?: number; path?: string; taskId?: string }
interface Hidden { path: string; instanceId: string | null; hiddenAt?: number; restoredAt?: number }
interface Day { deletedInstances: Mark[]; hiddenRoutines: Hidden[]; [key: string]: unknown }
interface Run { instanceId?: string; taskId?: string; taskPath?: string; [key: string]: unknown }

describe('a deletion on the place of a note (LEV-711)', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(async () => {
    await chmod(box.path(LOG), 0o755);
    await box.tearDown();
  });

  const note = (taskId: string, date = DAY, more: string[] = []): string =>
    ['---', `taskId: ${taskId}`, `target_date: "${date}"`, ...more, 'tags:', '  - task', '---', '', '# note', ''].join('\n');
  const run = (taskId: string | undefined, over: Partial<Run> = {}): Run => ({
    taskTitle: NAME, taskPath: PLACE, taskId, instanceId: ROW, slotKey: '8:00-12:00',
    startTime: '09:00:00', stopTime: '09:10:00', durationSec: 600, ...over,
  });
  const writeRuns = (...runs: Run[]) => box.writeJson(SNAPSHOT, { taskExecutions: { [DAY]: runs }, dailySummary: {} });
  const readDay = async (): Promise<Day> => (await box.readJson<{ days: Record<string, Day> }>(STATE)).days[DAY];
  async function editDay(edit: (day: Day) => void): Promise<void> {
    const state = await box.readJson<{ days: Record<string, Day> }>(STATE);
    edit(state.days[DAY]);
    await box.writeJson(STATE, state);
  }
  const markOf = (taskId?: string, over: Partial<Mark> = {}): Mark =>
    ({ path: PLACE, instanceId: ROW, deletionType: 'temporary', deletedAt: 5, ...(taskId ? { taskId } : {}), ...over });
  const writeMarks = (...marks: Mark[]) => editDay(day => {
    day.deletedInstances = marks;
  });

  async function add(): Promise<string> {
    await addCommand(await box.services(), NAME, { json: true, date: DAY });
    return (JSON.parse(jest.mocked(console.log).mock.calls.at(-1)?.[0] as string) as { taskId: string }).taskId;
  }
  const listed = async (): Promise<string[]> => (await box.list(DAY)).map(row => `${row.state as string} ${row.taskId as string}`);

  const board = (): Promise<string[]> => pluginBoard(box, DAY);
  const bothLists = async (): Promise<string[]> => [...await listed(), ...await board()];
  /** The marks of a row as the plugin merges two devices' (mergeDeletedInstances): the latest of each time, and of a tie the first's taskId. */
  const merge = () => editDay(day => {
    const byId = new Map<string, Mark>();
    for (const mark of day.deletedInstances) {
      const other = byId.get(mark.instanceId ?? '');
      const latestOf = (one: Mark) => Math.max(one.deletedAt ?? 0, one.restoredAt ?? 0);
      byId.set(mark.instanceId ?? '', !other
        ? mark
        : {
            ...(latestOf(mark) > latestOf(other) ? mark : other),
            deletedAt: Math.max(mark.deletedAt ?? 0, other.deletedAt ?? 0),
            restoredAt: Math.max(mark.restoredAt ?? 0, other.restoredAt ?? 0) || undefined,
          });
    }
    day.deletedInstances = [...byId.values()];
  });

  const ROUTINE = ['isRoutine: true', 'routine_type: "daily"', 'routine_interval: 1', 'routine_start: "2026-01-01"'];
  const COMMANDS: Record<string, () => Promise<{ taskId: string; ok: boolean }>> = {
    add: async () => ({ taskId: await add(), ok: true }),
    move: async () => {
      await box.write(PLACE, note(B, NEXT));
      return { taskId: B, ok: (await box.move(B, NEXT, DAY, NOW)).body.success === true };
    },
    restore: async () => {
      await box.write(PLACE, note(B));
      return { taskId: B, ok: (await box.restore(B, NOW, DAY)).body.success === true };
    },
  };
  const OWNERS: Record<string, string | undefined> = { 'the same task': B, 'another task': A, 'no taskId': undefined };

  it.each(['2', '22'])('restores only the routine that owns the board row ending in _base%s', async suffix => {
    await box.write(PLACE, note(B, DAY, ROUTINE));
    const instanceId = ROW + suffix;
    const other = [markOf(A, { instanceId: instanceId + '2' }), markOf(undefined, { instanceId: instanceId + '22', path: ELSEWHERE })];
    await editDay(day => {
      day.deletedInstances = [markOf(B, { instanceId }), ...other];
      day.hiddenRoutines.push({ path: PLACE, instanceId: null, hiddenAt: 5 });
    });

    expect((await box.restore(B, NOW)).body.restored).toEqual({ deletedInstances: 1, hiddenRoutines: 1 });
    expect((await readDay()).deletedInstances.slice(1)).toEqual(other);
    expect(await listed()).toContain(`idle ${B}`);
  });

  it('move lifts a _base2 deletion without a taskId by path and keeps the finished row done', async () => {
    await box.write(PLACE, note(B, NEXT));
    const instanceId = ROW + '2';
    const other = markOf(A, { instanceId: ROW + '22' });
    await writeMarks(markOf(undefined, { instanceId }), other);
    await writeRuns(run(B, { instanceId }));

    expect((await box.move(B, NEXT, DAY, NOW)).body.success).toBe(true);
    expect((await listed()).filter(row => row.endsWith(B))).toEqual([`done ${B}`]);
    expect((await readDay()).deletedInstances[1]).toEqual(other);
  });

  describe.each(Object.keys(COMMANDS))('tco %s', command => {
    // The task tco add makes has no mark and no run yet. A deletion marks no row another task ran under (below), so there is no own mark on one.
    const cases = Object.keys(OWNERS).flatMap(owner => ['no', 'its own', 'another task\'s'].map(ran => [owner, ran] as const))
      .filter(([owner, ran]) => (command === 'add' ? owner !== 'the same task' && ran !== 'its own' : !(owner === 'the same task' && ran === 'another task\'s')));

    it.each(cases)('with a mark of %s and %s run with the id: no deleted row of another task comes back', async (owner, ran) => {
      await writeMarks(markOf(OWNERS[owner]), ...(ran === 'another task\'s' ? [markOf(A, { instanceId: `${A}::${DAY}` })] : []));
      if (ran !== 'no') await writeRuns(run(ran === 'its own' ? B : A));

      const { taskId, ok } = await COMMANDS[command]();

      expect(ok).toBe(true);
      expect((await bothLists()).filter(row => row.endsWith(A))).toEqual([]);
      const state = ran === 'its own' ? 'done' : 'idle';
      // tco add takes the next name (LEV-742). Where another task's run is, the board has no row for a note there, marked or not.
      const isElsewhere = command === 'add';
      expect((await board()).filter(row => row.endsWith(taskId))).toEqual(ran === 'another task\'s' && !isElsewhere ? [] : [`${state} ${taskId}`]);
      // tco's list reads a mark without a taskId as the note's own.
      const isOnList = isElsewhere || !(owner === 'no taskId' && ran === 'another task\'s');
      expect((await listed()).filter(row => row.endsWith(taskId))).toEqual(isOnList ? [`${state} ${taskId}`] : []);
    });
  });

  it('tco add leaves the mark while the log cannot be read, for the deleted run would be back with it', async () => {
    await writeMarks(markOf(A), markOf(A, { instanceId: `${A}::${DAY}` }));
    await box.write(SNAPSHOT, '{"taskExecutions":');
    const before = await box.readText(STATE);

    const taskId = await add();

    expect(await box.readText(STATE)).toBe(before);
    await writeRuns(run(A));
    expect((await bothLists()).filter(row => row.endsWith(A))).toEqual([]);
    expect(await listed()).toContain(`idle ${taskId}`);
  });

  it('a move that fails leaves the mark as it was', async () => {
    await writeMarks(markOf(A));
    await box.write(PLACE, note(B, NEXT));
    const before = (await readDay()).deletedInstances;
    jest.spyOn(VaultService.prototype, 'writeFileIfUnchanged').mockRejectedValue(new Error('disk full'));

    expect((await box.move(B, NEXT, DAY, NOW)).body).toMatchObject({ success: false, error: expect.stringContaining('disk full') as string });

    expect((await readDay()).deletedInstances).toEqual(before);
  });

  describe('deleting the note now at the place of another task\'s run', () => {
    const rowsOf = async (taskId: string) => ({
      listed: (await listed()).filter(row => row.endsWith(taskId)), board: (await board()).filter(row => row.endsWith(taskId)),
    });
    // Renamed with the board closed, the run keeps its path; with it open, the plugin writes the new one and leaves the id (renameTaskPath).
    const ranThere = async (more: string[] = [], over: Partial<Run> = {}) => {
      await box.write(ELSEWHERE, note(A));
      await box.write(PLACE, note(B, DAY, more));
      await writeRuns(run(A, over));
    };

    it('leaves that run on both lists, and restore brings back that note alone', async () => {
      await ranThere();
      const [before, log] = [await rowsOf(A), await box.readText(SNAPSHOT)];
      // The renamed note has a row to do again as well: its run is at the old place.
      expect(before).toEqual({ listed: [`done ${A}`, `idle ${A}`], board: [`done ${A}`, `idle ${A}`] });

      expect((await box.delete(B, DAY)).body.success).toBe(true);
      expect(await rowsOf(B)).toEqual({ listed: [], board: [] });
      expect(await rowsOf(A)).toEqual(before);

      expect((await box.restore(B, NOW, DAY)).body).toMatchObject({ success: true, restored: { deletedInstances: 1 } });
      // The board has no row for a note where another task's run is shown.
      expect(await rowsOf(B)).toEqual({ listed: [`idle ${B}`], board: [] });
      expect(await rowsOf(A)).toEqual(before);
      expect(await box.readText(SNAPSHOT)).toBe(log);
    });

    it('refuses while the board shows both under the one id, and --permanent, as it says, takes the note alone', async () => {
      await ranThere([], { taskPath: ELSEWHERE });
      const [before, log, files] = [await rowsOf(A), await box.readText(SNAPSHOT), await box.files()];
      expect(before).toEqual({ listed: [`done ${A}`], board: [`done ${A}`] });
      expect(await rowsOf(B)).toEqual({ listed: [`idle ${B}`], board: [`idle ${B}`] });

      const answer = await box.delete(B, DAY);

      expect(answer).toMatchObject({ exitCode: 1, body: { success: false, code: 'conflict' } });
      expect(answer.body.error).toContain(`"tco delete ${B} --date ${DAY} --permanent"`);
      expect(answer.body.error).toContain('trash');
      expect(await box.files()).toEqual(files);

      expect((await box.delete(B, DAY, true)).body.success).toBe(true);
      expect(await rowsOf(B)).toEqual({ listed: [], board: [] });
      expect(await rowsOf(A)).toEqual(before);
      expect(await box.readText(SNAPSHOT)).toBe(log);
      expect(box.exists(PLACE)).toBe(false);
      expect(box.exists(ELSEWHERE)).toBe(true);
    });

    it('takes a routine off by its place, and leaves that run on both lists', async () => {
      await ranThere(ROUTINE, { taskPath: ELSEWHERE });
      const before = await rowsOf(A);

      expect((await box.delete(B, DAY)).body.success).toBe(true);

      expect(await rowsOf(B)).toEqual({ listed: [], board: [] });
      expect(await rowsOf(A)).toEqual(before);
    });

    it('takes a note whose name is NFD on the disk off, where the run is shown at its place', async () => {
      const nfd = 'TaskChute/Task/か\u3099.md';
      await box.write(nfd, note(B));
      await writeRuns(run(A, { taskPath: nfd.normalize('NFC'), instanceId: `${nfd.normalize('NFC')}_${DAY}_base` }));
      const before = await rowsOf(A);

      expect((await box.delete(B, DAY)).body.success).toBe(true);

      expect(await rowsOf(B)).toEqual({ listed: [], board: [] });
      expect(await rowsOf(A)).toEqual(before);
    });

    it.each<[string, Partial<Run>, string]>([
      ['with no path either', { taskPath: '' }, 'ambiguous'],
      ['at a path no note is at', { taskPath: 'TaskChute/Task/gone.md', taskTitle: '週報' }, 'conflict'],
    ])('refuses a run with the id and no taskId, %s, that may be of either task', async (_name, over, code) => {
      await box.write(ELSEWHERE, note(A, DAY, [`title: ${over.taskTitle ?? NAME}`]));
      await box.write(PLACE, note(B, DAY, [`title: ${over.taskTitle ?? NAME}`]));
      await writeRuns(run(undefined, over));
      const files = await box.files();

      expect(await box.delete(B, DAY)).toMatchObject({ exitCode: 1, body: { success: false, code } });

      expect(await box.files()).toEqual(files);
    });

    it.each(['restore', 'move'])('and %s of that note leaves a run deleted before deleted, also once the plugin merged the marks', async back => {
      await box.write(PLACE, note(A));
      await writeRuns(run(A));
      await box.delete(A, DAY);
      const taskId = B;
      await box.write(PLACE, note(B));
      await box.delete(B, DAY);
      await merge();

      if (back === 'restore') {
        await box.restore(taskId, NOW, DAY);
      } else {
        await box.move(taskId, DAY, NEXT, NOW);
        await box.move(taskId, NEXT, DAY, NOW);
      }

      expect((await bothLists()).filter(row => row.endsWith(A))).toEqual([]);
      expect(await listed()).toContain(`idle ${taskId}`);
    });
  });

  describe('deleting a note whose run is logged without a taskId, as an older plugin did', () => {
    const PLACES: Array<[string, string]> = [['NFC', NFD.normalize('NFC')], ['NFD', NFD]];
    const KINDS: Array<[string, string[]]> = [['one-off task', []], ['routine', ROUTINE]];
    // The run has the title the note had then.
    const RECORDS: Array<[string, (place: string) => Partial<Run>]> = [
      ['with its path', place => ({ taskPath: place })],
      ['with no path', () => ({ taskPath: undefined })],
    ];
    const cases = KINDS.flatMap(([kind, more]) => PLACES.flatMap(([form, path]) => RECORDS.map(([record, over]) =>
      [`a ${kind}, its name ${form} on the disk, a run ${record}`, more, path, over] as const)));
    const rowsNow = async () => {
      const ours = (rows: string[]) => rows.filter(row => row.endsWith(B) || !row.includes('tc-task-'));
      return { listed: ours(await listed()), board: ours(await board()) };
    };

    it.each(cases)('%s: every row goes, and comes back', async (_name, more, path, over) => {
      const place = path.normalize('NFC');
      await box.write(path, note(B, DAY, [...more, 'title: 今の名前']));
      await writeRuns(run(undefined, { taskTitle: '前の名前', instanceId: `${place}_${DAY}_base`, ...over(place) }));
      const [before, log] = [await rowsNow(), await box.readText(SNAPSHOT)];
      expect(before.board).toEqual(['done undefined']);

      expect((await box.delete(B, DAY)).body).toMatchObject({ success: true });
      expect(await rowsNow()).toEqual({ listed: [], board: [] });

      expect((await box.restore(B, NOW, DAY)).body).toMatchObject({ success: true, restored: { deletedInstances: 1 } });
      expect(await rowsNow()).toEqual(before);
      expect(await box.readText(SNAPSHOT)).toBe(log);
    });

    it('goes by the place before the title, which is the name of another note', async () => {
      const place = NFD.normalize('NFC');
      await box.write(NFD, note(B));
      await box.write(ELSEWHERE, note(A, NEXT));
      await writeRuns(run(undefined, { taskTitle: '議事録（旧）', taskPath: place, instanceId: `${place}_${DAY}_base` }));
      const doneRows = async () => (await bothLists()).filter(row => row.startsWith('done'));
      const before = await doneRows();
      expect(before).toHaveLength(2);

      expect((await box.delete(B, DAY)).body.success).toBe(true);
      expect(await doneRows()).toEqual([]);

      expect((await box.restore(B, NOW, DAY)).body.success).toBe(true);
      expect(await doneRows()).toEqual(before);
    });
  });

  it('restoring a note whose name is NFD on the disk lifts the hide of its place, written in NFC', async () => {
    const path = NFD.normalize('NFC');
    await box.write(ELSEWHERE, note(A, NEXT));
    await box.write(NFD, note(B));
    await editDay(day => {
      day.deletedInstances = [markOf(A, { path, instanceId: `${path}_${DAY}_base` })];
      day.hiddenRoutines = [{ path, instanceId: null, hiddenAt: 5 }];
    });
    expect((await board()).filter(row => row.endsWith(B))).toEqual([]);

    expect((await box.restore(B, NOW, DAY)).body.success).toBe(true);

    expect((await board()).filter(row => row.endsWith(B))).toEqual([`idle ${B}`]);
  });

  it.each<[string, string, string[]]>([
    // Renamed with the board open, the plugin writes the new path in the mark and the hide too, and leaves the id.
    ['renamed since with the board open', ELSEWHERE, []],
    ['renamed since with the board closed', PLACE, [`idle ${A}`]],
  ])('restoring the note now at the place of a deleted routine, %s, brings no row of the routine back', async (_name, path, renamed) => {
    await box.write(ELSEWHERE, note(A, DAY, ROUTINE));
    await box.write(PLACE, note(B));
    await editDay(day => {
      day.deletedInstances = [markOf(A, { path })];
      day.hiddenRoutines = [{ path, instanceId: null, hiddenAt: 5 }];
    });
    const rowsOf = async (taskId: string) => (await board()).filter(row => row.endsWith(taskId));
    expect(await rowsOf(A)).toEqual(renamed);
    expect(await rowsOf(B)).toEqual([]);

    expect((await box.restore(B, NOW, DAY)).body.success).toBe(true);

    expect(await rowsOf(A)).toEqual(renamed);
    expect(await rowsOf(B)).toEqual([`idle ${B}`]);
  });

  it('restores a note deleted after a device whose clock is ahead freed the place, once the plugin merged the marks', async () => {
    await writeMarks(markOf(A, { restoredAt: Date.now() + 3_600_000 }));
    const taskId = await add();
    await box.delete(taskId, DAY);
    await merge();
    expect((await bothLists()).filter(row => row.endsWith(taskId))).toEqual([]);

    await box.restore(taskId, NOW, DAY);

    expect((await bothLists()).filter(row => row.endsWith(taskId))).toEqual([`idle ${taskId}`, `idle ${taskId}`]);
  });

  // The routine's hide is of the path, so it would hide a note there too.
  it('tco add at the place of a deleted routine, renamed since: the new task is on both lists, and the routine\'s rows are as they were', async () => {
    await box.write(PLACE, note(A, DAY, ROUTINE));
    await box.delete(A, DAY);
    await rename(box.path(PLACE), box.path(ELSEWHERE));
    const routineRows = async () => ({ listed: (await listed()).filter(row => row.endsWith(A)), board: (await board()).filter(row => row.endsWith(A)) });
    const before = await routineRows();

    const taskId = await add();

    expect((await bothLists()).filter(row => row.endsWith(taskId))).toEqual([`idle ${taskId}`, `idle ${taskId}`]);
    expect(await routineRows()).toEqual(before);
  });

  // tco move lifts the hide of the path, which kept any note there off the board (LEV-752).
  it('a note moved to the place of a deleted routine, renamed since, is on both lists, and the routine\'s rows are as they were', async () => {
    await box.write(PLACE, note(A, DAY, ROUTINE));
    await box.delete(A, DAY);
    await rename(box.path(PLACE), box.path(ELSEWHERE));
    await box.write(PLACE, note(B, NEXT));
    const rowsOf = async (taskId: string) => ({ listed: (await listed()).filter(row => row.endsWith(taskId)), board: (await board()).filter(row => row.endsWith(taskId)) });
    const before = await rowsOf(A);

    expect((await box.move(B, NEXT, DAY, NOW)).body.success).toBe(true);
    expect(await rowsOf(B)).toEqual({ listed: [`idle ${B}`], board: [`idle ${B}`] });
    expect(await rowsOf(A)).toEqual(before);
  });

  describe('tco ai schedule and the scheduledAiTasks of tco today', () => {
    const AI = ['scheduled_time: "15:00"', 'ai_task: true', 'ai_task_host: claude'];
    const scheduled = async (): Promise<unknown[]> => ((await box.today(NOW)).body.scheduledAiTasks as Array<{ taskId: string; state: string }>)
      .filter(({ taskId }) => taskId === B).map(({ state }) => state);

    it.each<[string, Mark[], boolean]>([
      ['no mark', [], true],
      ['a mark of the same task', [markOf(B)], false],
      ['a mark of another task', [markOf(A)], false],
      ['a mark without a taskId', [markOf()], false],
      ['a mark no longer in force', [markOf(A, { restoredAt: 6 })], true],
      ['a mark on another row', [markOf(A, { instanceId: `${A}::${DAY}` })], true],
    ])('with %s: both say the same of whether the plugin starts the task', async (_name, marks, starts) => {
      await box.write(PLACE, note(B, DAY, AI));
      await writeMarks(...marks);

      const before = await box.files();
      expect(await scheduled()).toEqual(starts ? ['idle'] : []);
      const answer: CommandRun = await box.aiSchedule(B, NOW, '16:00');

      expect(answer).toMatchObject(starts ? { body: { success: true } } : { exitCode: 1, body: { success: false, code: 'conflict' } });
      if (starts) return;
      expect(await box.files()).toEqual(before);
      expect(answer.body.error).toContain(`tco restore ${B}`);
      await box.restore(B, NOW, DAY);
      expect((await box.aiSchedule(B, NOW, '16:00')).body.success).toBe(true);
    });

    it.each(['another task', undefined])('with a mark whose taskId is of %s on a run of another task: it says to start it in Obsidian, for restore does not lift that one', async owner => {
      await box.write(PLACE, note(B, DAY, AI));
      await writeMarks(markOf(owner && A));
      await writeRuns(run(A));
      const before = await box.files();

      const answer = await box.aiSchedule(B, NOW, '16:00');

      expect(answer).toMatchObject({ exitCode: 1, body: { success: false, code: 'conflict' } });
      expect(answer.body.error).toContain('Start it in Obsidian');
      expect(answer.body.error).not.toContain('tco restore');
      expect(await scheduled()).toEqual([]);
      expect(await box.files()).toEqual(before);
      expect((await box.restore(B, NOW, DAY)).body).toMatchObject({ restored: { deletedInstances: 0 } });
    });

    it('go on showing one that has started, whatever is on its place', async () => {
      await box.write(PLACE, note(B, DAY, AI));
      await writeMarks(markOf(A));
      await writeRuns(run(B, { instanceId: `${B}::${DAY}` }));

      expect(await scheduled()).toEqual(['done']);
    });
  });

  it('refuses a run that may be a duplicate\'s while the folder of the months cannot be listed, saying what to do next', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    await box.write(PLACE, note(B));
    await writeRuns(run(B, { instanceId: `${PLACE}_${DAY}_1772064900000_def456` }));
    const before = await box.readText(STATE);
    await chmod(box.path(LOG), 0o311);

    const answer = await box.delete(B, DAY);

    await chmod(box.path(LOG), 0o755);
    expect(answer.body.error).toContain('wait for the sync to finish');
    expect(await box.readText(STATE)).toBe(before);
  });
});
