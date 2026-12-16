import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { readdirSync, writeFileSync } from 'node:fs';
import { runTcoAsync, Sandbox, type RunResult } from './tco';
import { hiddenInTaskFolder, markedNotes, parsed, TASKS, type Added } from './externalMarker';

jest.setTimeout(60_000);

const MON = '2026-12-14';
const PARALLEL = 8;
const ID = 'abc_20261214T010000Z';

/** Several tco processes at once (spawn, not spawnSync, which would run them one after another). */
function inParallel(sandbox: Sandbox, adds: Array<{ name: string; id: string }>): Promise<RunResult[]> {
  return Promise.all(adds.map(({ name, id }) =>
    runTcoAsync(sandbox, ['add', name, '--date', MON, '--time', '10:00', '--source', 'gcal', '--source-id', id, '--json'])));
}

/** Every run succeeded, and each id has one note, which every run of it answered with. */
function expectOneTaskEach(sandbox: Sandbox, adds: Array<{ id: string }>, results: RunResult[]): Map<string, Added> {
  expect(results.map(result => [result.status, result.stderr])).toEqual(results.map(() => [0, '']));
  const created = new Map<string, Added>();
  for (const id of new Set(adds.map(add => add.id))) {
    const bodies = results.filter((_, i) => adds[i].id === id).map(parsed);
    expect(bodies.filter(body => !body.alreadyExists)).toHaveLength(1);
    expect(new Set(bodies.map(body => body.taskId)).size).toBe(1);
    expect(markedNotes(sandbox, id)).toHaveLength(1);
    created.set(id, bodies.find(body => !body.alreadyExists)!);
  }
  expect(hiddenInTaskFolder(sandbox)).toEqual([]);
  return created;
}

describe('tco add --source / --source-id at once (CLI E2E)', () => {
  let sandbox: Sandbox;
  const children: ChildProcess[] = [];

  beforeEach(() => {
    sandbox = new Sandbox();
  });

  afterEach(async () => {
    await Promise.all(children.splice(0).map(child => new Promise<void>(resolve => {
      if (child.exitCode !== null || child.signalCode !== null) resolve();
      else child.once('exit', () => resolve()).kill();
    })));
    sandbox.dispose();
  });

  describe(`${PARALLEL} adds of one event`, () => {
    const same = Array.from({ length: PARALLEL }, () => ({ name: '会議', id: ID }));

    it('with the same name: all succeed, one adds, the others answer with its task', async () => {
      const created = expectOneTaskEach(sandbox, same, await inParallel(sandbox, same));
      expect(created.get(ID)?.filePath).toBe('TaskChute/Task/会議.md');
    });

    it('with the same name while a note of that name is already there: one new note beside it', async () => {
      expect(sandbox.json('add', '会議', '--date', MON).status).toBe(0);

      const created = expectOneTaskEach(sandbox, same, await inParallel(sandbox, same));

      expect(created.get(ID)?.filePath).toBe('TaskChute/Task/会議 (1).md');
      expect(readdirSync(sandbox.path(...TASKS)).filter(name => name.startsWith('会議'))).toHaveLength(2);
    });

    it('under a different name each: still one note', async () => {
      const named = Array.from({ length: PARALLEL }, (_, i) => ({ name: `会議 ${i}`, id: ID }));
      expectOneTaskEach(sandbox, named, await inParallel(sandbox, named));
    });
  });

  it.each([1, 2, 3])(`${PARALLEL} adds of four events, two each, some under one name (round %i): all succeed, one note per event`, async () => {
    const adds = Array.from({ length: PARALLEL }, (_, i) => ({ name: i % 3 === 0 ? '会議' : `会議 ${i}`, id: `event-${i % 4}` }));

    expectOneTaskEach(sandbox, adds, await inParallel(sandbox, adds));
  });

  it('removes a lock whose holder no longer runs, and adds', async () => {
    const deadPid = spawnSync(process.execPath, ['-e', '']).pid as number;
    writeFileSync(sandbox.path(...TASKS, '.tco-add.lock'), `${deadPid} ${'ab'.repeat(12)}`);

    const [run] = await inParallel(sandbox, [{ name: '会議', id: ID }]);

    expect(run.status).toBe(0);
    expect(parsed(run)).toMatchObject({ alreadyExists: false });
    expect(hiddenInTaskFolder(sandbox)).toEqual([]);
  });

  // Only that the add ends with the task: the holder may end before this add first looks. That the add waits while the
  // holder runs is shown by tests/integration/add-external-lock.test.ts, which sees the add ask whether the pid runs.
  it('goes on once the process that holds the lock has ended', async () => {
    const holder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    children.push(holder);
    writeFileSync(sandbox.path(...TASKS, '.tco-add.lock'), `${holder.pid} ${'ab'.repeat(12)}`);

    const run = inParallel(sandbox, [{ name: '会議', id: ID }]);
    await new Promise<void>(resolve => holder.once('exit', () => resolve()).kill());
    const [result] = await run;

    expect(result.status).toBe(0);
    expect(parsed(result)).toMatchObject({ alreadyExists: false });
    expect(markedNotes(sandbox, ID)).toEqual(['会議.md']);
    expect(hiddenInTaskFolder(sandbox)).toEqual([]);
  });
});
