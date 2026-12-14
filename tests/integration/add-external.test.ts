import { unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { markerLockPath } from '../../src/services/markedTask';
import { TaskLoaderService } from '../../src/services/TaskLoaderService';
import { VaultService } from '../../src/services/VaultService';
import { ExecutionSandbox, at } from './execution-sandbox';
import { addAt, addText, cli, diskTree, hiddenInTaskFolder, markedNotes, TASKS } from './externalHarness';

const MON = '2026-12-14';
const NOW = at(MON, '09:00:00');
const GCAL = ['--source', 'gcal', '--source-id', 'abc'];
const MARKED_KEYS = ['success', 'taskId', 'name', 'filePath', 'date', 'scheduledTime', 'reminderTime', 'alreadyExists', 'externalSource', 'externalId'];

describe('tco add --source / --source-id', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(async () => {
    delete process.env.TCO_READONLY;
    await box.tearDown();
  });

  const add = (...args: string[]) => cli(box, 'add', ...args);

  it('writes the marker last in the frontmatter and answers alreadyExists: false with the marker', async () => {
    const plain = await add('会議', '--date', MON, '--time', '10:00', '--estimate', '60');
    const plainNote = await box.readText(`${TASKS}/会議.md`);
    const marked = await add('会議', '--date', MON, '--time', '10:00', '--estimate', '60', ...GCAL);

    expect(marked.exitCode).toBeUndefined();
    expect(Object.keys(marked.body)).toEqual(MARKED_KEYS);
    expect(marked.body).toMatchObject({
      success: true, name: '会議', filePath: `${TASKS}/会議 (1).md`, date: MON, scheduledTime: '10:00',
      alreadyExists: false, externalSource: 'gcal', externalId: 'abc',
    });
    const expected = plainNote
      .replace(plain.body.taskId as string, marked.body.taskId as string)
      .replace('estimatedMinutes: 60\n---\n', 'estimatedMinutes: 60\nexternal_source: gcal\nexternal_id: abc\n---\n');
    expect(await box.readText(`${TASKS}/会議 (1).md`)).toBe(expected);
  });

  it('leaves an add without the options as it was: the same keys and the same note', async () => {
    const run = await add('会議', '--date', MON, '--time', '10:00', '--estimate', '60', '--remind', '5');

    expect(Object.keys(run.body)).toEqual(['success', 'taskId', 'name', 'filePath', 'date', 'scheduledTime', 'reminderTime']);
    expect(await box.readText(`${TASKS}/会議.md`)).toBe([
      '---', `target_date: '${MON}'`, `taskId: ${run.body.taskId}`, 'tags:', '  - task', 'scheduled_time: \'10:00\'',
      'estimatedMinutes: 60', 'reminder_time: \'09:55\'', '---', '', '# 会議', '',
    ].join('\n'));
  });

  it('writes nothing on the second run of the same command, takes no lock, and answers with the first task', async () => {
    const first = await add('会議', '--date', MON, '--time', '10:00', ...GCAL);
    const before = diskTree(box);
    const lock = jest.spyOn(VaultService.prototype, 'withLock');

    const second = await add('会議', '--date', MON, '--time', '10:00', ...GCAL);

    expect(second.exitCode).toBeUndefined();
    expect(Object.keys(second.body)).toEqual(MARKED_KEYS);
    expect(second.body).toEqual({
      success: true, taskId: first.body.taskId, name: '会議', filePath: `${TASKS}/会議.md`, date: MON, scheduledTime: '10:00',
      reminderTime: null, alreadyExists: true, externalSource: 'gcal', externalId: 'abc',
    });
    expect(diskTree(box)).toEqual(before);
    expect(lock).not.toHaveBeenCalled();
    expect(markedNotes(box, 'gcal', 'abc')).toEqual([`${TASKS}/会議.md`]);
  });

  it('answers a task with no time and no reminder with null for both, every key there, added or found', async () => {
    const first = await add('会議', '--date', MON, ...GCAL);
    expect(Object.keys(first.body)).toEqual(MARKED_KEYS);
    expect(first.body).toMatchObject({ scheduledTime: null, reminderTime: null, alreadyExists: false });

    const second = await add('会議', '--date', MON, '--time', '10:00', ...GCAL);

    expect(Object.keys(second.body)).toEqual(MARKED_KEYS);
    expect(second.body).toMatchObject({ taskId: first.body.taskId, scheduledTime: null, reminderTime: null, alreadyExists: true });
  });

  it('answers with the note as it is, not the name and time given: a renamed or retimed event writes nothing', async () => {
    const first = await add('会議', '--date', MON, '--time', '10:00', '--remind', '10', ...GCAL);
    const before = diskTree(box);

    const renamed = await add('定例会議', '--date', MON, '--time', '10:00', ...GCAL);
    const retimed = await add('会議', '--date', MON, '--time', '11:30', '--estimate', '15', ...GCAL);

    for (const run of [renamed, retimed]) {
      expect(run.body).toMatchObject({
        alreadyExists: true, taskId: first.body.taskId, name: '会議', scheduledTime: '10:00', reminderTime: '09:50',
      });
    }
    expect(diskTree(box)).toEqual(before);
  });

  it('adds another task for another source, or an id that differs only in letter case', async () => {
    const gcal = await add('会議', '--date', MON, ...GCAL);
    const linear = await add('会議', '--date', MON, '--source', 'linear', '--source-id', 'abc');
    const upper = await add('会議', '--date', MON, '--source', 'gcal', '--source-id', 'ABC');

    expect([gcal, linear, upper].map(run => run.body.alreadyExists)).toEqual([false, false, false]);
    expect(new Set([gcal, linear, upper].map(run => run.body.taskId)).size).toBe(3);
  });

  it.each([
    [['--source', 'gcal']],
    [['--source-id', 'abc']],
    [['--source', 'GCal', '--source-id', 'abc']],
    [['--source', 'gcal', '--source-id', ' abc']],
    [['--source', 'gcal', '--source-id', 'a\tb']],
    [['--source', 'gcal', '--source-id', '']],
  ])('refuses %j with invalid_argument and writes nothing', async options => {
    const before = diskTree(box);

    const run = await add('会議', '--date', MON, ...options);

    expect(run.exitCode).toBe(1);
    expect(run.body).toMatchObject({ success: false, code: 'invalid_argument' });
    expect(diskTree(box)).toEqual(before);
  });

  it('fails a wrong argument even when the task is already there, and writes nothing', async () => {
    await add('会議', '--date', MON, '--time', '10:00', ...GCAL);
    const before = diskTree(box);

    for (const wrong of [
      ['--time', '25:00'], ['--estimate', '1441'], ['--remind', '5'], ['--open-in', 'nowhere'], ['--ai', '--host', 'x'],
      ['--ai', '--prompt', 'a\0b'], ['--parent', 'not-a-selector'], ['--parent', 'title:'],
    ]) {
      const run = await add('会議', '--date', MON, ...wrong, ...GCAL);
      expect(run.exitCode).toBe(1);
      expect(run.body).toMatchObject({ success: false, code: 'invalid_argument' });
    }
    expect(diskTree(box)).toEqual(before);
  });

  it.each([
    'false', 'null', '12345', '0123', '1e5', '2026-12-14', '12:30', 'abc_20261214T010000Z', 'a@google.com', 'LEV-123',
    '3f2b8c1e-9a4d-4c7e-8b21-5d6f0a9e1c34', '#x', 'a: b', '123_456', '0b101',
  ])('keeps the id %j as the same string: show reads it back, and the second add finds it', async id => {
    const created = await add('予定', '--date', MON, '--source', 'gcal', '--source-id', id);
    const shown = await cli(box, 'show', created.body.taskId as string, '--date', MON);
    const again = await add('予定', '--date', MON, '--source', 'gcal', '--source-id', id);

    expect(created.body).toMatchObject({ alreadyExists: false, externalId: id });
    expect(shown.body).toMatchObject({ externalSource: 'gcal', externalId: id });
    expect((shown.body.frontmatter as Record<string, unknown>).external_id).toBe(id);
    expect(again.body).toMatchObject({ alreadyExists: true, taskId: created.body.taskId, externalId: id });
  });

  it('takes ids and sources at their length limits, and refuses one past', async () => {
    const run = await add('長い', '--date', MON, '--source', 's'.repeat(64), '--source-id', 'i'.repeat(1024));
    const over = await add('長い', '--date', MON, '--source', 'gcal', '--source-id', 'i'.repeat(1025));

    expect(run.body).toMatchObject({ success: true, alreadyExists: false });
    expect(over.body).toMatchObject({ success: false, code: 'invalid_argument' });
  });

  it('writes the marker after the AI task keys, and finds the AI task again', async () => {
    const args = ['--date', MON, '--ai', '--prompt', '調べて', '--source', 'linear', '--source-id', 'LEV-123'];
    const created = await add('調べる', ...args);
    const note = await box.readText(created.body.filePath as string);
    const again = await add('調べる', ...args);

    expect(created.body).toMatchObject({ isAiTask: true, alreadyExists: false, externalSource: 'linear', externalId: 'LEV-123' });
    const frontmatter = note.split('---\n')[1].trimEnd().split('\n');
    expect(frontmatter.slice(-2)).toEqual(['external_source: linear', 'external_id: LEV-123']);
    expect(frontmatter).toContain('ai_task: true');
    expect(again.body).toMatchObject({ alreadyExists: true, taskId: created.body.taskId });
  });

  it('writes the marker after the project, reminder and start-action keys', async () => {
    const created = await add('打ち合わせ', '--date', MON, '--time', '10:00', '--remind', '10', '--project', 'Proj',
      '--action-url', 'https://example.com/meet', ...GCAL);
    const note = await box.readText(created.body.filePath as string);

    expect(created.body).toMatchObject({ success: true, reminderTime: '09:50', alreadyExists: false });
    const frontmatter = note.split('---\n')[1].trimEnd().split('\n');
    expect(frontmatter.slice(-2)).toEqual(['external_source: gcal', 'external_id: abc']);
    expect(frontmatter).toEqual(expect.arrayContaining(['project: Proj', 'reminder_time: \'09:50\'', 'task_actions:']));
  });

  it('answers a second add whose --parent running no longer resolves, without resolving it', async () => {
    const parent = await add('親', '--date', MON);
    await box.start(parent.body.taskId as string, at(MON, '09:00:00'), MON);
    const child = await add('子', '--date', MON, '--parent', 'running', ...GCAL);
    await box.stop(parent.body.taskId as string, at(MON, '09:30:00'), MON);

    const again = await add('子', '--date', MON, '--parent', 'running', ...GCAL);
    const unmarked = await add('子', '--date', MON, '--parent', 'running');

    expect(child.body).toMatchObject({ alreadyExists: false, parent: { taskId: parent.body.taskId } });
    expect(again.body).toMatchObject({ success: true, alreadyExists: true, taskId: child.body.taskId });
    expect(unmarked.exitCode).toBe(1);
  });

  it('prints the created marker and the found task for people', async () => {
    const created = await addText(box, '会議', { date: MON, time: '10:00', source: 'gcal', sourceId: 'abc' }, NOW);
    const found = await addText(box, '会議', { date: MON, time: '11:00', source: 'gcal', sourceId: 'abc' }, NOW);

    const lines = created.split('\n');
    expect(lines[0]).toBe('Created task: 会議');
    expect(lines.slice(2)).toEqual(['  Date: 2026-12-14', '  File: TaskChute/Task/会議.md', '  Time: 10:00', '  Source: gcal abc']);
    expect(found).toBe([
      'Already exists: 会議', lines[1], '  Date: 2026-12-14', '  File: TaskChute/Task/会議.md', '  Time: 10:00', '  Source: gcal abc',
    ].join('\n'));
  });

  it('answers two notes with one marker on the day with the first by path and a warning, writing nothing', async () => {
    const first = await add('会議', '--date', MON, ...GCAL);
    const copy = (await box.readText(`${TASKS}/会議.md`)).replace(first.body.taskId as string, 'tc-task-copied');
    await box.write(`${TASKS}/0 写し.md`, copy);
    const before = diskTree(box);

    const again = await add('会議', '--date', MON, ...GCAL);

    expect(again.exitCode).toBeUndefined();
    expect(again.body).toMatchObject({ alreadyExists: true, taskId: 'tc-task-copied', filePath: `${TASKS}/0 写し.md` });
    expect(again.body.warnings).toEqual([{
      code: 'duplicate-external-marker',
      path: `${TASKS}/会議.md`,
      message: expect.stringContaining(`${TASKS}/会議.md also has external_source "gcal" and external_id "abc"`),
    }]);
    expect(diskTree(box)).toEqual(before);
  });

  it('warns once for each other note when three hold the marker, and says it changed none of them', async () => {
    const first = await add('会議', '--date', MON, ...GCAL);
    const note = await box.readText(`${TASKS}/会議.md`);
    await box.write(`${TASKS}/0 写し.md`, note.replace(first.body.taskId as string, 'tc-task-copied'));
    await box.write(`${TASKS}/1 写し.md`, note.replace(first.body.taskId as string, 'tc-task-copied-2'));

    const again = await add('会議', '--date', MON, ...GCAL);

    expect(again.body).toMatchObject({ alreadyExists: true, filePath: `${TASKS}/0 写し.md` });
    const warnings = again.body.warnings as Array<{ path: string; message: string }>;
    expect(warnings.map(warning => warning.path)).toEqual([`${TASKS}/1 写し.md`, `${TASKS}/会議.md`]);
    for (const warning of warnings) expect(warning.message).toMatch(/the first by path, and changed none of them\.$/);
  });

  it('skips a note it cannot read, as tco list does', async () => {
    await box.write(`${TASKS}/壊れた.md`, '---\nfoo: [unclosed\n---\n');
    const first = await add('会議', '--date', MON, ...GCAL);
    const again = await add('会議', '--date', MON, ...GCAL);

    expect(first.body).toMatchObject({ success: true, alreadyExists: false });
    expect(again.body).toMatchObject({ success: true, alreadyExists: true, taskId: first.body.taskId });
  });

  it('does not look the marker up for a date that does not exist', async () => {
    const lookup = jest.spyOn(TaskLoaderService.prototype, 'loadTaskNotes');

    const run = await add('会議', '--date', '2026-02-30', ...GCAL);

    expect(run.body).toMatchObject({ success: false, code: 'invalid_argument' });
    expect(lookup).not.toHaveBeenCalled();
  });

  describe('--dry-run and TCO_READONLY', () => {
    it('plans one create for a new task (each time) and none for one already there, writing nothing', async () => {
      const before = diskTree(box);
      const planned = await add('会議', '--date', MON, ...GCAL, '--dry-run');
      const plannedAgain = await add('会議', '--date', MON, ...GCAL, '--dry-run');

      for (const run of [planned, plannedAgain]) {
        expect(run.body).toMatchObject({ success: true, alreadyExists: false, dryRun: true });
        expect((run.body.plannedWrites as Array<{ op: string }>).map(w => w.op)).toEqual(['create']);
      }
      expect(diskTree(box)).toEqual(before);

      const created = await add('会議', '--date', MON, ...GCAL);
      const after = diskTree(box);
      const existing = await add('会議', '--date', MON, ...GCAL, '--dry-run');

      expect(existing.body).toMatchObject({ success: true, alreadyExists: true, taskId: created.body.taskId, dryRun: true, plannedWrites: [] });
      expect(diskTree(box)).toEqual(after);
    });

    it('refuses a new task under TCO_READONLY=1 and answers one already there with exit 0', async () => {
      process.env.TCO_READONLY = '1';
      const before = diskTree(box);
      const refused = await add('会議', '--date', MON, ...GCAL);
      expect(refused.exitCode).toBe(1);
      expect(refused.body).toMatchObject({ success: false, code: 'readonly' });
      expect((refused.body.plannedWrites as Array<{ op: string }>).map(w => w.op)).toEqual(['create']);
      expect(diskTree(box)).toEqual(before);

      delete process.env.TCO_READONLY;
      const created = await add('会議', '--date', MON, ...GCAL);
      process.env.TCO_READONLY = '1';
      const after = diskTree(box);
      const existing = await add('会議', '--date', MON, ...GCAL);

      expect(existing.exitCode).toBeUndefined();
      expect(existing.body).toMatchObject({ success: true, alreadyExists: true, taskId: created.body.taskId });
      expect(existing.body).not.toHaveProperty('plannedWrites');
      expect(diskTree(box)).toEqual(after);
    });
  });

  describe('the lock per marker', () => {
    const lockPath = markerLockPath(TASKS, { source: 'gcal', id: 'abc' });

    it('is a hidden file in the task folder named by the marker alone, and none is left behind', async () => {
      expect(lockPath).toMatch(/^TaskChute\/Task\/\.tco-add-[0-9a-f]{32}\.lock$/);
      expect(markerLockPath(TASKS, { source: 'gcal', id: 'abd' })).not.toBe(lockPath);

      await add('会議', '--date', MON, ...GCAL);
      await add('会議', '--date', '2026-12-15', ...GCAL);

      expect(hiddenInTaskFolder(box)).toEqual([]);
    });

    it('looks again under the lock: a note another tco wrote meanwhile is the answer, and none is added', async () => {
      const real = VaultService.prototype.withLock;
      jest.spyOn(VaultService.prototype, 'withLock').mockImplementation(async function (this: VaultService, path, fn, timing) {
        // Another tco added the same event between this add's first look and its lock.
        writeFileSync(box.path(`${TASKS}/別の名前.md`), `---\ntarget_date: ${MON}\ntaskId: tc-task-other\nexternal_source: gcal\nexternal_id: abc\n---\n`);
        return real.call(this, path, fn, timing);
      });

      const run = await add('会議', '--date', MON, ...GCAL);

      expect(run.body).toMatchObject({ success: true, alreadyExists: true, taskId: 'tc-task-other', filePath: `${TASKS}/別の名前.md` });
      expect(markedNotes(box, 'gcal', 'abc')).toEqual([`${TASKS}/別の名前.md`]);
      expect(hiddenInTaskFolder(box)).toEqual([]);
    });

    it.each([
      ['--parent', '親タスク'],
      ['--action-ai', 'AI助手'],
    ])('checks %s again under the lock: a task removed while this add waited is refused, and nothing is written', async (option, target) => {
      const made = await add(target, '--date', MON, ...(option === '--action-ai' ? ['--ai'] : []));
      const real = VaultService.prototype.withLock;
      jest.spyOn(VaultService.prototype, 'withLock').mockImplementation(async function (this: VaultService, path, fn, timing) {
        // While this add waited for the marker's lock, another tco removed the task it names.
        unlinkSync(box.path(made.body.filePath as string));
        return real.call(this, path, fn, timing);
      });

      const run = await add('会議', '--date', MON, option, `title:${target}`, ...GCAL);

      expect(run.exitCode).toBe(1);
      expect(run.body).toMatchObject({ success: false, code: 'not_found' });
      expect(markedNotes(box, 'gcal', 'abc')).toEqual([]);
      expect(hiddenInTaskFolder(box)).toEqual([]);
    });

    it('checks --goal again under the lock, and says the goal changed while this add ran', async () => {
      await box.writeJson('.obsidian/plugins/taskchute-plus/data.json', { locationMode: 'vaultRoot', goalFeatureEnabled: true, goalsFolder: 'TaskChute/Goals' });
      await box.write('TaskChute/Goals/Goal - Ship.md', '---\nstatus: in-progress\n---\n## 目的\n');
      const real = VaultService.prototype.withLock;
      jest.spyOn(VaultService.prototype, 'withLock').mockImplementation(async function (this: VaultService, path, fn, timing) {
        // While this add waited for the marker's lock, another tco removed the goal.
        unlinkSync(box.path('TaskChute/Goals/Goal - Ship.md'));
        return real.call(this, path, fn, timing);
      });

      const run = await add('会議', '--date', MON, '--goal', 'Ship', ...GCAL);

      expect(run.exitCode).toBe(1);
      expect(run.body.error).toContain('The goal TaskChute/Goals/Goal - Ship.md changed while this add ran');
      expect(markedNotes(box, 'gcal', 'abc')).toEqual([]);
    });

    it('removes the locks killed tcos left for other items, and leaves the ones that may still be held', async () => {
      const lockOf = (digit: string) => `${TASKS}/.tco-add-${digit.repeat(32)}.lock`;
      const old = (Date.now() - 3_600_000) / 1000;
      const left = (relative: string, content: string, aged: boolean) => {
        writeFileSync(box.path(relative), content);
        if (aged) utimesSync(box.path(relative), old, old);
      };
      left(lockOf('1'), 'a tco that stopped', true);
      left(`${lockOf('2')}.break`, 'a waiter that stopped', true);
      left(lockOf('3'), `${process.pid} ${'a'.repeat(24)}`, true);
      left(lockOf('4'), 'a tco that stopped', false);
      left(`${TASKS}/.not-a-tco-lock`, 'someone else', true);
      const hidden = ['.not-a-tco-lock', `.tco-add-${'3'.repeat(32)}.lock`, `.tco-add-${'4'.repeat(32)}.lock`];

      const planned = await add('会議', '--date', MON, ...GCAL, '--dry-run');
      expect(planned.body).toMatchObject({ success: true, alreadyExists: false });
      expect(hiddenInTaskFolder(box)).toHaveLength(5);

      const run = await add('会議', '--date', MON, ...GCAL);

      expect(run.body).toMatchObject({ success: true, alreadyExists: false });
      expect(hiddenInTaskFolder(box).sort()).toEqual(hidden);
    });

    it('writes nothing when another tco took its lock over while it was paused, and says to run again', async () => {
      const real = VaultService.prototype.withLock;
      jest.spyOn(VaultService.prototype, 'withLock').mockImplementation(async function (this: VaultService, path, fn, timing) {
        return real.call(this, path, async held => {
          // Paused past staleMs (Ctrl-Z) while holding the lock: another tco judged it left behind and took it.
          writeFileSync(box.path(path), `${process.pid} ${'0'.repeat(24)}`);
          return fn(held);
        }, timing);
      });

      const run = await add('会議', '--date', MON, ...GCAL);

      expect(run.exitCode).toBe(1);
      expect(run.body).toMatchObject({ success: false, code: 'conflict' });
      expect(run.body.error).toContain('another tco took the lock over; nothing was written');
      expect(markedNotes(box, 'gcal', 'abc')).toEqual([]);
    });

    it('gives up with conflict while another tco holds the lock, writing nothing', async () => {
      writeFileSync(box.path(lockPath), 'another tco');
      const before = diskTree(box);

      const run = await addAt(box, NOW, '会議', { date: MON, source: 'gcal', sourceId: 'abc' }, { waitMs: 100, staleMs: 60_000, pollMs: 5 });

      expect(run.exitCode).toBe(1);
      expect(run.body).toMatchObject({ success: false, code: 'conflict' });
      expect(run.body.error).toContain('Another tco is adding the same external item (--source gcal --source-id abc)');
      // The holder may still be running (it keeps the lock fresh): the message must not send anyone to delete it.
      expect(run.body.error).toContain('Do not remove the lock file by hand');
      expect(run.body.error).toContain('removed by the next tco, once nobody has refreshed it for 60 seconds');
      expect(diskTree(box)).toEqual(before);
    });

    it('removes a lock left by a tco that stopped, and adds', async () => {
      writeFileSync(box.path(lockPath), 'a tco that stopped');
      const old = (Date.now() - 3_600_000) / 1000;
      utimesSync(box.path(lockPath), old, old);

      const run = await add('会議', '--date', MON, ...GCAL);

      expect(run.body).toMatchObject({ success: true, alreadyExists: false });
      expect(markedNotes(box, 'gcal', 'abc')).toEqual([`${TASKS}/会議.md`]);
      expect(hiddenInTaskFolder(box)).toEqual([]);
    });
  });
});
