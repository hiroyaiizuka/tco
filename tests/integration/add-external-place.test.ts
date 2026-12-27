import fs, { chmodSync, mkdirSync, symlinkSync } from 'node:fs';
import { SETTINGS_PATH } from '../../src/services/SettingsService';
import { itWithPosixPermissions } from '../permissions';
import type { CommandRun } from './execution-sandbox';
import { ExecutionSandbox } from './execution-sandbox';
import { cli, diskTree, TASKS } from './externalHarness';

const MON = '2026-12-14';
const MARKER_OPTIONS = '--source gcal --source-id abc';
/** Windows makes a symbolic link only with a privilege. */
const posixOnly = process.platform === 'win32' ? it.skip : it;

/** Where tco add's lookup looks: the plugin's settings, the task folder it chooses, and what it lists there. */
describe('tco add --source / --source-id: where the lookup looks', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

  const add = (...more: string[]) => cli(box, 'add', '予定', '--date', MON, ...more);
  const addMarked = () => add('--source', 'gcal', '--source-id', 'abc');
  /** What came of a marked add: the note it found, or the code it stopped with. */
  const outcome = (run: CommandRun): string =>
    (run.body.success ? `${run.body.alreadyExists ? 'found' : 'made'} ${run.body.filePath}` : `${run.body.code}`);
  const cannotTell = `so tco cannot tell whether ${MARKER_OPTIONS} is already on ${MON}; nothing was written.`;

  describe('the task folder it chooses (TaskChute/Task, the older spelling, with no folderNames in the settings)', () => {
    /** `name` fails with EIO for `folder` the `nth` time it is called there (1-based), and only that once. */
    const failOnce = (name: 'statSync' | 'readdirSync' | 'realpathSync', folder: string, nth: number): void => {
      const real = fs[name] as (...args: unknown[]) => unknown;
      let calls = 0;
      jest.spyOn(fs, name).mockImplementation(((path: unknown, ...rest: unknown[]) => {
        if (String(path) === box.path(folder) && ++calls === nth) throw Object.assign(new Error(`EIO: i/o error, ${name}`), { code: 'EIO' });
        return real(path, ...rest);
      }) as never);
    };

    it.each([1, 2, 3])('never adds the item again when one stat of the folder fails (call %i)', async nth => {
      expect((await addMarked()).body).toMatchObject({ success: true, filePath: `${TASKS}/予定.md` });
      const before = diskTree(box);
      failOnce('statSync', TASKS, nth);

      const again = await addMarked();
      jest.restoreAllMocks();

      expect(['io_error', `found ${TASKS}/予定.md`]).toContain(outcome(again));
      expect(diskTree(box)).toEqual(before);
    });

    it.each([1, 2])('never adds the item again when one listing of the folder fails beside an empty TaskChute/Tasks (call %i)', async nth => {
      await addMarked();
      mkdirSync(box.path('TaskChute/Tasks'));
      const before = diskTree(box);
      failOnce('readdirSync', TASKS, nth);

      const again = await addMarked();
      jest.restoreAllMocks();

      expect(['io_error', `found ${TASKS}/予定.md`]).toContain(outcome(again));
      expect(diskTree(box)).toEqual(before);
    });

    it('names the folder it could not look at when choosing', async () => {
      await addMarked();
      failOnce('statSync', TASKS, 1);

      const again = await addMarked();
      jest.restoreAllMocks();

      expect(again.body.error).toBe(`tco could not list ${TASKS} (EIO: i/o error, statSync), ${cannotTell} Make the folder ` +
        'readable and run the command again.');
    });

    it('names the folder when only a dry run resolves its path again and cannot, writing nothing', async () => {
      await addMarked();
      const before = diskTree(box);
      failOnce('realpathSync', 'TaskChute', 2);

      const planned = await add('--source', 'gcal', '--source-id', 'abc', '--dry-run');
      jest.restoreAllMocks();

      expect(planned.body).toMatchObject({ success: false, code: 'io_error' });
      expect(planned.body.error).toBe(`tco could not list TaskChute/Tasks (EIO: i/o error, realpathSync), ${cannotTell} Make the ` +
        'folder readable and run the command again.');
      expect(diskTree(box)).toEqual(before);
    });

    it('names the folder when tco cannot resolve its path in the vault, writing nothing', async () => {
      await addMarked();
      const before = diskTree(box);
      const real = fs.realpathSync;
      jest.spyOn(fs, 'realpathSync').mockImplementation(((path: fs.PathLike, ...rest: never[]) => {
        if (String(path) === box.path(TASKS)) throw Object.assign(new Error('EIO: i/o error, realpath'), { code: 'EIO' });
        return real(path, ...rest);
      }) as never);

      const again = await addMarked();
      jest.restoreAllMocks();

      expect(again.body).toMatchObject({ success: false, code: 'io_error' });
      expect(again.body.error).toBe(`tco could not list ${TASKS} (EIO: i/o error, realpath), ${cannotTell} Make the folder ` +
        'readable and run the command again.');
      expect(diskTree(box)).toEqual(before);
    });
  });

  describe('the plugin settings that place the task folder (TaskChute under Work)', () => {
    const WORK = 'Work/TaskChute/Tasks';
    const settings = JSON.stringify({ locationMode: 'specifiedFolder', specifiedFolder: 'Work' });
    beforeEach(() => box.write(SETTINGS_PATH, settings));

    const expectStopped = (run: CommandRun, reason: string): void => {
      expect(run.exitCode).toBe(1);
      expect(run.body).toMatchObject({ success: false, code: 'io_error' });
      expect(run.body.error).toContain(`tco could not read ${SETTINGS_PATH} (${reason}`);
      expect(run.body.error).toContain(`), which says where the task folder is, ${cannotTell} Make the file readable, as valid ` +
        'JSON in UTF-8, and run the command again.');
    };

    // On Windows, the test below of a settings file that is not JSON runs in place of these two.
    itWithPosixPermissions('stops the add when the settings file cannot be read, not looking in the default place', async () => {
      expect((await addMarked()).body).toMatchObject({ success: true, filePath: `${WORK}/予定.md` });
      const before = diskTree(box);
      chmodSync(box.path(SETTINGS_PATH), 0o000);

      const again = await addMarked();
      const list = await cli(box, 'list', MON);
      chmodSync(box.path(SETTINGS_PATH), 0o644);

      expectStopped(again, 'EACCES');
      expect(diskTree(box)).toEqual(before);
      expect(list.exitCode).toBeUndefined();
    });

    itWithPosixPermissions('stops the add when tco cannot tell whether the settings file is there', async () => {
      await addMarked();
      const before = diskTree(box);
      chmodSync(box.path('.obsidian/plugins/taskchute-plus'), 0o000);

      const again = await addMarked();
      chmodSync(box.path('.obsidian/plugins/taskchute-plus'), 0o755);

      expectStopped(again, 'EACCES');
      expect(diskTree(box)).toEqual(before);
    });

    it('stops the add when the settings file is not JSON; other commands and an add without a marker go on with the defaults', async () => {
      await addMarked();
      await box.write(SETTINGS_PATH, '{"locationMode": "specifiedFolder",');
      const before = diskTree(box);

      const again = await addMarked();
      expectStopped(again, 'Expected');
      expect(diskTree(box)).toEqual(before);

      expect((await cli(box, 'list', MON)).exitCode).toBeUndefined();
      expect((await add()).body).toMatchObject({ success: true, filePath: `${TASKS}/予定.md` });
    });

    it('names the settings file when tco cannot resolve its path in the vault, writing nothing', async () => {
      await addMarked();
      const before = diskTree(box);
      const real = fs.realpathSync;
      jest.spyOn(fs, 'realpathSync').mockImplementation(((path: fs.PathLike, ...rest: never[]) => {
        if (String(path) === box.path(SETTINGS_PATH)) throw Object.assign(new Error('EIO: i/o error, realpath'), { code: 'EIO' });
        return real(path, ...rest);
      }) as never);

      const again = await addMarked();
      jest.restoreAllMocks();

      expect(again.body).toMatchObject({ success: false, code: 'io_error' });
      expect(again.body.error).toBe(`tco could not look for ${SETTINGS_PATH} (EIO: i/o error, realpath), which says where the ` +
        'task folder is; nothing was written. Make the folders on its path readable and run the command again.');
      expect(diskTree(box)).toEqual(before);
    });

    it('goes on with the defaults when there is no settings file, as when it was never written', async () => {
      fs.unlinkSync(box.path(SETTINGS_PATH));

      expect((await addMarked()).body).toMatchObject({ success: true, alreadyExists: false, filePath: `${TASKS}/予定.md` });
      expect((await addMarked()).body).toMatchObject({ success: true, alreadyExists: true, filePath: `${TASKS}/予定.md` });
    });

    it('goes on with the defaults for a settings file that is JSON but no object, as the plugin reads it', async () => {
      await box.write(SETTINGS_PATH, 'null');

      expect((await addMarked()).body).toMatchObject({ success: true, filePath: `${TASKS}/予定.md` });
    });
  });

  describe('a link in the task folder, which tco does not follow and Obsidian may', () => {
    const real = `---\ntarget_date: ${MON}\ntaskId: tc-task-real\nexternal_source: gcal\nexternal_id: abc\n---\n`;

    posixOnly('stops the add when a link to a note holding the marker is there, naming it', async () => {
      await box.write('Notes/本物.md', real);
      symlinkSync(box.path('Notes/本物.md'), box.path(`${TASKS}/リンク.md`));
      const before = diskTree(box);

      const run = await addMarked();
      const list = await cli(box, 'list', MON);

      expect(run.exitCode).toBe(1);
      expect(run.body).toMatchObject({ success: false, code: 'io_error' });
      expect(run.body.error).toBe(`${TASKS}/リンク.md is a link, which tco does not follow and Obsidian may, ${cannotTell} Put ` +
        `the note or folder itself there, or move the link out of ${TASKS}, and run the command again.`);
      expect(diskTree(box)).toEqual(before);
      expect((list.body.tasks as Array<Record<string, unknown>>).map(row => row.filePath)).toEqual([`${TASKS}/routine-task.md`]);
    });

    posixOnly('stops the add for a link to a folder too', async () => {
      await box.write('Notes/本物.md', real);
      symlinkSync(box.path('Notes'), box.path(`${TASKS}/リンクのフォルダ`));

      expect(outcome(await addMarked())).toBe('io_error');
    });

    posixOnly('passes over a link that leads to no note: to an image, or to nothing', async () => {
      await box.write('Notes/logo.png', 'png');
      symlinkSync(box.path('Notes/logo.png'), box.path(`${TASKS}/logo.png`));
      symlinkSync(box.path('Notes/消えた.md'), box.path(`${TASKS}/消えた.md`));

      expect(outcome(await addMarked())).toBe(`made ${TASKS}/予定.md`);
    });

    posixOnly('passes over a hidden link, as tco and the plugin skip a hidden name', async () => {
      await box.write('Notes/本物.md', real);
      symlinkSync(box.path('Notes/本物.md'), box.path(`${TASKS}/.リンク.md`));

      expect(outcome(await addMarked())).toBe(`made ${TASKS}/予定.md`);
    });
  });
});
