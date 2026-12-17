import { editCommand } from '../../src/commands/edit';
import { todayCommand } from '../../src/commands/today';
import type { TodayOverview } from '../../src/services/TodayService';
import { ExecutionSandbox, LOG, at, type CommandRun } from './execution-sandbox';

// LEV-584: a finished run is of the task its taskId, or else its path, gives; never of another task of the same name.

const DAY = '2026-03-10';
const NOW = at(DAY, '20:00');
const A = 'tc-task-aaaa-1';
const B = 'tc-task-bbbb-1';
const T = (path: string): string => `TaskChute/Task/${path}`;

interface Note { path: string; id?: string; title?: string; fields?: string[]; date?: string; tagged?: boolean }
type Entry = Record<string, unknown>;

/** Two tasks of one name, the ways it comes about. */
const PAIRS: Array<{ how: string; name: string; notes: [Note, Note] }> = [
  { how: 'one file name in two folders', name: 'Mtg', notes: [{ path: 'aaa/Mtg.md', id: A }, { path: 'zzz/Mtg.md', id: B }] },
  { how: 'one title on two file names', name: 'Same', notes: [{ path: 'A.md', id: A, title: 'Same' }, { path: 'B.md', id: B, title: 'Same' }] },
  { how: 'a file name and the same with a number', name: '定例', notes: [{ path: '定例.md', id: A }, { path: '定例 (1).md', id: B, title: '定例' }] },
];

describe('finished runs of tasks that share a name (LEV-584)', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
    await box.writeTcorc({ deviceId: 'tc-dev-tco-test' });
  });
  afterEach(() => box.tearDown());

  const put = ({ path, id, title, fields = [], date = DAY, tagged = true }: Note): Promise<void> => box.write(T(path), [
    '---', ...(id ? [`taskId: ${id}`] : []), ...(title ? [`title: ${title}`] : []), `target_date: '${date}'`, ...fields,
    ...(tagged ? ['tags:', '  - task'] : []), '---', '', 'body', '',
  ].join('\n'));
  const run = (hour: string, title: string, { id, path, instanceId = id ? `${id}::${DAY}` : `run-${hour}` }: {
    id?: string; path?: string; instanceId?: string | null;
  }): Entry => ({
    taskTitle: title, ...(path ? { taskPath: T(path) } : {}), ...(id ? { taskId: id } : {}), ...(instanceId ? { instanceId } : {}),
    startTime: `${hour}:00:00`, stopTime: `${hour}:30:00`, isCompleted: true, executionComment: `comment ${hour}`, recordedAt: `${DAY}T00:00:00.000Z`,
  });
  const putRuns = (...runs: Entry[]): Promise<void> => box.writeJson(`${LOG}/2026-03-tasks.json`, { taskExecutions: { [DAY]: runs } });
  const putDay = (day: Record<string, unknown>): Promise<void> =>
    box.writeJson(`${LOG}/2026-03-state.json`, { days: { [DAY]: day }, metadata: { version: '1.0' } });

  let fixtureRows: Set<unknown>;
  beforeEach(async () => {
    fixtureRows = new Set((await box.list(DAY)).map(row => row.filePath));
  });
  const rows = async (): Promise<unknown[][]> => (await box.list(DAY)).filter(row => !fixtureRows.has(row.filePath))
    .map(row => [row.taskId ?? null, String(row.filePath).replace(T(''), ''), row.state]);
  /** The comment of each run in the log, by the hour it started. */
  const logged = async (): Promise<Record<string, unknown>> => {
    const { executions } = (await box.log(DAY, NOW)).body as { executions: Array<{ startTime: string; executionComment: unknown }> };
    return Object.fromEntries(executions.map(entry => [entry.startTime.slice(0, 2), entry.executionComment]));
  };
  /** Runs a command that must refuse: what it said, after the check that no file changed. */
  const refusal = async (command: () => Promise<CommandRun>): Promise<{ code: unknown; candidates: unknown; error: string }> => {
    const before = await box.files();
    const { exitCode, body } = await command();
    expect(exitCode).toBe(1);
    expect(await box.files()).toEqual(before);
    return { code: body.code, candidates: body.candidates, error: body.error as string };
  };
  const code = async (command: () => Promise<CommandRun>): Promise<unknown> => (await refusal(command)).code;

  describe.each(PAIRS)('$how', ({ name, notes }) => {
    const [first, second] = notes;

    it.each<[what: string, entry: () => Entry, listed: 'second' | 'logged']>([
      ['its taskId and path', () => run('10', name, { id: B, path: second.path }), 'second'],
      ['only its path', () => run('10', name, { path: second.path }), 'second'],
      // The list shows it under the note only when the file has the name: as before, and as the plugin.
      ['only its taskId', () => run('10', name, { id: B }), name === 'Mtg' ? 'second' : 'logged'],
      ['its taskId and the path the note had before', () => run('10', name, { id: B, path: 'before/Mtg.md' }), name === 'Mtg' ? 'second' : 'logged'],
    ])('gives the second task the run logged with %s, and the first task nothing', async (_what, entry, listed) => {
      await put(first);
      await put(second);
      await putRuns(entry());

      const list = await rows();
      expect(list).toContainEqual([A, first.path, 'idle']);
      expect(list.filter(row => row[2] === 'done')).toEqual([
        [B, listed === 'second' ? second.path : (entry().taskPath as string | undefined)?.slice(T('').length) ?? `${name}.md`, 'done'],
      ]);

      expect(await code(() => box.review(A, NOW, { comment: 'NEW' }))).toBe('not_found');
      expect((await box.reset(A, NOW)).body).toMatchObject({ success: true, was: 'idle', resetInstances: [] });
      expect(await logged()).toEqual({ 10: 'comment 10' });

      expect((await box.review(B, NOW, { comment: 'NEW' })).body).toMatchObject({ success: true, taskId: B });
      expect(await logged()).toEqual({ 10: 'NEW' });
      expect((await box.start(A, NOW)).body).toMatchObject({ success: true, taskId: A, alreadyRunning: false });
      expect((await box.reset(B, NOW)).body).toMatchObject({ success: true, was: 'done' });
      expect(await logged()).toEqual({});
    });

    it('reviews and resets each of two finished tasks by itself', async () => {
      await put(first);
      await put(second);
      await putRuns(run('09', name, { id: A, path: first.path }), run('10', name, { id: B, path: second.path }));

      expect(await rows()).toEqual(expect.arrayContaining([[A, first.path, 'done'], [B, second.path, 'done']]));
      expect(await rows()).toHaveLength(2);
      await box.review(A, NOW, { comment: 'NEW' });
      expect(await logged()).toEqual({ '09': 'NEW', '10': 'comment 10' });
      expect(await code(() => box.start(A, NOW))).toBe('conflict');
      expect(await code(() => box.start(B, NOW))).toBe('conflict');
      await box.reset(A, NOW);
      expect(await logged()).toEqual({ 10: 'comment 10' });
    });

    it.each<[what: string, entry: () => Entry]>([
      ['without a taskId or a path', () => run('10', name, {})],
      ['without a taskId, a path or an instanceId', () => run('10', name, { instanceId: null })],
      ['without a taskId, at a path no note has any more', () => run('10', name, { path: 'gone/Mtg.md' })],
      ['without a taskId or a path, by the plugin, whose instanceId holds the path', () =>
        run('10', name, { instanceId: `${T(second.path)}_${DAY}_1700000000000_abc` })],
    ])('refuses both tasks the run logged %s, and no other task', async (_what, entry) => {
      await put(first);
      await put(second);
      await put({ path: 'other.md', id: 'tc-task-other-1' });
      await putRuns(entry(), run('11', 'other', { id: 'tc-task-other-1', path: 'other.md' }));

      const doneRows = (await rows()).filter(row => row[2] === 'done');
      expect(doneRows).toHaveLength(2);
      for (const id of [A, B]) {
        for (const command of [
          () => box.review(id, NOW, { comment: 'NEW' }), () => box.reset(id, NOW), () => box.start(id, NOW),
        ]) {
          const { code: refusedWith, candidates, error } = await refusal(command);
          expect(refusedWith).toBe('ambiguous');
          expect(candidates).toHaveLength(2);
          expect(candidates).toEqual(expect.arrayContaining(notes.map(note => ({ taskId: note.id, title: name, filePath: T(note.path) }))));
          for (const note of notes) expect(error).toContain(`"${name}" (${note.id}, ${T(note.path)}, planned for ${DAY})`);
        }
      }
      expect((await box.review('tc-task-other-1', NOW, { comment: 'NEW' })).body).toMatchObject({ success: true });
      expect((await box.reset('tc-task-other-1', NOW)).body).toMatchObject({ success: true, was: 'done' });
      expect((await box.start('tc-task-other-1', NOW)).body).toMatchObject({ success: true });
    });

    it('goes by the name, as before, when one note has it', async () => {
      await put(first);
      await putRuns(run('10', first.path.replace(/^.*\/|\.md$/g, ''), {}));

      expect(await rows()).toEqual([[A, first.path, 'done']]);
      expect((await box.review(A, NOW, { comment: 'NEW' })).body).toMatchObject({ success: true });
      expect(await logged()).toEqual({ 10: 'NEW' });
    });
  });

  describe('when no note is left, or another task has the place', () => {
    it.each<[what: string, entry: Entry, row: unknown[]]>([
      ['its taskId and path', run('10', 'Mtg', { id: B, path: 'zzz/Mtg.md' }), [B, 'zzz/Mtg.md', 'done']],
      ['only its taskId', run('10', 'Mtg', { id: B }), [B, 'Mtg.md', 'done']],
      ['only its path', run('10', 'Mtg', { path: 'zzz/Mtg.md' }), [null, 'zzz/Mtg.md', 'done']],
      ['only its name', run('10', 'Mtg', {}), [null, 'Mtg.md', 'done']],
    ])('lists the run of a deleted task logged with %s', async (_what, entry, row) => {
      await putRuns(entry);

      expect(await rows()).toEqual([row]);
    });

    it('keeps the runs of two deleted tasks of one name apart', async () => {
      await putRuns(run('09', 'Mtg', { id: A, path: 'aaa/Mtg.md' }), run('10', 'Mtg', { id: B, path: 'zzz/Mtg.md' }));

      expect(await rows()).toEqual([[A, 'aaa/Mtg.md', 'done'], [B, 'zzz/Mtg.md', 'done']]);
      await box.reset(B, NOW);
      expect(await logged()).toEqual({ '09': 'comment 09' });
    });

    it('leaves a new task the place, the idle row and the project note of the deleted one to itself', async () => {
      await box.write('TaskChute/Project/P.md', '# P\n');
      await put({ path: 'Mtg.md', id: A, fields: ['project: "[[P]]"', 'external_source: gcal', 'external_id: ev-1'] });
      await putRuns(run('10', 'Mtg', { id: B, path: 'Mtg.md' }));
      const projectNote = await box.readText('TaskChute/Project/P.md');

      expect(await rows()).toEqual(expect.arrayContaining([[B, 'Mtg.md', 'done'], [A, 'Mtg.md', 'idle']]));
      const listed = (await box.list(DAY)).filter(row => row.filePath === T('Mtg.md'));
      expect(listed.map(row => [row.taskId, row.externalId, row.project ?? null])).toEqual(expect.arrayContaining([[B, null, null], [A, 'ev-1', '[[P]]']]));
      expect(((await box.show(A, NOW, DAY)).body.instances as Entry[]).map(row => row.state)).toEqual(['idle']);

      expect((await box.review(B, NOW, { comment: 'NEW' })).body).toMatchObject({ success: true, taskId: B });
      expect(await box.readText('TaskChute/Project/P.md')).toBe(projectNote);
      expect((await box.start(A, NOW)).body).toMatchObject({ success: true, alreadyRunning: false });
    });

    it('goes by the taskId of a renamed note whose old place a new task took', async () => {
      await put({ path: 'old.md', id: A });
      await put({ path: 'new.md', id: B });
      await putRuns(run('10', 'old', { id: B, path: 'old.md' }));

      expect(await code(() => box.review(A, NOW, { comment: 'NEW' }))).toBe('not_found');
      expect((await box.review(B, NOW, { comment: 'NEW' })).body).toMatchObject({ success: true, taskId: B });
      expect((await box.show(B, NOW, DAY)).body.instances).toMatchObject([{ state: 'done' }, { state: 'idle' }]);
    });
  });

  describe('what else goes by the rows', () => {
    const twoFolders = async (second: Partial<Note> = {}, first: Partial<Note> = {}): Promise<void> => {
      await put({ path: 'aaa/Mtg.md', id: A, ...first });
      await put({ path: 'zzz/Mtg.md', id: B, ...second });
    };
    const AI = ['ai_task: true', 'ai_task_host: claude', 'scheduled_time: "09:00"'];

    it('shows on the done row the marker and the project of its own task', async () => {
      await twoFolders({ fields: ['external_source: gcal', 'external_id: ev-zzz', 'project: Z'] }, { fields: ['external_source: gcal', 'external_id: ev-aaa'] });
      await putRuns(run('10', 'Mtg', { id: B, path: 'zzz/Mtg.md' }));

      const done = (await box.list(DAY)).find(row => row.state === 'done');
      expect(done).toMatchObject({ taskId: B, externalId: 'ev-zzz', project: 'Z' });
    });

    it('keeps a deletion, a duplicate and a run that names an instance with their task', async () => {
      await twoFolders();
      const duplicate = { instanceId: 'dup-b', originalPath: T('zzz/Mtg.md'), originalTaskId: B, slotKey: 'none', timestamp: 1, createdMillis: 1 };
      await putDay({
        duplicatedInstances: [duplicate],
        deletedInstances: [{ path: T('aaa/Mtg.md'), taskId: A, deletionType: 'permanent', deletedAt: 1 }],
      });
      await putRuns(run('10', 'Mtg', { id: B, path: 'zzz/Mtg.md' }), run('11', 'Mtg', { id: B, path: 'zzz/Mtg.md', instanceId: 'dup-b' }));

      expect((await box.list(DAY)).filter(row => row.name === 'Mtg').map(row => [row.taskId, row.state, row.isDuplicate]))
        .toEqual([[B, 'done', false], [B, 'done', true]]);
      expect((await box.reset(B, NOW)).body).toMatchObject({ resetInstances: [{ instanceId: `${B}::${DAY}` }] });
      expect(await logged()).toEqual({ 11: 'comment 11' });
    });

    it('starts a duplicate under its own task, renamed since, and not under the new task at its place', async () => {
      await put({ path: 'Mtg.md', id: A });
      await putDay({ duplicatedInstances: [{ instanceId: 'dup-b', originalPath: T('Mtg.md'), originalTaskId: B, slotKey: 'none', timestamp: 1, createdMillis: 1 }] });
      expect(await code(() => box.start(B, NOW, undefined, 'dup-b'))).toBe('not_found');

      await put({ path: 'moved.md', id: B });
      expect((await box.start(B, NOW, undefined, 'dup-b')).body).toMatchObject({ success: true, taskId: B });
      expect(await box.readJson(`${LOG}/running-task.json`)).toMatchObject([{ taskId: B, taskPath: T('moved.md'), instanceId: 'dup-b' }]);
    });

    it('keeps a duplicate of a deleted task from the new task at its place', async () => {
      await put({ path: 'Mtg.md', id: A });
      await putDay({ duplicatedInstances: [{ instanceId: 'dup-b', originalPath: T('Mtg.md'), originalTaskId: B, slotKey: 'none', timestamp: 1, createdMillis: 1 }] });

      expect((await box.list(DAY)).filter(row => row.name === 'Mtg').map(row => [row.taskId, row.instanceId]))
        .toEqual([[A, `${A}::${DAY}`], [B, 'dup-b']]);
    });

    it('leaves a duplicate of a task on its day when the new task at its place is moved', async () => {
      await put({ path: 'Mtg.md', id: A });
      const entry = { originalPath: T('Mtg.md'), slotKey: 'none', timestamp: 1, createdMillis: 1 };
      await putDay({ duplicatedInstances: [
        { ...entry, instanceId: 'dup-a', originalTaskId: A }, { ...entry, instanceId: 'dup-b', originalTaskId: B }, { ...entry, instanceId: 'dup-old' },
      ] });

      expect((await box.move(A, DAY, '2026-03-11', NOW)).body).toMatchObject({ success: true });

      const { days } = await box.readJson<{ days: Record<string, { duplicatedInstances: Entry[] }> }>(`${LOG}/2026-03-state.json`);
      const left = (day: string): unknown[] => days[day].duplicatedInstances.map(one => one.instanceId);
      expect([left(DAY), left('2026-03-11')]).toEqual([['dup-b'], ['dup-a', 'dup-old']]);
    });

    it('takes --instance for a run that is known to be of the task, and not for the other', async () => {
      await twoFolders();
      await putRuns(run('09', 'Mtg', { id: A, path: 'aaa/Mtg.md' }), run('10', 'Mtg', {}));

      expect(await code(() => box.review(A, NOW, { comment: 'NEW' }))).toBe('ambiguous');
      expect(await code(() => box.review(A, NOW, { comment: 'NEW', instance: 'run-10' }))).toBe('ambiguous');
      expect(await code(() => box.reset(A, NOW, { instance: 'run-10' }))).toBe('ambiguous');
      expect((await box.review(A, NOW, { comment: 'NEW', instance: `${A}::${DAY}` })).body).toMatchObject({ success: true });
      expect(await logged()).toEqual({ '09': 'NEW', '10': 'comment 10' });
      expect((await box.reset(A, NOW, { instance: `${A}::${DAY}` })).body).toMatchObject({ success: true });
      expect(await logged()).toEqual({ 10: 'comment 10' });
    });

    it('starts the duplicate it tells to make when the task itself may be done', async () => {
      await twoFolders();
      await putRuns(run('10', 'Mtg', {}));
      expect((await refusal(() => box.start(B, NOW))).error).toContain(`tco duplicate ${B}`);

      const { instanceId } = (await box.duplicate(B, NOW)).body;
      expect((await refusal(() => box.start(B, NOW))).error).toContain(`Start the duplicate waiting there: tco start ${B} --instance ${String(instanceId)}`);

      expect((await box.start(B, NOW, undefined, instanceId as string)).body).toMatchObject({ success: true, taskId: B, instanceId });
    });

    it('refuses a start from a past day when today has a run that may be the task\'s', async () => {
      await twoFolders({ date: '2026-03-09' }, { date: '2026-03-09' });
      await putRuns(run('10', 'Mtg', {}));

      for (const id of [A, B]) {
        const { code: refusedWith, error } = await refusal(() => box.start(id, NOW, '2026-03-09'));
        expect([refusedWith, error]).toEqual(['ambiguous', expect.stringContaining(`  tco move ${id} --from 2026-03-09 --date ${DAY}\n  tco duplicate ${id}\n`)]);
      }

      expect((await box.move(B, '2026-03-09', DAY, NOW)).body).toMatchObject({ success: true });
      const { instanceId } = (await box.duplicate(B, NOW)).body;
      expect((await box.start(B, NOW, undefined, instanceId as string)).body).toMatchObject({ success: true, taskId: B, instanceId });
    });

    it('tells how to start a task from a past day with a run that may be its', async () => {
      await twoFolders({ date: '2026-03-09' }, { date: '2026-03-09' });
      const entry = { ...run('10', 'Mtg', {}), recordedAt: '2026-03-09T00:00:00.000Z' };
      await box.writeJson(`${LOG}/2026-03-tasks.json`, { taskExecutions: { '2026-03-09': [entry] } });

      const { code: refusedWith, error } = await refusal(() => box.start(B, NOW, '2026-03-09'));
      expect([refusedWith, error]).toEqual(['ambiguous', expect.stringContaining(`  tco move ${B} --from 2026-03-09 --date ${DAY}\n  tco start ${B}`)]);

      expect((await box.move(B, '2026-03-09', DAY, NOW)).body).toMatchObject({ success: true });
      expect((await box.start(B, NOW)).body).toMatchObject({ success: true, taskId: B });
    });

    it('says that a task is on another day, and not that a run of this one may be its', async () => {
      await twoFolders({ date: '2026-03-09' });
      await putRuns(run('10', 'Mtg', {}));

      const { code: refusedWith, error } = await refusal(() => box.start(B, NOW));
      expect([refusedWith, error]).toEqual(['conflict', expect.stringContaining('Pass --date with the day it is listed on.')]);
    });

    it('says that a task is running, and not that another run may be its', async () => {
      await twoFolders();
      await putRuns(run('10', 'Mtg', {}));
      await box.writeJson(`${LOG}/running-task.json`, [{
        date: DAY, taskTitle: 'Mtg', taskPath: T('zzz/Mtg.md'), startTime: `${DAY}T19:00:00.000`, instanceId: 'timer-b', isRoutine: false,
      }]);

      const { code: refusedWith, error } = await refusal(() => box.start(B, NOW));
      expect([refusedWith, error]).toEqual(['conflict', expect.stringContaining('is already running')]);
    });

    it('names a task with two notes once', async () => {
      await twoFolders();
      await put({ path: '000.md', id: A, title: 'Mtg' });
      await putRuns(run('10', 'Mtg', {}));

      const { candidates } = await refusal(() => box.reset(B, NOW));
      expect((candidates as Entry[]).map(one => one.taskId).sort()).toEqual([A, B]);
    });

    it('refuses for a task that is on the day when the run is shown under one that is not', async () => {
      await twoFolders();
      await putDay({ deletedInstances: [{ path: T('aaa/Mtg.md'), deletionType: 'permanent', deletedAt: 1 }] });
      await putRuns(run('10', 'Mtg', {}));

      expect(await rows()).toEqual([[B, 'zzz/Mtg.md', 'idle']]);
      for (const command of [() => box.start(B, NOW), () => box.reset(B, NOW), () => box.review(B, NOW, { comment: 'NEW' })]) {
        expect(await code(command)).toBe('ambiguous');
      }
    });

    it('lets a run that is taken off the day stop neither task', async () => {
      await twoFolders();
      await putDay({ deletedInstances: [{ instanceId: 'run-10', deletionType: 'temporary', deletedAt: 1 }] });
      await putRuns(run('10', 'Mtg', {}));

      expect((await box.start(B, NOW)).body).toMatchObject({ success: true, taskId: B });
    });

    it('duplicates a finished task under its own note, never under another task at its old place', async () => {
      await put({ path: 'Mtg.md', id: A });
      await putRuns(run('10', 'Mtg', { id: B, path: 'Mtg.md' }));
      expect(await code(() => box.duplicate(B, NOW))).toBe('not_found');

      await put({ path: 'moved.md', id: B, date: '2026-03-01' });
      const { instanceId, title } = (await box.duplicate(B, NOW)).body;
      expect(title).toBe('moved');

      const { days } = await box.readJson<{ days: Record<string, { duplicatedInstances: unknown[] }> }>(`${LOG}/2026-03-state.json`);
      expect(days[DAY].duplicatedInstances).toMatchObject([{ instanceId, originalPath: T('moved.md'), originalTaskId: B }]);
    });

    describe('with one note left, when the log has a run of another task of the name', () => {
      const ofB = run('09', 'Mtg', { id: B, path: 'zzz/Mtg.md' });
      const commands = (id: string, instance?: string): Array<() => Promise<CommandRun>> => [
        () => box.reset(id, NOW, { instance }), () => box.review(id, NOW, { comment: 'NEW', instance }),
      ];
      beforeEach(() => put({ path: 'aaa/Mtg.md', id: A, fields: AI }));

      it.each<[what: string, entry: Entry]>([
        ['without a taskId or a path', run('10', 'Mtg', {})],
        ['without a taskId, at a path no note has any more', run('10', 'Mtg', { path: 'gone/Mtg.md' })],
      ])('refuses for a run logged %s, naming the task that has no note only in the error', async (_what, entry) => {
        await putRuns(ofB, entry);

        expect(await rows()).toEqual([[A, 'aaa/Mtg.md', 'done'], [B, 'zzz/Mtg.md', 'done']]);
        for (const command of [...commands(A), ...commands(A, 'run-10'), () => box.start(A, NOW, undefined, undefined, true), () => box.aiSchedule(A, NOW, '21:00')]) {
          const { code: refusedWith, candidates, error } = await refusal(command);
          expect([refusedWith, candidates]).toEqual(['ambiguous', [{ taskId: A, title: 'Mtg', filePath: T('aaa/Mtg.md') }]]);
          expect(error).toContain(`"Mtg" (${A}, ${T('aaa/Mtg.md')}, planned for ${DAY}), "Mtg" (${B}, ${T('zzz/Mtg.md')}, tco finds no note of it)`);
        }
      });

      it('refuses too when the other task has a note of another name now', async () => {
        await put({ path: 'renamed.md', id: B });
        await putRuns(ofB, run('10', 'Mtg', {}));

        const { code: refusedWith, candidates } = await refusal(() => box.reset(A, NOW));
        expect([refusedWith, candidates]).toEqual(['ambiguous', [
          { taskId: A, title: 'Mtg', filePath: T('aaa/Mtg.md') }, { taskId: B, title: 'renamed', filePath: T('renamed.md') },
        ]]);
      });

      it.each([[A, '11'], [B, '09']])('takes --instance for the run logged with the taskId %s', async (id, hour) => {
        await putRuns(ofB, run('10', 'Mtg', {}), run('11', 'Mtg', { id: A, path: 'aaa/Mtg.md' }));

        expect((await box.review(id, NOW, { comment: 'NEW', instance: `${id}::${DAY}` })).body).toMatchObject({ success: true });
        expect(await logged()).toEqual({ '09': 'comment 09', '10': 'comment 10', '11': 'comment 11', [hour]: 'NEW' });
        expect((await box.reset(id, NOW, { instance: `${id}::${DAY}` })).body).toMatchObject({ success: true, was: 'done' });
        expect(Object.keys(await logged()).sort()).toEqual(['09', '10', '11'].filter(one => one !== hour));
      });

      it('goes by the name, as before, when the log has no other taskId', async () => {
        await putRuns(run('10', 'Mtg', {}), run('11', 'Mtg', { id: A, path: 'aaa/Mtg.md' }));

        expect((await box.review(A, NOW, { comment: 'NEW', instance: 'run-10' })).body).toMatchObject({ success: true });
        expect((await box.reset(A, NOW, { instance: 'run-10' })).body).toMatchObject({ success: true, was: 'done' });
        expect(await logged()).toEqual({ 11: 'comment 11' });
      });
    });

    it('names a note without a taskId in the error, and leaves it out of the candidates', async () => {
      await twoFolders({ id: undefined });
      await putRuns(run('10', 'Mtg', {}));

      const { candidates, error } = await refusal(() => box.reset(A, NOW));
      expect(candidates).toEqual([{ taskId: A, title: 'Mtg', filePath: T('aaa/Mtg.md') }]);
      expect(error).toContain(`"Mtg" (no taskId, ${T('zzz/Mtg.md')}, planned for ${DAY})`);
      expect(error).toContain('do not take the one left there');
    });

    it('schedules an AI task by its own runs', async () => {
      await twoFolders({ fields: AI }, { fields: AI });
      await putRuns(run('10', 'Mtg', { id: B, path: 'zzz/Mtg.md' }));
      const { scheduledAiTasks } = (await box.today(NOW)).body as unknown as TodayOverview;

      expect(scheduledAiTasks.filter(task => task.name === 'Mtg').map(task => [task.taskId, task.state])).toEqual([[A, 'idle'], [B, 'done']]);
      expect(await code(() => box.aiSchedule(B, NOW, '21:00'))).toBe('conflict');
      expect((await box.aiSchedule(A, NOW, '21:00')).body).toMatchObject({ success: true, taskId: A });

      await putRuns(run('10', 'Mtg', {}));
      expect(await code(() => box.aiSchedule(A, NOW, '21:30'))).toBe('ambiguous');
      expect(await code(() => box.aiSchedule(B, NOW, '21:30'))).toBe('ambiguous');
    });

    it.each([
      ['a deleted task', undefined, 'Mtg.md'],
      ['a task moved to another folder since', 'zzz/Mtg.md', 'Mtg.md'],
      ['a deleted task, logged without its path,', undefined, undefined],
    ])('does not schedule an AI task, nor say that it will run, where %s ran today: the plugin goes by the place', async (_what, moved, loggedPath) => {
      if (moved) await put({ path: moved, id: B });
      await put({ path: 'Mtg.md', id: A, fields: AI });
      await putRuns(run('10', 'Mtg', { id: B, path: loggedPath }));
      const { code: refusedWith, error } = await refusal(() => box.aiSchedule(A, NOW, '21:00'));
      expect([refusedWith, error]).toEqual(['conflict', expect.stringContaining('Another task ran today at the path Mtg has now')]);
      await put({ path: 'Mtg.md', id: A, fields: AI });
      const today = await box.text(services => todayCommand(services, { json: true }, NOW));
      expect((JSON.parse(today.stdout) as TodayOverview).scheduledAiTasks).toContainEqual(expect.objectContaining({ taskId: A, state: 'idle' }));
      expect(today.stderr).toContain(`another task ran today at the path Mtg has now (${T('Mtg.md')})`);

      await put({ path: 'Mtg.md', id: A, fields: ['scheduled_time: "21:00"'] });
      const { stdout } = await box.text(services => editCommand(services, A, { json: true, ai: true, host: 'claude' }, () => Promise.resolve(''), NOW));
      const { success, warning } = JSON.parse(stdout) as Entry;
      expect(success).toBe(true);
      expect(warning ?? '').not.toContain('will start the AI run');
    });

    it('does not schedule an AI task where a task moved since ran today, whose run is off the list by its new place only', async () => {
      await put({ path: 'Mtg.md', id: A, fields: AI });
      await put({ path: 'zzz/Mtg.md', id: B });
      await putDay({ hiddenRoutines: [{ path: T('zzz/Mtg.md'), instanceId: null, hiddenAt: 1 }] });
      await putRuns(run('10', 'Mtg', { id: B, path: 'Mtg.md' }));

      expect(await code(() => box.aiSchedule(A, NOW, '21:00'))).toBe('conflict');

      await putDay({ hiddenRoutines: [{ path: T('Mtg.md'), instanceId: `${B}::${DAY}`, hiddenAt: 1 }] });
      expect((await box.aiSchedule(A, NOW, '21:00')).body).toMatchObject({ success: true, taskId: A });
    });

    it('schedules an AI task, as before, when the run that does not show under it is its own', async () => {
      await put({ path: 'A.md', id: A, title: 'Same', fields: AI });
      await putRuns(run('09', 'Same', {}), run('10', 'Same', { path: 'A.md' }));
      expect(await rows()).toContainEqual([A, 'A.md', 'idle']);

      expect((await box.text(services => todayCommand(services, { json: true }, NOW))).stderr).toBe('');
      expect((await box.aiSchedule(A, NOW, '21:00')).body).toMatchObject({ success: true, taskId: A });
    });

    it('gives the run to the task, not to a file of its name that is no task', async () => {
      await put({ path: 'zzz/Mtg.md', id: B });
      await box.write(T('aaa/Mtg.md'), '# Notes of a meeting\n');
      await putRuns(run('10', 'Mtg', { id: B, path: 'zzz/Mtg.md' }));

      expect(await rows()).toEqual([[B, 'zzz/Mtg.md', 'done']]);
    });

    it('keeps a deleted task apart from a note without a taskId at another path, both finished', async () => {
      await put({ path: 'A.md', title: 'Same' });
      await putRuns(
        run('09', 'Same', { id: B, path: 'B.md' }),
        run('10', 'Same', { path: 'A.md', instanceId: `${T('A.md')}_${DAY}_1` }),
      );

      expect(await rows()).toEqual([[B, 'B.md', 'done'], [null, 'A.md', 'done']]);
      expect((await box.review(B, NOW, { comment: 'NEW' })).body).toMatchObject({ success: true, taskId: B, instanceId: `${B}::${DAY}` });
      expect(await logged()).toEqual({ '09': 'NEW', '10': 'comment 10' });

      await putDay({ deletedInstances: [{ path: T('B.md'), taskId: B, instanceId: `${B}::${DAY}`, deletionType: 'temporary', deletedAt: 1 }] });
      expect(await code(() => box.reset(B, NOW))).toBe('conflict');
      expect(await logged()).toEqual({ '09': 'NEW', '10': 'comment 10' });
    });

    it('keeps a deleted task apart from an idle note without a taskId in another folder', async () => {
      await put({ path: 'aaa/Mtg.md' });
      await putRuns(run('09', 'Mtg', { id: B, path: 'zzz/Mtg.md' }));

      expect(await rows()).toEqual([[B, 'zzz/Mtg.md', 'done'], [null, 'aaa/Mtg.md', 'idle']]);
      expect((await box.review(B, NOW, { comment: 'NEW' })).body).toMatchObject({ success: true, taskId: B });
      expect((await box.reset(B, NOW)).body).toMatchObject({ success: true, was: 'done' });
      expect(await logged()).toEqual({});
    });

    it('keeps the taskId of a deleted task when a non-task file shares its name', async () => {
      await box.write(T('aaa/Mtg.md'), '# Notes of a meeting\n');
      await putRuns(run('09', 'Mtg', { id: B, path: 'zzz/Mtg.md' }));

      expect(await rows()).toEqual([[B, 'zzz/Mtg.md', 'done']]);
      expect((await box.review(B, NOW, { comment: 'NEW' })).body).toMatchObject({ success: true, taskId: B });
      expect((await box.reset(B, NOW)).body).toMatchObject({ success: true, was: 'done' });
      expect(await logged()).toEqual({});
    });

    it('leaves a non-task file out of the ambiguous error candidates', async () => {
      await box.write(T('aaa/Mtg.md'), '# Notes of a meeting\n');
      await put({ path: 'bbb/Mtg.md', id: B });
      await put({ path: 'ccc/Mtg.md', id: 'tc-task-cccc-1' });
      await putRuns(run('10', 'Mtg', {}));

      const { code: refusedWith, error, candidates } = await refusal(() => box.reset(B, NOW));
      expect(refusedWith).toBe('ambiguous');
      expect(error).not.toContain('aaa/Mtg.md');
      expect(error).not.toContain('no taskId');
      expect((candidates as Entry[]).map(one => one.taskId).sort()).toEqual([B, 'tc-task-cccc-1']);
    });

    it('refuses when no note has the name now, even if an undecided run attaches via instanceId path', async () => {
      const C = 'tc-task-cccc-1';
      await put({ path: 'A.md', id: A, title: 'New Title' });
      await putRuns(
        run('08', 'Mtg', { id: B, path: 'B.md' }),
        run('09', 'Mtg', { id: C, path: 'C.md' }),
        run('10', 'Mtg', { instanceId: `${T('A.md')}_${DAY}_1700000000000_abc` }),
      );

      expect(await code(() => box.review(A, NOW, { comment: 'NEW' }))).toBe('ambiguous');
      expect(await code(() => box.reset(A, NOW))).toBe('ambiguous');
      expect(await logged()).toEqual({ '08': 'comment 08', '09': 'comment 09', '10': 'comment 10' });
    });

    it('refuses when both tasks were renamed after running and a name-only run remains', async () => {
      const C = 'tc-task-cccc-1';
      await put({ path: 'Mtg-B.md', id: B });
      await put({ path: 'Mtg-C.md', id: C });
      await putRuns(
        run('08', 'Mtg', { id: B, path: 'aaa/Mtg.md', instanceId: 'run-08' }),
        run('09', 'Mtg', { id: C, path: 'zzz/Mtg.md', instanceId: 'run-09' }),
        run('10', 'Mtg', {}),
      );

      expect(await code(() => box.review(B, NOW, { comment: 'NEW' }))).toBe('ambiguous');
      expect(await code(() => box.reset(B, NOW))).toBe('ambiguous');
      expect(await code(() => box.start(B, NOW))).toBe('ambiguous');
      expect((await box.review(B, NOW, { comment: 'NEW', instance: 'run-08' })).body).toMatchObject({ success: true });
      expect((await box.reset(B, NOW, { instance: 'run-08' })).body).toMatchObject({ success: true, was: 'done' });
    });

    it('treats a note without a taskId at the run path as the same task, not an undecided second task', async () => {
      await put({ path: 'Mtg.md' });
      await putRuns(
        run('09', 'Mtg', { id: A, path: 'Mtg.md' }),
        run('10', 'Mtg', {}),
      );

      expect(await rows()).toEqual([[null, 'Mtg.md', 'done'], [null, 'Mtg.md', 'done']]);
      expect(await code(() => box.review(A, NOW, { comment: 'NEW' }))).toBe('not_found');
    });

    it('groups NFC and NFD titles in the log together when deciding undecided runs', async () => {
      await put({ path: 'aaa/が.md', id: A });
      await putRuns(
        run('09', 'か\u3099', { id: B, path: 'zzz/が.md' }),
        run('10', 'が', {}),
      );

      expect(await code(() => box.review(A, NOW, { comment: 'NEW' }))).toBe('ambiguous');
      expect(await code(() => box.reset(A, NOW))).toBe('ambiguous');
      expect(await logged()).toEqual({ '09': 'comment 09', '10': 'comment 10' });
    });

    it('refuses both a retitled note shown via instanceId path and an idle same-name note', async () => {
      await put({ path: 'A.md', id: A, title: 'Afternoon Mtg' });
      await put({ path: 'zzz/Mtg.md', id: B });
      await putRuns(run('10', 'Mtg', { instanceId: `${T('A.md')}_${DAY}_1700000000000_abc` }));

      expect(await rows()).toEqual(expect.arrayContaining([[A, 'A.md', 'done'], [B, 'zzz/Mtg.md', 'idle']]));
      expect(await rows()).toHaveLength(2);
      for (const id of [A, B]) {
        for (const command of [() => box.review(id, NOW, { comment: 'NEW' }), () => box.reset(id, NOW), () => box.start(id, NOW)]) {
          expect(await code(command)).toBe('ambiguous');
        }
      }
      expect(await logged()).toEqual({ 10: 'comment 10' });
    });

    it.each<[what: string, bNote: Note | undefined, bInstance: string]>([
      ['deleted', undefined, `${B}::${DAY}`],
      ['renamed', { path: 'Mtg-B.md', id: B }, 'run-08'],
    ])('refuses a retitled note shown via instanceId path and one %s task of the old name', async (_what, bNote, bInstance) => {
      await put({ path: 'A.md', id: A, title: 'New Title' });
      if (bNote) await put(bNote);
      await putRuns(
        run('08', 'Mtg', { id: B, path: 'B.md', instanceId: bInstance }),
        run('10', 'Mtg', { instanceId: `${T('A.md')}_${DAY}_1700000000000_abc` }),
        run('11', 'Mtg', {}),
      );

      for (const command of [
        () => box.review(B, NOW, { comment: 'NEW' }), () => box.reset(B, NOW),
        () => box.review(A, NOW, { comment: 'NEW' }), () => box.reset(A, NOW), () => box.start(A, NOW),
        () => box.review(A, NOW, { comment: 'NEW', instance: 'run-11' }),
        () => box.review(B, NOW, { comment: 'NEW', instance: 'run-11' }),
      ]) {
        expect(await code(command)).toBe('ambiguous');
      }
      expect(await logged()).toEqual({ '08': 'comment 08', '10': 'comment 10', '11': 'comment 11' });

      expect((await box.review(B, NOW, { comment: 'NEW', instance: bInstance })).body).toMatchObject({ success: true, taskId: B });
      expect(await logged()).toEqual({ '08': 'NEW', '10': 'comment 10', '11': 'comment 11' });
      expect((await box.reset(B, NOW, { instance: bInstance })).body).toMatchObject({ success: true, was: 'done' });
      expect(await logged()).toEqual({ 10: 'comment 10', 11: 'comment 11' });
    });
  });
});
