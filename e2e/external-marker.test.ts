import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { runTco, Sandbox, TCO_TZ } from './tco';
import { diskTree, markedNotes, parsed, TASKS, type Added } from './externalMarker';

const MON = '2026-12-14';
const TUE = '2026-12-15';
const GCAL = ['--source', 'gcal', '--source-id', 'abc_20261214T010000Z'];

/** The day of `millis` in `timeZone`, as YYYY-MM-DD. */
const dayIn = (timeZone: string, millis: number): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(millis));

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

  it('finds a task whose target_date the plugin cleared on the day its note was made, and lists it there (LEV-516)', () => {
    const first = sandbox.json<Added>('add', '会議', ...GCAL).body;
    const note = sandbox.path(...TASKS, '会議.md');
    // Obsidian's adapter.stat reports Math.round(birthtimeMs) as ctime; the plugin lists the task on that local day.
    const made = Math.round(statSync(note).birthtimeMs);
    // Every later run names the day the note was made, so a run that crosses midnight asks about the same day.
    const madeDay = dayIn(TCO_TZ, made);
    // The plugin's clearTaskTargetDate: processFrontMatter drops target_date and writes the file in place.
    writeFileSync(note, readFileSync(note, 'utf8').replace(/^target_date: .*\n/mu, ''));
    const tasksOn = (date: string, env: Record<string, string> = {}): string[] =>
      (JSON.parse(runTco(sandbox, ['list', date, '--json'], undefined, env).stdout) as { tasks: Array<{ taskId: string }> })
        .tasks.map(task => task.taskId);

    expect(tasksOn(madeDay)).toContain(first.taskId);
    const before = diskTree(sandbox);
    const planned = sandbox.json<Added & { plannedWrites: unknown[] }>('add', '会議', ...GCAL, '--date', madeDay, '--dry-run');
    const again = sandbox.json<Added>('add', '会議', ...GCAL, '--date', madeDay);

    expect(planned.body).toMatchObject({ alreadyExists: true, taskId: first.taskId, plannedWrites: [] });
    expect(again).toMatchObject({ status: 0, body: { alreadyExists: true, taskId: first.taskId, date: madeDay } });
    expect(diskTree(sandbox)).toEqual(before);

    // The day is local to where tco runs, as it is to Obsidian.
    const elsewhere = { TZ: 'America/Los_Angeles' };
    expect(tasksOn(dayIn(elsewhere.TZ, made), elsewhere)).toContain(first.taskId);
    if (dayIn(elsewhere.TZ, made) !== madeDay) expect(tasksOn(madeDay, elsewhere)).not.toContain(first.taskId);
  });

  it('shows the marker in list and show', () => {
    const created = add(MON).body;

    const row = sandbox.json<{ tasks: Array<Record<string, unknown>> }>('list', MON).body.tasks.find(task => task.taskId === created.taskId);
    const shown = sandbox.json<Record<string, unknown>>('show', created.taskId, '--date', MON).body;

    expect(row).toMatchObject({ externalSource: 'gcal', externalId: 'abc_20261214T010000Z' });
    expect(shown).toMatchObject({ externalSource: 'gcal', externalId: 'abc_20261214T010000Z' });
  });
});
