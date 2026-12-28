import { type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VaultService } from '../../src/services/VaultService';
import type { LockTiming } from '../../src/utils/fileLock';
import { askedWhetherRuns, ended, exitedPid, sleeper } from '../processes';
import { ExecutionSandbox, at } from './execution-sandbox';
import { addAt, cli, TASKS } from './externalHarness';

const MON = '2026-12-14';
const NOW = at(MON, '09:00:00');
const GCAL = ['--source', 'gcal', '--source-id', 'abc'];
const LOCK = `${TASKS}/.tco-add.lock`;
/** Longer than any test runs: a test that waits this long fails on jest's own timeout instead. */
const LONG: LockTiming = { waitMs: 600_000, pollMs: 5 };
/** Windows makes a link to a folder only with a privilege. The test of another folder at the same path runs there too. */
const posixOnly = process.platform === 'win32' ? it.skip : it;
const MARKER_OPTIONS = '--source gcal --source-id abc';

describe('tco add --source / --source-id: a task folder another program replaces', () => {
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

  describe('a task folder another program replaces while the add waits', () => {
    /** An add that waits for the lock, `replace` putting another thing at the folder's path before it looks again. */
    const addReplacedInWait = async (replace: () => void): Promise<Awaited<ReturnType<typeof addMarked>>> => {
      const holder = holdLock();
      const seen = askedWhetherRuns(holder.pid as number);
      let over = false;
      const run = addMarked('会議', LONG).finally(() => {
        over = true;
      });
      await seen;
      // The add saw the live holder and waits.
      renameSync(box.path(TASKS), box.path(`${TASKS}.moved`));
      replace();
      expect(over).toBe(false);
      return run;
    };
    const expectStopped = (run: Awaited<ReturnType<typeof addMarked>>): void => {
      expect(run.exitCode).toBe(1);
      expect(run.body).toMatchObject({ success: false, code: 'conflict' });
      expect(run.body.error).toBe(`The task folder ${TASKS} was moved, removed or replaced by a link, or could not be looked at, while this add waited ` +
        `for its lock, so tco made and removed no file there after that; nothing was written for ${MARKER_OPTIONS}. ` +
        'Check the task folder, then run the command again.');
    };

    posixOnly('by a link to a folder outside the vault: nothing there is removed or made', async () => {
      const outside = mkdtempSync(join(tmpdir(), 'tco-outside-'));
      const deadLock = `${exitedPid()} ${'cd'.repeat(12)}`;
      writeFileSync(join(outside, '.tco-add.lock'), deadLock);
      try {
        expectStopped(await addReplacedInWait(() => symlinkSync(outside, box.path(TASKS))));
        expect(readdirSync(outside)).toEqual(['.tco-add.lock']);
        expect(readFileSync(join(outside, '.tco-add.lock'), 'utf8')).toBe(deadLock);
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    });

    it('by another folder at the same path: its dead lock is not removed, and no note is made', async () => {
      const deadLock = `${exitedPid()} ${'cd'.repeat(12)}`;

      expectStopped(await addReplacedInWait(() => {
        mkdirSync(box.path(TASKS));
        writeFileSync(box.path(LOCK), deadLock);
      }));
      expect(readdirSync(box.path(TASKS))).toEqual(['.tco-add.lock']);
      expect(readFileSync(box.path(LOCK), 'utf8')).toBe(deadLock);
    });
  });

  describe('a task folder another program replaces while the add holds the lock', () => {
    /** Run the add with the folder moved away, and a new one put at its path, right after the add's work under the lock. */
    const addWhileReplaced = async (before: () => void = () => undefined) => {
      const real = VaultService.prototype.withLockIn;
      jest.spyOn(VaultService.prototype, 'withLockIn').mockImplementation(async function (this: VaultService, dir, name, fn, timing) {
        before();
        return real.call(this, dir, name, async () => {
          const outcome = await fn();
          renameSync(box.path(TASKS), box.path(`${TASKS}.moved`));
          mkdirSync(box.path(TASKS));
          return outcome;
        }, timing);
      });
      return add('会議', '--date', MON, ...GCAL);
    };
    const stillThere = `tco did not remove ${LOCK}. Check the task folder, then run the command again (it answers with the ` +
      'task when it is there).';

    it('says the add wrote its task, which it did', async () => {
      const run = await addWhileReplaced();

      expect(run.exitCode).toBe(1);
      expect(run.body).toMatchObject({ success: false, code: 'conflict' });
      expect(run.body.error).toBe(`The task folder ${TASKS} was moved, removed or replaced by a link, or could not be looked at, while this add held ` +
        `its lock, after the add wrote its task ${TASKS}/会議.md for ${MARKER_OPTIONS}, so ${stillThere}`);
      expect(readdirSync(box.path(`${TASKS}.moved`))).toEqual(expect.arrayContaining(['.tco-add.lock', '会議.md']));
    });

    it('says nothing was written when the task was already there at the look under the lock', async () => {
      const other = `---\ntarget_date: ${MON}\ntaskId: tc-task-other\nexternal_source: gcal\nexternal_id: abc\n---\n`;
      // Another tco added the same event between this add's first look and its lock.
      const run = await addWhileReplaced(() => writeFileSync(box.path(`${TASKS}/別の名前.md`), other));

      expect(run.exitCode).toBe(1);
      expect(run.body).toMatchObject({ success: false, code: 'conflict' });
      expect(run.body.error).toBe(`The task folder ${TASKS} was moved, removed or replaced by a link, or could not be looked at, while this add held ` +
        `its lock, after the add found ${MARKER_OPTIONS} already on ${MON} in ${TASKS}/別の名前.md and wrote nothing for ` +
        `it, so ${stillThere}`);
      expect(readdirSync(box.path(`${TASKS}.moved`))).toEqual(expect.arrayContaining(['.tco-add.lock', '別の名前.md']));
      expect(readdirSync(box.path(`${TASKS}.moved`))).not.toContain('会議.md');
    });
  });
});
