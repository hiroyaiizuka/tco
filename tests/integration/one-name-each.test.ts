import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { listCommand } from '../../src/commands/list';
import { showCommand } from '../../src/commands/show';
import { todayCommand } from '../../src/commands/today';
import { ExecutionSandbox, LOG, at, type CommandRun } from './execution-sandbox';

// LEV-584: what tco of b8a5d06 (before runs were told apart by their task) prints and writes when no two tasks share a
// name. `TCO_WRITE_GOLDEN=1 npx jest <this file>` writes golden/one-name-each.json; run it on that commit only.

const GOLDEN = join(__dirname, 'golden', 'one-name-each.json');
const STATE = 'vault/TaskChute/Log/2026-03-state.json';
const DAY = '2026-03-10';
const YESTERDAY = '2026-03-09';
const NOW = at(DAY, '20:00');
const DEVICE = 'tc-dev-tco-test';
const T = (path: string): string => `TaskChute/Task/${path}`;

/** Tasks b8a5d06 started under the instanceId of a run logged that day, which the stop then replaced (LEV-702). */
const STARTED_OVER_A_RUN = ['renamed', 'moved-titled', 'moved-between', 'id-only-titled', 'name-only-mixed'];

/** Keep the b8a5d06 answers and edits. Only its exact month notifications, STARTED_OVER_A_RUN and the deletion of the running task (LEV-736) changed. */
function expectedResults(): Record<string, unknown> {
  const golden = JSON.parse(readFileSync(GOLDEN, 'utf-8')) as Record<string, { written?: [string, unknown][] }>;
  const counts = { review: 0, reset: 0, start: 0 };
  for (const [name, result] of Object.entries(golden)) {
    const command = name.split(' ')[0];
    if (command !== 'review' && command !== 'reset' && command !== 'start') continue;
    for (const entry of result.written ?? []) {
      const [path, lines] = entry;
      if (path !== STATE || !Array.isArray(lines) || lines.length !== 2) continue;
      if (lines[0] !== '"version": "1.0",' || lines[1] !== '"lastUpdated": "-"') continue;
      entry[1] = { append: '\n' };
      counts[command]++;
    }
  }
  expect(counts).toEqual({ review: 18, reset: 16, start: 7 });
  expect(Object.keys(golden)).toHaveLength(236);
  for (const key of STARTED_OVER_A_RUN) {
    const id = `tc-task-${key}`;
    expect(golden[`start ${key}`]).toMatchObject({ exit: 0, body: { instanceId: `${id}::${DAY}` } });
    golden[`start ${key}`] = JSON.parse(JSON.stringify(golden['start kept']).replaceAll('tc-task-kept', id)) as { written: [] };
  }
  expect(golden['delete title:running']).toMatchObject({ exit: 0, gone: ['vault/TaskChute/Task/running.md'] });
  golden['delete title:running'] = {
    exit: 1, body: { success: false, code: 'conflict', error: expect.stringContaining('Task tc-task-running is running on 2026-03-10') as string }, written: [], gone: [],
  } as { written: [] };
  return golden;
}

interface Run { path?: string | null; title?: string; id?: string | null; day?: string; hour: string; instanceId?: string | null; more?: Record<string, unknown> }
interface Task { key: string; path?: string; title?: string; fields?: string[]; noId?: boolean; runs: Run[] }

/** Each task has names of its own; `path` is where its note is now, none when the note is gone. */
const TASKS: Task[] = [
  { key: 'kept', path: 'kept.md', runs: [{ path: 'kept.md', title: 'kept', hour: '01' }] },
  { key: 'titled', path: 'titled-file.md', title: 'Titled', runs: [{ path: 'titled-file.md', title: 'Titled', hour: '01' }] },
  { key: 'twice', path: 'twice.md', runs: [
    { path: 'twice.md', title: 'twice', hour: '01' }, { path: 'twice.md', title: 'twice', hour: '02', instanceId: 'twice-second' },
  ] },
  { key: 'open', path: 'open.md', runs: [] },
  { key: 'yesterday', path: 'yesterday.md', runs: [{ path: 'yesterday.md', title: 'yesterday', hour: '05', day: YESTERDAY }] },
  { key: 'renamed', path: 'renamed-new.md', runs: [{ path: 'renamed-old.md', title: 'renamed-old', hour: '02' }] },
  { key: 'renamed-yesterday', path: 'ry-new.md', runs: [{ path: 'ry-old.md', title: 'ry-old', hour: '02', day: YESTERDAY }] },
  { key: 'moved', path: 'to/moved.md', runs: [{ path: 'from/moved.md', title: 'moved', hour: '02' }] },
  { key: 'moved-titled', path: 'to/moved-file.md', title: 'Moved titled', runs: [{ path: 'from/moved-file.md', title: 'Moved titled', hour: '02' }] },
  { key: 'moved-between', path: 'to/between.md', title: 'Between', runs: [
    { path: 'from/between.md', title: 'Between', hour: '02' },
    { path: 'to/between.md', title: 'Between', hour: '03', instanceId: 'between-second' },
  ] },
  { key: 'retitled', path: 'retitled.md', title: 'New title', runs: [
    { path: 'retitled.md', title: 'Old title', hour: '03' },
    { path: 'retitled.md', title: 'New title', hour: '04', instanceId: 'retitled-second' },
  ] },
  { key: 'deleted', runs: [{ path: 'deleted.md', title: 'deleted', hour: '03' }] },
  { key: 'deleted-mixed', runs: [
    { path: 'deleted-mixed.md', title: 'deleted-mixed', id: null, hour: '03', instanceId: 'dm-first' },
    { path: 'deleted-mixed.md', title: 'deleted-mixed', hour: '04' },
  ] },
  { key: 'id-only', path: 'id-only.md', runs: [{ path: null, title: 'id-only', hour: '04' }] },
  { key: 'id-only-titled', path: 'id-only-file.md', title: 'Id only', runs: [{ path: null, title: 'Id only', hour: '04' }] },
  { key: 'path-only', path: 'path-only.md', runs: [{ path: 'path-only.md', title: 'path-only', id: null, hour: '05', instanceId: 'path-only-run' }] },
  { key: 'name-only', path: 'name-only.md', runs: [{ path: null, title: 'name-only', id: null, hour: '05', instanceId: 'name-only-run' }] },
  { key: 'name-only-no-instance', path: 'bare.md', runs: [{ path: null, title: 'bare', id: null, hour: '05', instanceId: null }] },
  { key: 'name-only-titled', path: 'name-only-file.md', title: 'Name only', runs: [
    { path: null, title: 'Name only', id: null, hour: '05', instanceId: 'name-only-titled-run' },
  ] },
  { key: 'name-only-mixed', path: 'nom-file.md', title: 'Nom', runs: [
    { path: null, title: 'Nom', id: null, hour: '05', instanceId: 'nom-first' }, { path: 'nom-file.md', title: 'Nom', hour: '06' },
  ] },
  { key: 'gone-path-by-name', path: 'now/gone-path.md', runs: [
    { path: 'then/gone-path.md', title: 'gone-path', id: null, hour: '06', instanceId: 'gone-path-run' },
  ] },
  { key: 'gone-path-no-note', runs: [{ path: 'nowhere.md', title: 'nowhere', id: null, hour: '06', instanceId: 'nowhere-run' }] },
  { key: 'note-without-id', path: 'plain-note.md', noId: true, runs: [{ path: 'plain-note.md', title: 'plain-note', hour: '06' }] },
  { key: 'note-without-id-id-only', path: 'no-id.md', noId: true, runs: [{ path: null, title: 'no-id', id: null, hour: '06', instanceId: 'no-id-run' }] },
  { key: 'note-without-id-titled', path: 'no-id-file.md', title: 'No id', noId: true, runs: [{ path: null, title: 'No id', id: null, hour: '06', instanceId: 'no-id-titled-run' }] },
  { key: 'note-without-id-moved', path: 'to/no-id-moved.md', noId: true, runs: [{ path: 'from/no-id-moved.md', title: 'no-id-moved', id: null, hour: '06', instanceId: 'no-id-moved-run' }] },
  { key: 'routine', path: 'routine.md', fields: ['isRoutine: true', 'routine_type: daily', 'scheduled_time: "07:00"'], runs: [
    { path: 'routine.md', title: 'routine', hour: '07' }, { path: 'routine.md', title: 'routine', hour: '07', day: YESTERDAY },
  ] },
  { key: 'marked', path: 'marked.md', fields: ['external_source: gcal', 'external_id: ev-1'], runs: [{ path: 'marked.md', title: 'marked', hour: '08' }] },
  { key: 'duplicated', path: 'duplicated.md', runs: [
    { path: 'duplicated.md', title: 'duplicated', hour: '08' },
    { path: 'duplicated.md', title: 'duplicated', hour: '09', instanceId: 'duplicated-dup-done' },
  ] },
  { key: 'hidden-run', path: 'hidden-run.md', runs: [{ path: 'hidden-run.md', title: 'hidden-run', hour: '09' }] },
  { key: 'running', path: 'running.md', runs: [] },
  { key: 'ai', path: 'ai.md', fields: ['ai_task: true', 'ai_task_host: claude', 'scheduled_time: "09:00"'], runs: [{ path: 'ai.md', title: 'ai', hour: '09' }] },
];

/** Ids and moments a run makes up (of the clock, or of the time zone the test runs in), in JSON text or in JSON inside it. */
const withoutMadeUp = (json: string): string => json
  .replaceAll(/(entryId\\*": ?\\*")[^"\\]*/g, (_all, key: string) => `${key}-`)
  .replaceAll(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, '-')
  .replaceAll(/(At\\*": ?)\d{13}/g, (_all, key: string) => `${key}0`);

const idOf = (key: string): string => `tc-task-${key}`;
const unique = (values: Array<string | undefined>): string[] => [...new Set(values.filter(value => value !== undefined))];

describe('a vault where no two tasks share a name (LEV-584)', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
    await box.writeTcorc({ deviceId: DEVICE });
    const days: Record<string, unknown[]> = {};
    for (const { key, path, title, fields = [], noId, runs } of TASKS) {
      if (path) {
        await box.write(T(path), [
          '---', ...(noId ? [] : [`taskId: ${idOf(key)}`]), ...(title ? [`title: ${title}`] : []),
          ...(fields.includes('isRoutine: true') ? [] : [`target_date: '${key.includes('yesterday') ? YESTERDAY : DAY}'`]),
          ...fields, 'tags:', '  - task', '---', '', 'body', '',
        ].join('\n'));
      }
      for (const { path: ranAt, title: ranAs, id, day = DAY, hour, instanceId } of runs) {
        (days[day] ??= []).push({
          taskTitle: ranAs,
          ...(ranAt === null ? {} : { taskPath: T(ranAt!) }),
          ...(id === null ? {} : { taskId: idOf(key) }),
          ...(instanceId === null ? {} : { instanceId: instanceId ?? `${idOf(key)}::${day}` }),
          startTime: `${hour}:00:00`, stopTime: `${hour}:20:00`, isCompleted: true, executionComment: `${key} ${hour}`,
          recordedAt: `${day}T00:00:00.000Z`,
        });
      }
    }
    await box.writeJson(`${LOG}/2026-03-tasks.json`, { taskExecutions: days });
    await box.writeJson(`${LOG}/2026-03-state.json`, {
      days: {
        [DAY]: {
          duplicatedInstances: ['duplicated-dup-done', 'duplicated-dup-open'].map(instanceId => ({
            instanceId, originalPath: T('duplicated.md'), originalTaskId: idOf('duplicated'), slotKey: 'none', timestamp: 1, createdMillis: 1,
          })),
          deletedInstances: [{
            path: T('hidden-run.md'), taskId: idOf('hidden-run'), instanceId: `${idOf('hidden-run')}::${DAY}`, deletionType: 'temporary', deletedAt: 1,
          }],
          slotOverrides: { [idOf('open')]: '8:00-12:00' },
          orders: { [`${idOf('twice')}::0:00-8:00`]: 50 },
        },
      },
      metadata: { version: '1.0' },
    });
    await box.writeJson(`${LOG}/running-task.json`, [{
      date: DAY, taskTitle: 'running', taskPath: T('running.md'), taskId: idOf('running'), instanceId: `${idOf('running')}::${DAY}`,
      startTime: at(DAY, '19:30').toISOString(), slotKey: 'none',
    }]);
  });
  afterEach(() => box.tearDown());

  /** What the command answered, the lines it put in the files and the files it took away. Everything is put back after. */
  const outcome = async (run: () => Promise<CommandRun>): Promise<{ exit: number; body: Record<string, unknown>; written: unknown; gone: string[] }> => {
    const before = await box.files();
    const answer = await run();
    const after = await box.files();
    const written = [...after].filter(([path, { content }]) => before.get(path)?.content !== content).map(([path, { content }]) => {
      if (path === STATE && content === before.get(path)?.content + '\n') return [path, { append: '\n' }];
      const old = new Set(before.get(path)?.content.split('\n'));
      return [path, content.split('\n').filter(line => !old.has(line)).map(line => line.trim())];
    });
    for (const [path, { content }] of before) await box.write(join('..', path), content);
    for (const path of after.keys()) if (!before.has(path)) await box.remove(join('..', path));
    return { exit: answer.exitCode ?? 0, body: answer.body, written, gone: [...before.keys()].filter(path => !after.has(path)) };
  };

  it('is listed, shown, reviewed, reset, started and chosen by its title as before', async () => {
    const seen: Record<string, unknown> = {};
    for (const day of [DAY, YESTERDAY]) {
      seen[`list ${day}`] = (await box.text(services => listCommand(services, day, { json: false }))).stdout.split('\n');
      seen[`list ${day} --json`] = await box.listBody(day);
    }
    seen.today = (await box.text(services => todayCommand(services, { json: false }, NOW))).stdout.split('\n');
    seen['today --json'] = (await box.today(NOW)).body;

    for (const { key, path, title, runs } of TASKS) {
      const id = idOf(key);
      const shown = await box.text(services => showCommand(services, id, { json: false }, NOW));
      seen[`show ${key}`] = `${shown.stdout}\n${shown.stderr}`.split('\n');
      seen[`show ${key} --json`] = await outcome(() => box.show(id, NOW));
      seen[`review ${key}`] = await outcome(() => box.review(id, NOW, { comment: 'NEW' }));
      seen[`reset ${key}`] = await outcome(() => box.reset(id, NOW));
      seen[`start ${key}`] = await outcome(() => box.start(id, NOW));
      for (const name of unique([title ?? path?.split('/').pop()?.replace('.md', ''), ...runs.map(run => run.title)])) {
        const { exit, body } = await outcome(() => box.show(`title:${name}`, NOW));
        seen[`show title:${name}`] = { exit, taskId: body.taskId, error: body.error };
        seen[`delete title:${name}`] = await outcome(() => box.delete(`title:${name}`, DAY, true));
      }
    }

    const lines = Object.entries(seen).map(([what, saw]) => `${JSON.stringify(what)}: ${withoutMadeUp(JSON.stringify(saw))}`);
    const text = `{\n${lines.join(',\n')}\n}\n`;
    if (process.env.TCO_WRITE_GOLDEN === '1') writeFileSync(GOLDEN, text);
    expect(existsSync(GOLDEN)).toBe(true);
    expect(JSON.parse(text)).toEqual(expectedResults());
  }, 60_000);
});
