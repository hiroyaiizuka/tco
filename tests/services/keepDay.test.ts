import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FrontmatterService } from '../../src/services/FrontmatterService';
import { PlannedVaultService } from '../../src/services/PlannedVaultService';
import { TaskEditService, type EditRequest, type EditResult } from '../../src/services/TaskEditService';
import { VaultService } from '../../src/services/VaultService';
import { formatDate } from '../../src/utils/date';
import { WritePlan } from '../../src/utils/writePlan';
import { DAY_MS } from '../birthTime';

const FOLDER = 'TaskChute/Task';
const PATH = `${FOLDER}/会議.md`;
const TASK = ['taskId: a', 'tags: [task]'];
const REMINDER = 'reminder_time: \'09:30\'';

/** LEV-534: where tco's rewrite of a note cannot keep its birth time, the day it was listed on goes into target_date. */
describe('the day of a task whose note tco rewrites', () => {
  const real = process.platform;
  let root: string;
  let file: string;
  let vault: VaultService;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'tco-keep-day-'));
    mkdirSync(join(root, FOLDER), { recursive: true });
    file = join(root, FOLDER, '会議.md');
    vault = new VaultService(root);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    Object.defineProperty(process, 'platform', { value: real });
    rmSync(root, { recursive: true, force: true });
  });

  const on = (platform: string): unknown => Object.defineProperty(process, 'platform', { value: platform });
  /** The birth time tco is given, or the failure of its read: e2e/keep-day.test.ts has the disk's own. */
  const made = (birth: number | Error): unknown =>
    jest.spyOn(vault, 'birthtimeMs').mockImplementation(async () => {
      if (birth instanceof Error) throw birth;
      return birth;
    });
  const note = (keys: string[], eol = '\n'): string => ['---', ...keys, '---', '# 会議', ''].join(eol);
  const put = (keys: string[], eol = '\n'): void => writeFileSync(file, note(keys, eol));
  const text = (): string => readFileSync(file, 'utf8');
  const update = async (updates: Record<string, unknown> = { reminder_time: '09:30' }): Promise<unknown> =>
    new FrontmatterService(vault).updateFrontmatter(PATH, updates, await vault.readNote(PATH));

  const earlier = Date.now() - 2 * DAY_MS;
  const day = formatDate(new Date(earlier));

  describe.each(['linux', 'win32'])('on %s', platform => {
    beforeEach(() => on(platform));

    it('is written after the change itself, in the note\'s line ends', async () => {
      put(TASK, '\r\n');
      made(earlier);

      expect(await update()).toMatchObject({ code: 'target-date-written', path: PATH, targetDate: day });

      expect(text()).toBe(note([...TASK, REMINDER, `target_date: '${day}'`], '\r\n'));
    });

    it.each(['target_date:', 'target_date: \'\'', 'target_date: null'])('replaces a target_date that holds no day (%s)', async empty => {
      put([empty, ...TASK]);
      made(earlier);

      await update();

      expect(text()).toBe(note([`target_date: '${day}'`, ...TASK, REMINDER]));
    });

    it('is the next day for a birth time whose last half millisecond rounds into it, as the plugin reads it', async () => {
      put(TASK);
      made(new Date(2026, 2, 5, 23, 59, 59, 999).getTime() + 0.6);

      expect(await update()).toMatchObject({ targetDate: '2026-03-06' });
    });

    it.each<[what: string, keys: string[], birth: () => number | Error]>([
      ['the note was made today', TASK, () => Date.now()],
      ['the disk keeps no birth time', TASK, () => 0],
      ['tco cannot read the birth time', TASK, () => Object.assign(new Error('EIO'), { code: 'EIO' })],
      ['it has a target_date', [...TASK, 'target_date: 2026-03-05'], () => earlier],
      ['its target_date is no day, so it is on none', [...TASK, 'target_date: someday'], () => earlier],
      ['it is a routine', [...TASK, 'isRoutine: true'], () => earlier],
      ['tco lists it by its createdMillis', [...TASK, `createdMillis: ${earlier}`], () => earlier],
      ['the plugin does not list it as a task', ['taskId: a'], () => earlier],
    ])('is not written when %s', async (_what, keys, birth) => {
      put(keys);
      made(birth());

      expect(await update()).toBeUndefined();

      expect(text()).toBe(note([...keys, REMINDER]));
    });

    it.each<[what: string, keys: string[], updates: Record<string, unknown>]>([
      ['makes it a routine', TASK, { isRoutine: true }],
      ['gives it a day', TASK, { target_date: '2026-03-05' }],
      ['takes its day out', [...TASK, 'target_date: \'2026-03-05\''], { target_date: undefined }],
    ])('is left to the change that %s', async (_what, keys, updates) => {
      put(keys);
      made(earlier);

      expect(await update(updates)).toBeUndefined();

      expect(text()).not.toContain(day);
    });

    // gray-matter, which the lists read by, ends the frontmatter at a line that starts with `---`; tco writes by all of it.
    it.each<[what: string, keys: string[]]>([
      ['a target_date', ['---other: 1', 'target_date: 2026-03-05']],
      ['a routine', ['---other: 1', 'isRoutine: true']],
      ['a createdMillis', ['---other: 1', `createdMillis: ${earlier}`]],
      ['nothing, so the lists would not see the new line', ['---other: 1']],
      ['the rest of a value, so gray-matter cannot read the note', ['memo: "a', '---b"']],
    ])('is not written where the lists\' reading stops before %s', async (_what, keys) => {
      put([...TASK, ...keys]);
      made(earlier);

      expect(await update()).toBeUndefined();

      expect(text()).toBe(note([...TASK, ...keys, REMINDER]));
    });

    describe.each<[shape: string, keys: string[]]>([
      ['is one flow map', ['{taskId: a, tags: [task]}']],
      ['has all its keys indented', TASK.map(line => `  ${line}`)],
      ['ends with "..."', [...TASK, '...']],
    ])('in a note that cannot take the line, as its frontmatter %s', (_shape, keys) => {
      const edit = async (request: EditRequest): Promise<EditResult> => {
        const read = await vault.readNote(PATH);
        const service = new TaskEditService(vault, {} as never, {} as never);
        return service.edit({ taskId: 'a', filePath: PATH, frontmatter: {}, read }, request);
      };

      beforeEach(() => {
        put(keys);
        made(earlier);
      });

      it('leaves a new body to be written alone', async () => {
        const { changed, warnings } = await edit({ body: 'new\n' });

        expect({ changed, warnings }).toEqual({ changed: ['body'], warnings: undefined });
        expect(text()).toBe(['---', ...keys, '---', 'new', ''].join('\n'));
      });

      it('leaves the failure of a change that cannot be written either', async () => {
        await expect(edit({ title: 'new' })).rejects.toMatchObject({ code: 'io_error', message: expect.stringContaining('nothing was written') });

        expect(text()).toBe(note(keys));
      });
    });

    it('is told as done, or as planned under --dry-run, with the day the task keeps', async () => {
      put(TASK);
      const rest = `write target_date ${day} into ${PATH}, so that the task's day stays ${day}. A task without target_date is on the day ` +
        'its file was made, and on this OS this change makes the file new: without target_date, the task\'s day would become today.';
      vault = new PlannedVaultService(root, new WritePlan(true));
      made(earlier);

      expect(await update()).toMatchObject({ message: `tco would ${rest}` });
      expect(text()).toBe(note(TASK));

      vault = new VaultService(root);
      made(earlier);

      expect(await update()).toMatchObject({ message: `tco ${rest.replace('write', 'wrote')}` });
    });

    it('writes nothing when nothing else changes', async () => {
      put([...TASK, REMINDER]);
      made(earlier);

      expect(await update()).toBeUndefined();

      expect(text()).toBe(note([...TASK, REMINDER]));
    });

    it('is not left alone in the note when the write fails', async () => {
      put(TASK);
      made(earlier);
      jest.spyOn(fsp, 'rename').mockRejectedValueOnce(Object.assign(new Error('EACCES'), { code: 'EACCES' }));

      await expect(update()).rejects.toMatchObject({ code: 'EACCES' });

      expect(text()).toBe(note(TASK));
      expect(readdirSync(join(root, FOLDER))).toHaveLength(1);
    });

    it('does not go over what another writer saved meanwhile', async () => {
      put(TASK);
      jest.spyOn(vault, 'birthtimeMs').mockImplementation(async () => {
        writeFileSync(file, 'Obsidian');
        return earlier;
      });

      await expect(update()).rejects.toMatchObject({ code: 'conflict' });

      expect(text()).toBe('Obsidian');
    });
  });

  it('is not written on macOS, where the rewrite keeps the birth time', async () => {
    on('darwin');
    put(TASK);
    made(earlier);

    expect(await update()).toBeUndefined();

    expect(text()).toBe(note([...TASK, REMINDER]));
  });
});
