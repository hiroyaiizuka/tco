import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { runTco, runTcoAsync, Sandbox, type RunResult } from './tco';

const MON = '2026-12-14';
const TUE = '2026-12-15';
const TASKS = ['TaskChute', 'Task'];
const GCAL = ['--source', 'gcal', '--source-id', 'abc_20261214T010000Z'];
const PARALLEL = 8;

type Added = {
  success: boolean; taskId: string; name: string; filePath: string; date: string; scheduledTime?: string | null;
  alreadyExists: boolean; externalSource: string; externalId: string;
};

/** Every file (mtime and sha256) and folder (mtime) under the sandbox: the vault and HOME. */
function diskTree(sandbox: Sandbox): Map<string, string> {
  const entries = new Map<string, string>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const key = relative(sandbox.root, path).split('\\').join('/');
      const { mtimeMs } = statSync(path);
      if (entry.isDirectory()) {
        entries.set(`${key}/`, `${mtimeMs}`);
        walk(path);
      } else {
        entries.set(key, `${mtimeMs} ${createHash('sha256').update(readFileSync(path)).digest('hex')}`);
      }
    }
  };
  walk(sandbox.root);
  return entries;
}

/** The notes in the task folder holding `external_id` with this id, as tco writes it (plain or single-quoted). */
function markedNotes(sandbox: Sandbox, id: string): string[] {
  return readdirSync(sandbox.path(...TASKS)).filter(name => name.endsWith('.md')).sort().filter(name => {
    const lines = readFileSync(sandbox.path(...TASKS, name), 'utf8').split('\n');
    return lines.includes('external_source: gcal') && (lines.includes(`external_id: ${id}`) || lines.includes(`external_id: '${id}'`));
  });
}

function hiddenInTaskFolder(sandbox: Sandbox): string[] {
  return readdirSync(sandbox.path(...TASKS)).filter(name => name.startsWith('.'));
}

function parsed(result: RunResult): Added {
  return JSON.parse(result.stdout) as Added;
}

describe('tco add --source / --source-id (CLI E2E)', () => {
  let sandbox: Sandbox;

  beforeEach(() => {
    sandbox = new Sandbox();
  });

  afterEach(() => {
    sandbox.dispose();
  });

  const add = (date: string, ...args: string[]) => sandbox.json<Added>('add', '会議', '--date', date, '--time', '10:00', ...GCAL, ...args);

  it('adds once, then the same command writes nothing (vault and HOME, files and folders) and answers with the task', () => {
    const first = add(MON, '--estimate', '60');
    expect(first.status).toBe(0);
    expect(first.body).toMatchObject({ success: true, alreadyExists: false, externalSource: 'gcal', externalId: 'abc_20261214T010000Z' });
    const note = readFileSync(sandbox.path(...TASKS, '会議.md'), 'utf8');
    expect(note).toContain('estimatedMinutes: 60\nexternal_source: gcal\nexternal_id: abc_20261214T010000Z\n---\n');
    const before = diskTree(sandbox);

    const again = add(MON, '--estimate', '60');

    expect(again).toEqual({
      status: 0,
      body: {
        success: true, taskId: first.body.taskId, name: '会議', filePath: 'TaskChute/Task/会議.md', date: MON, scheduledTime: '10:00',
        reminderTime: null, alreadyExists: true, externalSource: 'gcal', externalId: 'abc_20261214T010000Z',
      },
    });
    expect(diskTree(sandbox)).toEqual(before);
  });

  it('adds one task per day: another day gets its own, the first day\'s note stays byte for byte, reruns write nothing', () => {
    const monday = add(MON).body;
    const mondayNote = diskTree(sandbox).get('vault/TaskChute/Task/会議.md');

    const tuesday = add(TUE).body;

    expect(tuesday).toMatchObject({ alreadyExists: false, date: TUE });
    expect(tuesday.taskId).not.toBe(monday.taskId);
    expect(diskTree(sandbox).get('vault/TaskChute/Task/会議.md')).toBe(mondayNote);
    expect(markedNotes(sandbox, 'abc_20261214T010000Z')).toHaveLength(2);

    const before = diskTree(sandbox);
    expect(add(MON).body).toMatchObject({ alreadyExists: true, taskId: monday.taskId, date: MON });
    expect(add(TUE).body).toMatchObject({ alreadyExists: true, taskId: tuesday.taskId, date: TUE });
    expect(diskTree(sandbox)).toEqual(before);
  });

  it('finds a task tco move took to another day there, and adds a new one on the day it left', () => {
    const monday = add(MON).body;
    expect(sandbox.json('move', monday.taskId, '--from', MON, '--date', TUE).status).toBe(0);

    expect(add(TUE).body).toMatchObject({ alreadyExists: true, taskId: monday.taskId });
    const again = add(MON).body;
    expect(again).toMatchObject({ alreadyExists: false, date: MON });
    expect(again.taskId).not.toBe(monday.taskId);
  });

  it('answers a retimed event on the same day with the old time, writing nothing', () => {
    const first = add(MON).body;
    const before = diskTree(sandbox);

    const retimed = sandbox.json<Added>('add', '会議', '--date', MON, '--time', '11:30', ...GCAL);

    expect(retimed).toMatchObject({ status: 0, body: { alreadyExists: true, taskId: first.taskId, scheduledTime: '10:00' } });
    expect(diskTree(sandbox)).toEqual(before);
  });

  it('gives the same answers in another time zone when --date is given', () => {
    const tokyo = add(MON).body;
    const elsewhere = { TZ: 'America/Los_Angeles' };

    const again = runTco(sandbox, ['add', '会議', '--date', MON, '--time', '10:00', ...GCAL, '--json'], undefined, elsewhere);
    const nextDay = runTco(sandbox, ['add', '会議', '--date', TUE, '--time', '10:00', ...GCAL, '--json'], undefined, elsewhere);

    expect(parsed(again)).toMatchObject({ alreadyExists: true, taskId: tokyo.taskId, date: MON });
    expect(parsed(nextDay)).toMatchObject({ alreadyExists: false, date: TUE });
  });

  it('plans under --dry-run and refuses under TCO_READONLY=1 only what it would write', () => {
    const before = diskTree(sandbox);
    const planned = add(MON, '--dry-run');
    const refused = sandbox.runWithEnv({ TCO_READONLY: '1' }, 'add', '会議', '--date', MON, '--time', '10:00', ...GCAL, '--json');

    expect(planned.status).toBe(0);
    expect(planned.body).toMatchObject({ alreadyExists: false, dryRun: true, plannedWrites: [{ op: 'create' }] });
    expect(refused.status).toBe(1);
    expect(JSON.parse(refused.stdout)).toMatchObject({ success: false, code: 'readonly', plannedWrites: [{ op: 'create' }] });
    expect(diskTree(sandbox)).toEqual(before);

    const created = add(MON).body;
    const after = diskTree(sandbox);
    const existingDry = add(MON, '--dry-run');
    const existingReadonly = sandbox.runWithEnv({ TCO_READONLY: '1' }, 'add', '会議', '--date', MON, '--time', '10:00', ...GCAL, '--json');

    expect(existingDry.body).toMatchObject({ alreadyExists: true, taskId: created.taskId, dryRun: true, plannedWrites: [] });
    expect(existingReadonly.status).toBe(0);
    expect(JSON.parse(existingReadonly.stdout)).toMatchObject({ alreadyExists: true, taskId: created.taskId });
    expect(diskTree(sandbox)).toEqual(after);
  });

  it('returns at once for a task already there without reading --prompt-file - from stdin', () => {
    const args = ['add', '調べる', '--date', MON, '--ai', '--prompt-file', '-', '--source', 'linear', '--source-id', 'LEV-123', '--json'];
    const created = runTco(sandbox, args, '調べてまとめる\n');
    expect(parsed(created)).toMatchObject({ alreadyExists: false, isAiTask: true });

    // More than tco reads from stdin: had it read the pipe, it would refuse the prompt as too large.
    const again = runTco(sandbox, args, 'x'.repeat(2 * 1024 * 1024));

    expect(again.status).toBe(0);
    expect(parsed(again)).toMatchObject({ alreadyExists: true, taskId: parsed(created).taskId });
  });

  it('shows the marker in list and show', () => {
    const created = add(MON).body;

    const row = sandbox.json<{ tasks: Array<Record<string, unknown>> }>('list', MON).body.tasks.find(task => task.taskId === created.taskId);
    const shown = sandbox.json<Record<string, unknown>>('show', created.taskId, '--date', MON).body;

    expect(row).toMatchObject({ externalSource: 'gcal', externalId: 'abc_20261214T010000Z' });
    expect(shown).toMatchObject({ externalSource: 'gcal', externalId: 'abc_20261214T010000Z' });
  });

  describe(`${PARALLEL} adds of one event at once`, () => {
    async function inParallel(names: string[]): Promise<RunResult[]> {
      return Promise.all(names.map(name => runTcoAsync(sandbox, ['add', name, '--date', MON, '--time', '10:00', ...GCAL, '--json'])));
    }

    function expectOneTask(results: RunResult[]): Added {
      expect(results.map(result => [result.status, result.stderr])).toEqual(results.map(() => [0, '']));
      const bodies = results.map(parsed);
      expect(bodies.filter(body => !body.alreadyExists)).toHaveLength(1);
      expect(new Set(bodies.map(body => body.taskId)).size).toBe(1);
      expect(markedNotes(sandbox, 'abc_20261214T010000Z')).toHaveLength(1);
      expect(hiddenInTaskFolder(sandbox)).toEqual([]);
      return bodies.find(body => !body.alreadyExists)!;
    }

    it('with the same name: all succeed, one adds, the others answer with its task', async () => {
      const created = expectOneTask(await inParallel(Array(PARALLEL).fill('会議')));
      expect(created.filePath).toBe('TaskChute/Task/会議.md');
    });

    it('with the same name while a note of that name is already there: one new note beside it', async () => {
      expect(sandbox.json('add', '会議', '--date', MON).status).toBe(0);

      const created = expectOneTask(await inParallel(Array(PARALLEL).fill('会議')));

      expect(created.filePath).toBe('TaskChute/Task/会議 (1).md');
      expect(readdirSync(sandbox.path(...TASKS)).filter(name => name.startsWith('会議'))).toHaveLength(2);
    });

    it('under a different name each: still one note', async () => {
      expectOneTask(await inParallel(Array.from({ length: PARALLEL }, (_, i) => `会議 ${i}`)));
    });
  });

  it('removes a lock file a tco that stopped left behind, and adds', () => {
    add(TUE);
    // The lock file for this marker: the one hidden file a marked add makes and removes again.
    const lockName = `.tco-add-${createHash('sha256').update(JSON.stringify(['gcal', 'abc_20261214T010000Z'])).digest('hex').slice(0, 32)}.lock`;
    const lockPath = sandbox.path(...TASKS, lockName);
    writeFileSync(lockPath, 'a tco that stopped');
    const old = (Date.now() - 3_600_000) / 1000;
    utimesSync(lockPath, old, old);

    const created = add(MON);

    expect(created).toMatchObject({ status: 0, body: { alreadyExists: false, date: MON } });
    expect(hiddenInTaskFolder(sandbox)).toEqual([]);
  });
});
