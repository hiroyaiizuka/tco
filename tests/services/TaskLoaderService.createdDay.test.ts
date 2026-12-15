import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DayStateService } from '../../src/services/DayStateService';
import { FrontmatterService } from '../../src/services/FrontmatterService';
import { findMarkedTask } from '../../src/services/markedTask';
import { PathService } from '../../src/services/PathService';
import { SettingsService } from '../../src/services/SettingsService';
import { TaskLoaderService } from '../../src/services/TaskLoaderService';
import { VaultService } from '../../src/services/VaultService';
import { formatDate } from '../../src/utils/date';

// LEV-516: the plugin lists a task without target_date on the local day of its file's birth time, as Obsidian's
// adapter.stat reports it (ctime: Math.round(birthtimeMs)). The birth times here are stubbed per note, so the day
// boundary and a failed read do not depend on the machine's clock or file system.

const FIXTURE_VAULT = resolve(__dirname, '../fixtures/vault');
const TASKS = 'TaskChute/Task';
const noExecutions = { loadExecutionsForDate: async () => [] } as never;
const noRunning = { loadForDate: async () => [] } as never;

const local = (y: number, m: number, d: number, h = 12, min = 0, s = 0, ms = 0): number => new Date(y, m - 1, d, h, min, s, ms).getTime();
const MAR_5 = '2026-03-05';
const MAR_6 = '2026-03-06';

/**
 * A vault whose notes have the birth times given here (an Error is a failed stat) and fail the reads given here; any
 * other note as on disk.
 */
class StubbedBirthVault extends VaultService {
  readonly asked: string[] = [];
  constructor(root: string, private readonly births: Map<string, number | Error>, private readonly failedReads: Map<string, Error>) {
    super(root);
  }

  override async readFileBytes(vaultRelativePath: string): Promise<Buffer> {
    const failed = this.failedReads.get(vaultRelativePath);
    if (failed) throw failed;
    return super.readFileBytes(vaultRelativePath);
  }

  override async birthtimeMs(vaultRelativePath: string): Promise<number> {
    this.asked.push(vaultRelativePath);
    const birth = this.births.get(vaultRelativePath);
    if (birth instanceof Error) throw birth;
    return birth ?? super.birthtimeMs(vaultRelativePath);
  }
}

const note = (lines: string[]): string => ['---', ...lines, '---', '', '# Note', ''].join('\n');

describe('TaskLoaderService: the day a task without target_date is on', () => {
  let root: string;
  let vaultPath: string;
  const births = new Map<string, number | Error>();
  const failedReads = new Map<string, Error>();
  let vault: StubbedBirthVault;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'tco-created-day-'));
    vaultPath = join(root, 'vault');
    await cp(FIXTURE_VAULT, vaultPath, { recursive: true });
    births.clear();
    failedReads.clear();
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const put = async (name: string, lines: string[], birth?: number | Error): Promise<string> => {
    const path = `${TASKS}/${name}.md`;
    await writeFile(join(vaultPath, path), note(lines), 'utf-8');
    if (birth !== undefined) births.set(path, birth);
    return path;
  };

  const loader = async (): Promise<TaskLoaderService> => {
    vault = new StubbedBirthVault(vaultPath, births, failedReads);
    const settings = new SettingsService(vault);
    await settings.loadSettings();
    const paths = new PathService(settings.getSettings(), vault);
    return new TaskLoaderService(vault, paths, new FrontmatterService(vault), new DayStateService(vault, paths), settings, noExecutions, noRunning);
  };

  const listedOn = async (dateKey: string): Promise<string[]> =>
    (await (await loader()).loadTasksForDate(dateKey)).map(i => i.task.taskId ?? i.task.filePath);

  it('takes the local day of the birth time rounded to the millisecond, as Obsidian reports it', async () => {
    await put('late', ['taskId: late', 'tags: [task]'], local(2026, 3, 5, 23, 59, 59, 999) + 0.4);
    await put('rounded', ['taskId: rounded', 'tags: [task]'], local(2026, 3, 5, 23, 59, 59, 999) + 0.5);
    await put('midnight', ['taskId: midnight', 'tags: [task]'], local(2026, 3, 6, 0, 0, 0, 0));

    const mar5 = await listedOn(MAR_5);
    const mar6 = await listedOn(MAR_6);

    expect(mar5).toContain('late');
    expect(mar5).not.toContain('rounded');
    expect(mar6).toEqual(expect.arrayContaining(['rounded', 'midnight']));
    expect(mar6).not.toContain('late');
  });

  it('lists only what the plugin takes for a task: #task in the note, task in tags, or an estimate', async () => {
    const day = local(2026, 3, 5);
    await put('tagged', ['taskId: tagged', 'tags: [task]'], day);
    await put('hashtag', ['taskId: hashtag', 'note: "#task"'], day);
    await put('estimated', ['taskId: estimated', 'estimatedMinutes: 30'], day);
    await put('memo', ['taskId: memo', 'tags: [memo]'], day);

    const listed = await listedOn(MAR_5);

    expect(listed).toEqual(expect.arrayContaining(['tagged', 'hashtag', 'estimated']));
    expect(listed).not.toContain('memo');
  });

  it('keeps the other rules: a target_date wins, one the plugin reads as set but is no date lists nowhere, createdMillis comes first', async () => {
    const day = local(2026, 3, 5);
    await put('dated', ['taskId: dated', 'tags: [task]', 'target_date: "2026-03-07"'], day);
    await put('someday', ['taskId: someday', 'tags: [task]', 'target_date: someday'], day);
    await put('empty-date', ['taskId: empty-date', 'tags: [task]', 'target_date: ""'], day);
    await put('created', ['taskId: created', 'tags: [task]', `createdMillis: ${local(2026, 3, 6)}`], day);

    const mar5 = await listedOn(MAR_5);
    const mar6 = await listedOn(MAR_6);

    expect(mar5).toContain('empty-date');
    expect(mar5).not.toContain('dated');
    expect([...mar5, ...mar6]).not.toContain('someday');
    expect(mar6).toContain('created');
    expect(mar5).not.toContain('created');
    expect(await listedOn('2026-03-07')).toContain('dated');
    expect(vault.asked).toEqual([`${TASKS}/empty-date.md`]);
  });

  it('leaves routines to their rules and reads no birth time for them', async () => {
    const day = local(2026, 3, 5);
    await put('daily', ['taskId: daily', 'tags: [task]', 'isRoutine: true', 'routine_type: daily', 'routine_start: "2026-03-07"'], day);
    await put('paused', ['taskId: paused', 'tags: [task]', 'isRoutine: true', 'routine_type: daily', 'routine_enabled: false'], day);

    expect((await listedOn(MAR_5)).filter(id => id === 'daily' || id === 'paused')).toEqual([]);
    expect(vault.asked).toEqual([]);
  });

  it('lists a note whose birth time it cannot read on no day, and the rest as usual', async () => {
    await put('unreadable', ['taskId: unreadable', 'tags: [task]'], Object.assign(new Error('EIO: i/o error, stat'), { code: 'EIO' }));
    await put('readable', ['taskId: readable', 'tags: [task]'], local(2026, 3, 5));

    const listed = await listedOn(MAR_5);

    expect(listed).toContain('readable');
    expect(listed).not.toContain('unreadable');
  });

  it('puts a note on the local day of time 0 where the file system keeps no birth time, as Obsidian does', async () => {
    await put('no-birth', ['taskId: no-birth', 'tags: [task]'], 0);

    expect(await listedOn(MAR_5)).not.toContain('no-birth');
    expect(await listedOn(formatDate(new Date(0)))).toContain('no-birth');
  });

  describe('the marked add\'s lookup (strict)', () => {
    const MARKER = { source: 'gcal', id: 'g-1' };
    const marked = ['tags: [task]', 'external_source: gcal', 'external_id: g-1'];

    it('finds the marked note on the day its file was made, and on no other day', async () => {
      await put('meeting', ['taskId: meeting', ...marked], local(2026, 3, 5));

      expect(await findMarkedTask(await loader(), MARKER, MAR_5, new Date(local(2026, 3, 5)))).toMatchObject({ task: { taskId: 'meeting' } });
      expect(await findMarkedTask(await loader(), MARKER, MAR_6, new Date(local(2026, 3, 6)))).toBeNull();
    });

    it('stops with io_error, naming the note, when it cannot read the birth time of the marked note', async () => {
      await put('meeting', ['taskId: meeting', ...marked], Object.assign(new Error('EIO: i/o error, stat'), { code: 'EIO' }));

      await expect(findMarkedTask(await loader(), MARKER, MAR_5, new Date(local(2026, 3, 5)))).rejects.toMatchObject({
        code: 'io_error',
        message: `tco could not read when ${TASKS}/meeting.md was made (EIO: i/o error, stat); with no target_date, that is ` +
          'the day the plugin lists it on, so tco cannot tell whether --source gcal --source-id g-1 is already on 2026-03-05; ' +
          'nothing was written. Check that the note is there and readable, and run the command again.',
      });
    });

    it.each(['ENOENT', 'ENOTDIR'])('takes a marked note gone after its read (%s) as not there', async code => {
      await put('meeting', ['taskId: meeting', ...marked], Object.assign(new Error(`${code}: stat`), { code }));

      expect(await findMarkedTask(await loader(), MARKER, MAR_5, new Date(local(2026, 3, 5)))).toBeNull();
    });

    it.each(['ENOENT', 'ENOTDIR'])('takes a marked note gone before its read (%s) as not there too', async code => {
      const path = await put('meeting', ['taskId: meeting', ...marked], local(2026, 3, 5));
      failedReads.set(path, Object.assign(new Error(`${code}: open`), { code }));

      expect(await findMarkedTask(await loader(), MARKER, MAR_5, new Date(local(2026, 3, 5)))).toBeNull();
    });

    it('does not stop for a birth time it does not need: another marker, or a note with target_date', async () => {
      await put('other', ['taskId: other', 'tags: [task]', 'external_source: gcal', 'external_id: g-2'], new Error('EIO'));
      await put('dated', ['taskId: dated', 'target_date: "2026-03-05"', ...marked], new Error('EIO'));

      expect(await findMarkedTask(await loader(), MARKER, MAR_5, new Date(local(2026, 3, 5)))).toMatchObject({ task: { taskId: 'dated' } });
    });
  });
});
