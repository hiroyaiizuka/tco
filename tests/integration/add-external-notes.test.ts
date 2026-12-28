import fs, { chmodSync } from 'node:fs';
import { TaskLoaderService } from '../../src/services/TaskLoaderService';
import { VaultService } from '../../src/services/VaultService';
import { processFrontMatter } from '../../src/utils/obsidianFrontmatter';
import { itWithPosixPermissions } from '../permissions';
import { ExecutionSandbox } from './execution-sandbox';
import { cli, diskTree, markedNotes, TASKS } from './externalHarness';

const MON = '2026-12-14';

type Row = Record<string, unknown>;

/** What tco add's lookup makes of the notes in the task folder: the marker as Obsidian reads it, or no answer. */
describe('tco add --source / --source-id: the notes it looks through', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

  const add = (id: string) => cli(box, 'add', '予定', '--date', MON, '--source', 'gcal', '--source-id', id);
  const rowOf = async (taskId: string): Promise<Row | undefined> =>
    ((await cli(box, 'list', MON)).body.tasks as Row[]).find(row => row.taskId === taskId);
  const note = (lines: string[]): string => ['---', `target_date: ${MON}`, 'taskId: tc-task-hand', ...lines, '---', '', '# 手', ''].join('\n');

  describe('a note it cannot read', () => {
    // The I/O test below makes the read fail on Windows too.
    itWithPosixPermissions('stops the add with io_error, naming it and writing nothing; tco list still skips it', async () => {
      const created = await add('abc');
      const before = diskTree(box);
      chmodSync(box.path(created.body.filePath as string), 0o000);

      const again = await add('abc');
      const list = await cli(box, 'list', MON);
      chmodSync(box.path(created.body.filePath as string), 0o644);

      expect(again.exitCode).toBe(1);
      expect(again.body).toMatchObject({ success: false, code: 'io_error' });
      expect(again.body.error).toContain(`tco could not read ${TASKS}/予定.md (`);
      expect(again.body.error).toContain(`so tco cannot tell whether --source gcal --source-id abc is already on ${MON}; nothing was written.`);
      expect(diskTree(box)).toEqual(before);
      expect(list.exitCode).toBeUndefined();
      expect((list.body.tasks as Row[]).map(row => row.filePath)).toEqual([`${TASKS}/routine-task.md`]);
      expect(markedNotes(box, 'gcal', 'abc')).toEqual([`${TASKS}/予定.md`]);
    });

    it('stops the add with io_error on any other read failure (I/O), writing nothing', async () => {
      await box.write(`${TASKS}/壊れたディスク.md`, note([]));
      const real = VaultService.prototype.readFileBytes;
      jest.spyOn(VaultService.prototype, 'readFileBytes').mockImplementation(async function (this: VaultService, path) {
        if (path.endsWith('壊れたディスク.md')) throw Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' });
        return real.call(this, path);
      });
      const before = diskTree(box);

      const run = await add('abc');

      expect(run.body).toMatchObject({ success: false, code: 'io_error' });
      expect(run.body.error).toContain(`${TASKS}/壊れたディスク.md (EIO: i/o error, read)`);
      expect(diskTree(box)).toEqual(before);
    });

    it('is passed over when it was removed between the listing and the read', async () => {
      const real = VaultService.prototype.listMarkdownFiles;
      jest.spyOn(VaultService.prototype, 'listMarkdownFiles').mockImplementation(async function (this: VaultService, ...args) {
        return [...await real.apply(this, args), `${TASKS}/消えた.md`];
      });

      const run = await add('abc');

      expect(run.body).toMatchObject({ success: true, alreadyExists: false });
    });
  });

  describe('the marker as Obsidian reads the note, after a BOM', () => {
    it.each([
      ['keys written with escapes ("external\\x5fsource")', ['"external\\x5fsource": gcal', '"external\\x5fid": abc'], 'abc'],
      ['an unquoted 123_456 after a BOM', ['external_source: gcal', 'external_id: 123_456'], '123_456', '\uFEFF'],
      ['an unquoted 0b101 after a BOM', ['external_source: gcal', 'external_id: 0b101'], '0b101', '\uFEFF'],
    ])('finds the task with %s', async (_case, lines, id, bom = '') => {
      await box.write(`${TASKS}/手.md`, `${bom}${note(lines)}`);
      const before = diskTree(box);

      const run = await add(id);

      expect(run.body).toMatchObject({ success: true, alreadyExists: true, taskId: 'tc-task-hand', externalId: id });
      expect(diskTree(box)).toEqual(before);
      expect(await rowOf('tc-task-hand')).toMatchObject({ externalSource: 'gcal', externalId: id });
    });

    it('shows the marker written with escaped keys in tco show, as tco list and the add read it', async () => {
      await box.write(`${TASKS}/手.md`, note(['"external\\x5fsource": gcal', '"external\\x5fid": foo']));

      const shown = await cli(box, 'show', 'tc-task-hand');

      expect(shown.body).toMatchObject({ success: true, externalSource: 'gcal', externalId: 'foo' });
    });

    it('takes an unquoted 0o17 for the number YAML 1.2 reads, so no marker: the add makes a task', async () => {
      await box.write(`${TASKS}/手.md`, `\uFEFF${note(['external_source: gcal', 'external_id: 0o17'])}`);

      const run = await add('0o17');

      expect(run.body).toMatchObject({ success: true, alreadyExists: false, externalId: '0o17' });
      expect(await rowOf('tc-task-hand')).toMatchObject({ externalSource: null, externalId: null });
    });

    it.each(['123_457', '0o16', 'abc'])('stops the add when Obsidian cannot read a frontmatter with marker lines (id %s), writing nothing', async id => {
      await box.write(`${TASKS}/手.md`, note(['note: "x"#c', 'external_source: gcal', `external_id: ${id}`]));
      const before = diskTree(box);

      const run = await add(id);

      expect(run.exitCode).toBe(1);
      expect(run.body).toMatchObject({ success: false, code: 'io_error' });
      expect(run.body.error).toBe(`tco cannot read the frontmatter of ${TASKS}/手.md the way Obsidian does, and it may hold ` +
        `external_source and external_id, so tco cannot tell whether --source gcal --source-id ${id} is already on ${MON}; ` +
        'nothing was written. Fix the frontmatter (for example in Obsidian) and run the command again.');
      expect(diskTree(box)).toEqual(before);
      expect(await rowOf('tc-task-hand')).toMatchObject({ externalSource: null, externalId: null });
    });

    it('is not stopped by a frontmatter Obsidian cannot read that holds neither "external_" nor an escape', async () => {
      await box.write(`${TASKS}/手.md`, note(['note: "x"#c']));

      expect((await add('abc')).body).toMatchObject({ success: true, alreadyExists: false });
    });
  });

  describe('a note holding the marker that tco\'s task reader and Obsidian read other keys from', () => {
    const cut = (keyLines: string[]): string => ['---', 'taskId: tc-task-hand', ...keyLines, '---', '', '# 手', ''].join('\n');

    it.each([
      ['"---other: 1" before target_date, so gray-matter loses the day', ['---other: 1', `target_date: ${MON}`, 'external_source: gcal', 'external_id: foo']],
      ['"---other: 1" after target_date', [`target_date: ${MON}`, '---other: 1', 'external_source: gcal', 'external_id: foo']],
    ])('stops the add with io_error, naming it and writing nothing: %s', async (_case, keyLines) => {
      await box.write(`${TASKS}/手.md`, cut(keyLines));
      const before = diskTree(box);

      const run = await add('foo');

      expect(run.exitCode).toBe(1);
      expect(run.body).toMatchObject({ success: false, code: 'io_error' });
      expect(run.body.error).toBe(`tco cannot read the frontmatter of ${TASKS}/手.md the way Obsidian does, and it may hold ` +
        `external_source and external_id, so tco cannot tell whether --source gcal --source-id foo is already on ${MON}; ` +
        'nothing was written. Fix the frontmatter (for example in Obsidian) and run the command again.');
      expect(diskTree(box)).toEqual(before);
    });

    it('does not stop the add of another item', async () => {
      await box.write(`${TASKS}/手.md`, cut(['---other: 1', `target_date: ${MON}`, 'external_source: gcal', 'external_id: foo']));

      expect((await add('other')).body).toMatchObject({ success: true, alreadyExists: false });
    });

    it('finds the note when only keys that are no plain name read apart (a date, a number)', async () => {
      await box.write(`${TASKS}/手.md`, cut([`target_date: ${MON}`, '2026-12-13: called back', '010: x', 'external_source: gcal', 'external_id: foo']));

      expect((await add('foo')).body).toMatchObject({ success: true, alreadyExists: true, filePath: `${TASKS}/手.md` });
    });

    it('does not stop the add for a note both read alike without target_date', async () => {
      await box.write(`${TASKS}/手.md`, cut(['external_source: gcal', 'external_id: foo']));

      expect((await add('foo')).body).toMatchObject({ success: true });
    });
  });

  describe('a task folder it cannot list', () => {
    const failing = <F extends (...args: never[]) => unknown>(name: 'statSync' | 'readdirSync', folder: string): void => {
      const real = fs[name] as unknown as F;
      jest.spyOn(fs, name).mockImplementation(((path: string, ...rest: never[]) => {
        if (String(path) === box.path(folder)) throw Object.assign(new Error(`EIO: i/o error, ${name}`), { code: 'EIO' });
        return real(...[path, ...rest] as never[]);
      }) as never);
    };
    afterEach(() => jest.restoreAllMocks());

    it('stops the add with io_error when the task folder cannot be looked at, not taking it for an empty one', async () => {
      await add('abc');
      const before = diskTree(box);
      failing('statSync', TASKS);

      const again = await add('abc');
      const list = await cli(box, 'list', MON);
      jest.restoreAllMocks();

      expect(again.exitCode).toBe(1);
      expect(again.body).toMatchObject({ success: false, code: 'io_error' });
      expect(again.body.error).toBe(`tco could not list ${TASKS} (EIO: i/o error, statSync), so tco cannot tell whether ` +
        `--source gcal --source-id abc is already on ${MON}; nothing was written. Make the folder readable and run the command again.`);
      expect(diskTree(box)).toEqual(before);
      expect(list.exitCode).toBeUndefined();
    });

    it('stops the add when the other spelling of the task folder holds notes it cannot list, not choosing this one for it', async () => {
      const plural = 'TaskChute/Tasks';
      await box.write(`${plural}/予定.md`, note(['external_source: gcal', 'external_id: abc']));
      expect((await add('abc')).body).toMatchObject({ success: true, alreadyExists: true });
      const before = diskTree(box);
      failing('readdirSync', plural);

      const again = await add('abc');
      jest.restoreAllMocks();

      expect(again.body).toMatchObject({ success: false, code: 'io_error' });
      expect(again.body.error).toContain(`tco could not list ${plural} (EIO: i/o error, readdirSync)`);
      expect(diskTree(box)).toEqual(before);
    });
  });

  describe.each(['\uFFFE', '\uFFFF'])('an id with %j, which the plugin writes back unescaped', char => {
    const id = `a${char}b`;
    const rewriteAsThePlugin = async (path: string): Promise<void> => {
      await box.write(path, processFrontMatter(await box.readText(path), frontmatter => {
        frontmatter.estimatedMinutes = 30;
      }));
    };

    it('stops the add, writing nothing, once tco can no longer parse the rewritten note that holds it', async () => {
      const created = await add(id);
      await rewriteAsThePlugin(created.body.filePath as string);
      expect(await box.readText(created.body.filePath as string)).toContain(`external_id: ${id}`);
      const before = diskTree(box);

      const again = await add(id);

      expect(again.body).toMatchObject({ success: false, code: 'io_error' });
      expect(again.body.error).toContain(`tco cannot read the frontmatter of ${TASKS}/予定.md the way Obsidian does`);
      expect(diskTree(box)).toEqual(before);
    });

    it('does not stop the add of another item', async () => {
      const created = await add(id);
      await rewriteAsThePlugin(created.body.filePath as string);

      expect((await add('abc')).body).toMatchObject({ success: true, alreadyExists: false });
    });
  });

  describe('a note holding the marker whose day tco cannot work out', () => {
    const failDayOf = (filePath: string): void => {
      const isDueOn = TaskLoaderService.prototype.isDueOn;
      jest.spyOn(TaskLoaderService.prototype, 'isDueOn').mockImplementation(function (this: TaskLoaderService, task, ...rest) {
        if (task.filePath === filePath) throw new Error('routine_week is not a week');
        return isDueOn.call(this, task, ...rest);
      });
    };
    afterEach(() => jest.restoreAllMocks());

    it('stops the add with io_error, naming it and writing nothing', async () => {
      const created = await add('abc');
      const before = diskTree(box);
      failDayOf(created.body.filePath as string);

      const again = await add('abc');

      expect(again.exitCode).toBe(1);
      expect(again.body).toMatchObject({ success: false, code: 'io_error' });
      expect(again.body.error).toBe(`tco cannot tell which day ${TASKS}/予定.md is on (routine_week is not a week), and it holds ` +
        `--source gcal --source-id abc, so tco cannot tell whether that is already on ${MON}; nothing was written. Fix the ` +
        'note\'s frontmatter and run the command again.');
      expect(diskTree(box)).toEqual(before);
    });

    it('does not stop the add of another item', async () => {
      const created = await add('abc');
      failDayOf(created.body.filePath as string);

      expect((await add('other')).body).toMatchObject({ success: true, alreadyExists: false });
    });
  });
});
