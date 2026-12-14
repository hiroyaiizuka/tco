import { spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VaultService } from '../../src/services/VaultService';
import type { LockTiming } from '../../src/utils/fileLock';
import { askedWhetherRuns, ended, exitedPid, sleeper } from '../processes';
import { ExecutionSandbox, at } from './execution-sandbox';
import { addAt, cli, diskTree, hiddenInTaskFolder, markedNotes, TASKS } from './externalHarness';

const MON = '2026-12-14';
const NOW = at(MON, '09:00:00');
const GCAL = ['--source', 'gcal', '--source-id', 'abc'];
const LOCK = `${TASKS}/.tco-add.lock`;
const QUICK: LockTiming = { waitMs: 150, pollMs: 5 };
/** Longer than any test runs: a test that waits this long fails on jest's own timeout instead. */
const LONG: LockTiming = { waitMs: 600_000, pollMs: 5 };
const posixOnly = process.platform === 'win32' ? it.skip : it;
const MARKER_OPTIONS = '--source gcal --source-id abc';
/** The message with the seconds waited, which depend on how fast this machine runs, as N. */
const anySeconds = (error: unknown): string => String(error).replace(/^Waited \d+ seconds/u, 'Waited N seconds');

describe('tco add --source / --source-id: the task folder\'s lock', () => {
  const box = new ExecutionSandbox();
  const children: ChildProcess[] = [];

  beforeEach(() => box.setUp());
  afterEach(async () => {
    await Promise.all(children.splice(0).map(ended));
    await box.tearDown();
  });

  const add = (...args: string[]) => cli(box, 'add', ...args);
  const addMarked = (name: string, timing: LockTiming) => addAt(box, NOW, name, { date: MON, source: 'gcal', sourceId: 'abc' }, timing);
  const holdLock = (): ChildProcess => {
    const holder = sleeper();
    children.push(holder);
    writeFileSync(box.path(LOCK), `${holder.pid} ${'ab'.repeat(12)}`);
    return holder;
  };

  it('is one hidden file for every marker, gone after each add', async () => {
    const lockNames: string[] = [];
    const real = VaultService.prototype.withLockIn;
    jest.spyOn(VaultService.prototype, 'withLockIn').mockImplementation(async function (this: VaultService, dir, name, fn, timing) {
      return real.call(this, dir, name, async () => {
        lockNames.push(...hiddenInTaskFolder(box));
        return fn();
      }, timing);
    });

    await add('会議', '--date', MON, ...GCAL);
    await add('会議', '--date', '2026-12-15', ...GCAL);
    await add('別の会議', '--date', MON, '--source', 'linear', '--source-id', 'LEV-1');

    expect(lockNames).toEqual(['.tco-add.lock', '.tco-add.lock', '.tco-add.lock']);
    expect(hiddenInTaskFolder(box)).toEqual([]);
  });

  it('looks again under the lock: a note another tco wrote meanwhile is the answer, and none is added', async () => {
    const real = VaultService.prototype.withLockIn;
    jest.spyOn(VaultService.prototype, 'withLockIn').mockImplementation(async function (this: VaultService, dir, name, fn, timing) {
      // Another tco added the same event between this add's first look and its lock.
      writeFileSync(box.path(`${TASKS}/別の名前.md`), `---\ntarget_date: ${MON}\ntaskId: tc-task-other\nexternal_source: gcal\nexternal_id: abc\n---\n`);
      return real.call(this, dir, name, fn, timing);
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
    const real = VaultService.prototype.withLockIn;
    jest.spyOn(VaultService.prototype, 'withLockIn').mockImplementation(async function (this: VaultService, dir, name, fn, timing) {
      // While this add waited for the lock, another tco removed the task it names.
      unlinkSync(box.path(made.body.filePath as string));
      return real.call(this, dir, name, fn, timing);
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
    const real = VaultService.prototype.withLockIn;
    jest.spyOn(VaultService.prototype, 'withLockIn').mockImplementation(async function (this: VaultService, dir, name, fn, timing) {
      // While this add waited for the lock, another tco removed the goal.
      unlinkSync(box.path('TaskChute/Goals/Goal - Ship.md'));
      return real.call(this, dir, name, fn, timing);
    });

    const run = await add('会議', '--date', MON, '--goal', 'Ship', ...GCAL);

    expect(run.exitCode).toBe(1);
    expect(run.body.error).toContain('The goal TaskChute/Goals/Goal - Ship.md changed while this add ran');
    expect(markedNotes(box, 'gcal', 'abc')).toEqual([]);
  });

  describe('held by a process that runs', () => {
    it('is never taken: the add gives up with conflict, writing nothing and leaving the lock', async () => {
      const holder = holdLock();
      const before = diskTree(box);

      const run = await addMarked('会議', QUICK);

      expect(run.exitCode).toBe(1);
      expect(run.body).toMatchObject({ success: false, code: 'conflict' });
      expect(anySeconds(run.body.error)).toBe(`Waited N seconds for ${LOCK}, which holds the token of process ${holder.pid}, ` +
        'and a process with that pid runs on this machine (tco cannot tell whether it is a tco adding a task to this ' +
        `folder or another process that got the pid of a tco that was killed); nothing was written for ${MARKER_OPTIONS}. ` +
        'Run the command again. If no tco is running, remove the file by hand.');
      expect(diskTree(box)).toEqual(before);
    });

    it('is waited for until its holder ends, and then the add goes on', async () => {
      const holder = holdLock();
      const seen = askedWhetherRuns(holder.pid as number);

      const run = addMarked('会議', LONG);
      await seen;
      expect(markedNotes(box, 'gcal', 'abc')).toEqual([]);
      await ended(holder);

      expect((await run).body).toMatchObject({ success: true, alreadyExists: false });
      expect(markedNotes(box, 'gcal', 'abc')).toEqual([`${TASKS}/会議.md`]);
      expect(hiddenInTaskFolder(box)).toEqual([]);
    });

    it('answers with the task when the tco ahead added it by the time the wait runs out', async () => {
      const holder = holdLock();
      const seen = askedWhetherRuns(holder.pid as number);

      const run = addMarked('会議', QUICK);
      await seen;
      // The tco ahead in the queue writes the same event, but this add's wait runs out before the holder lets go.
      writeFileSync(box.path(`${TASKS}/先の会議.md`), `---\ntarget_date: ${MON}\ntaskId: tc-task-ahead\nexternal_source: gcal\nexternal_id: abc\n---\n`);

      expect((await run).body).toMatchObject({ success: true, alreadyExists: true, taskId: 'tc-task-ahead' });
      expect(markedNotes(box, 'gcal', 'abc')).toEqual([`${TASKS}/先の会議.md`]);
    });
  });

  it('removes a lock whose holder no longer runs, and adds', async () => {
    writeFileSync(box.path(LOCK), `${exitedPid()} ${'ab'.repeat(12)}`);

    const run = await addMarked('会議', LONG);

    expect(run.body).toMatchObject({ success: true, alreadyExists: false });
    expect(markedNotes(box, 'gcal', 'abc')).toEqual([`${TASKS}/会議.md`]);
    expect(hiddenInTaskFolder(box)).toEqual([]);
  });

  it('is no error when the lock goes away while its path is checked: only the folder goes through the boundary check', async () => {
    writeFileSync(box.path(LOCK), `${exitedPid()} ${'ab'.repeat(12)}`);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('node:fs') as typeof import('node:fs');
    const realRealpath = fs.realpathSync;
    jest.spyOn(fs, 'realpathSync').mockImplementation(((path: string) => {
      // The holder lets go right after the path was seen to exist, before its real path is read.
      if (String(path).endsWith('.tco-add.lock')) unlinkSync(path);
      return realRealpath(path);
    }) as typeof fs.realpathSync);

    const run = await addMarked('会議', LONG);

    expect(run.body).toMatchObject({ success: true, alreadyExists: false });
    expect(hiddenInTaskFolder(box)).toEqual([]);
  });

  it('says a breaker was there when the dead holder\'s lock could not be removed', async () => {
    const pid = exitedPid();
    writeFileSync(box.path(LOCK), `${pid} ${'ab'.repeat(12)}`);
    writeFileSync(box.path(`${LOCK}.${'ab'.repeat(12)}.break`), '');

    const run = await addMarked('会議', QUICK);

    expect(run.body).toMatchObject({ success: false, code: 'conflict' });
    expect(anySeconds(run.body.error)).toBe(`Waited N seconds for ${LOCK}: the pid in it (${pid}) no longer runs, but ` +
      `${LOCK}.${'ab'.repeat(12)}.break was there, which keeps it from being removed (tco cannot tell whether another ` +
      `tco is removing the lock or one was killed while it removed it); nothing was written for ${MARKER_OPTIONS}. Run ` +
      'the command again. If no tco is running, remove both files by hand.');
  });

  describe('something at the lock path that tco did not make', () => {
    const expectRefused = async (what: string, left = 'tco did not open, change or remove it', path = LOCK): Promise<void> => {
      const before = diskTree(box);
      const run = await addMarked('会議', LONG);
      expect(run.exitCode).toBe(1);
      expect(run.body).toMatchObject({ success: false, code: 'conflict' });
      expect(run.body.error).toBe(`${path} is ${what}, which tco does not make there; ${left}, and nothing was written ` +
        `for ${MARKER_OPTIONS}. Check what it is and, if it is not needed, move it out of the task folder; then run the ` +
        'command again.');
      expect(diskTree(box)).toEqual(before);
    };

    it('is left alone when it is a file with other content, which tco read to tell', async () => {
      writeFileSync(box.path(LOCK), 'unrelated content');
      await expectRefused('a file whose content is not a tco token', 'tco did not change or remove it');
    });

    it('is left alone when it is a folder', async () => {
      mkdirSync(box.path(LOCK));
      await expectRefused('a folder');
    });

    posixOnly('is left alone, and not followed, when it is a link to outside the vault', async () => {
      const outside = mkdtempSync(join(tmpdir(), 'tco-outside-'));
      try {
        spawnSync('mkfifo', [join(outside, 'pipe')]);
        symlinkSync(join(outside, 'pipe'), box.path(LOCK));
        await expectRefused('a symbolic link');
        expect(readdirSync(outside)).toEqual(['pipe']);
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    });

    posixOnly('is left alone, without waiting on it, when it is a FIFO', async () => {
      spawnSync('mkfifo', [box.path(LOCK)]);
      await expectRefused('a special file (a FIFO, socket or device)');
    });

    it('is left alone, at once, at the breaker path of a dead lock, and the dead lock with it', async () => {
      const breaker = `${LOCK}.${'ab'.repeat(12)}.break`;
      writeFileSync(box.path(LOCK), `${exitedPid()} ${'ab'.repeat(12)}`);
      mkdirSync(box.path(breaker));
      await expectRefused('a folder', undefined, breaker);
    });

    posixOnly('is left alone, without waiting on it, when a FIFO is at the breaker path of a dead lock', async () => {
      const breaker = `${LOCK}.${'ab'.repeat(12)}.break`;
      writeFileSync(box.path(LOCK), `${exitedPid()} ${'ab'.repeat(12)}`);
      spawnSync('mkfifo', [box.path(breaker)]);
      await expectRefused('a special file (a FIFO, socket or device)', undefined, breaker);
    });
  });

  it('waits on a lock with this tco\'s own pid, which runs, and gives up with conflict, writing nothing', async () => {
    writeFileSync(box.path(LOCK), `${process.pid} ${'ab'.repeat(12)}`);
    const before = diskTree(box);

    const run = await addMarked('会議', QUICK);

    expect(run.body).toMatchObject({ success: false, code: 'conflict' });
    expect(anySeconds(run.body.error)).toBe(`Waited N seconds for ${LOCK}, which holds a token with this tco's own pid ` +
      `(${process.pid}): an earlier process that had the same pid left it, and tco does not take a lock from a pid that ` +
      `runs; nothing was written for ${MARKER_OPTIONS}. Run the command again. If no other tco is running, remove the file by hand.`);
    expect(diskTree(box)).toEqual(before);
  });

  describe('a task folder another program replaces while the add waits', () => {
    const waitingAdd = async (): Promise<Promise<Awaited<ReturnType<typeof addMarked>>>> => {
      const holder = holdLock();
      const seen = askedWhetherRuns(holder.pid as number);
      const run = addMarked('会議', LONG);
      await seen;
      // The add saw the live holder and waits; the folder is replaced before it looks again.
      renameSync(box.path(TASKS), box.path(`${TASKS}.moved`));
      return run;
    };
    const expectStopped = (run: Awaited<ReturnType<typeof addMarked>>): void => {
      expect(run.exitCode).toBe(1);
      expect(run.body).toMatchObject({ success: false, code: 'conflict' });
      expect(run.body.error).toBe(`The task folder ${TASKS} was moved, removed or replaced by a link while this add waited ` +
        `for its lock, so tco made and removed no file there after that; nothing was written for ${MARKER_OPTIONS}. ` +
        'Check the task folder, then run the command again.');
    };

    posixOnly('by a link to a folder outside the vault: nothing there is removed or made', async () => {
      const outside = mkdtempSync(join(tmpdir(), 'tco-outside-'));
      const deadLock = `${exitedPid()} ${'cd'.repeat(12)}`;
      writeFileSync(join(outside, '.tco-add.lock'), deadLock);
      try {
        const run = await waitingAdd();
        symlinkSync(outside, box.path(TASKS));

        expectStopped(await run);
        expect(readdirSync(outside)).toEqual(['.tco-add.lock']);
        expect(readFileSync(join(outside, '.tco-add.lock'), 'utf8')).toBe(deadLock);
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    });

    it('by another folder at the same path: its dead lock is not removed, and no note is made', async () => {
      const deadLock = `${exitedPid()} ${'cd'.repeat(12)}`;
      const run = await waitingAdd();
      mkdirSync(box.path(TASKS));
      writeFileSync(box.path(LOCK), deadLock);

      expectStopped(await run);
      expect(readdirSync(box.path(TASKS))).toEqual(['.tco-add.lock']);
      expect(readFileSync(box.path(LOCK), 'utf8')).toBe(deadLock);
    });
  });

  it('leaves the files of the earlier lock names alone: it looks at no other path', async () => {
    const left = `${exitedPid()} ${'cd'.repeat(12)}`;
    const earlier = [`.tco-add-${'1'.repeat(32)}.lock`, `.tco-add-${'2'.repeat(32)}.lock.break`];
    for (const name of earlier) writeFileSync(box.path(`${TASKS}/${name}`), left);

    const run = await add('会議', '--date', MON, ...GCAL);

    expect(run.body).toMatchObject({ success: true, alreadyExists: false });
    expect(hiddenInTaskFolder(box).sort()).toEqual(earlier);
    for (const name of earlier) expect(readFileSync(box.path(`${TASKS}/${name}`), 'utf8')).toBe(left);
  });

  it('makes no lock under --dry-run or TCO_READONLY=1, with a lock another tco holds', async () => {
    holdLock();
    const before = diskTree(box);

    const planned = await add('会議', '--date', MON, ...GCAL, '--dry-run');
    process.env.TCO_READONLY = '1';
    const readonly = await add('会議', '--date', MON, ...GCAL).finally(() => delete process.env.TCO_READONLY);

    expect(planned.body).toMatchObject({ success: true, alreadyExists: false, dryRun: true });
    expect(readonly.body).toMatchObject({ success: false, code: 'readonly' });
    expect(diskTree(box)).toEqual(before);
  });
});
