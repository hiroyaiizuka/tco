import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { editCommand, type EditOptions } from '../../src/commands/edit';
import type { ServiceContainer } from '../../src/cli';
import type { EditResult, NoteFields } from '../../src/services/TaskEditService';

const TASK_ID = 'tc-task-edit-001';
const FIELDS: NoteFields = { title: null, scheduledTime: '09:00', estimatedMinutes: null, project: null, bodyLength: 14, bodyHead: ['# Old'] };

function services(result?: Partial<EditResult>) {
  const edit = jest.fn().mockResolvedValue({
    taskId: TASK_ID, filePath: 'TaskChute/Task/old.md', changed: [], before: FIELDS, after: FIELDS, ...result,
  });
  return { container: { taskEditService: { edit } } as unknown as ServiceContainer, edit };
}

describe('editCommand', () => {
  let exit: jest.SpyInstance;
  let log: jest.SpyInstance;
  let error: jest.SpyInstance;
  let dir: string;

  beforeEach(() => {
    exit = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    log = jest.spyOn(console, 'log').mockImplementation(() => {});
    error = jest.spyOn(console, 'error').mockImplementation(() => {});
    dir = mkdtempSync(join(tmpdir(), 'tco-edit-'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  async function run(options: Omit<EditOptions, 'json'>, json = true, stdin = '') {
    const { container, edit } = services();
    await editCommand(container, TASK_ID, { json, ...options }, async () => stdin);
    return edit;
  }

  function jsonError(): string {
    expect(exit).toHaveBeenCalledWith(1);
    const out = JSON.parse(log.mock.calls[0][0] as string) as { success: boolean; error: string };
    expect(out.success).toBe(false);
    return out.error;
  }

  it.each([
    ['time', { time: false as const, given: new Set(['time', 'no-time']) }],
    ['estimate', { estimate: false as const, given: new Set(['estimate', 'no-estimate']) }],
    ['project', { project: false as const, given: new Set(['project', 'no-project']) }],
  ])('refuses --%s with its --no- form and reads nothing', async (name, options) => {
    const edit = await run(options);

    expect(jsonError()).toBe(`--${name} and --no-${name} cannot be used together.`);
    expect(edit).not.toHaveBeenCalled();
  });

  it('refuses no field at all, and shows the help in human output', async () => {
    const edit = await run({ help: 'Usage: tco edit [options] <taskId>' }, false);

    expect(exit).toHaveBeenCalledWith(1);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('Nothing to edit'));
    expect(error).toHaveBeenCalledWith('\nUsage: tco edit [options] <taskId>');
    expect(edit).not.toHaveBeenCalled();
  });

  it.each([
    [{ title: '  ' }, '--title must not be empty.'],
    [{ title: 'a\u0007b' }, '--title must not contain control characters.'],
    [{ project: '' }, '--project must not be empty.'],
    [{ time: '24:00' }, 'Invalid time format: "24:00"'],
    [{ estimate: '0' }, 'Invalid estimate value: "0"'],
    [{ estimate: '30m' }, 'Invalid estimate value: "30m"'],
    [{ estimate: '1441' }, 'Invalid estimate value: "1441"'],
    [{ body: 'a', bodyFile: '-' }, '--body and --body-file cannot be used together.'],
    [{ body: 'a\0b' }, 'The body must not contain null bytes.'],
    [{ bodyFile: '-' }, '--body-file got nothing on stdin; use --body \'\' to clear the body.'],
  ])('refuses %j and reads nothing', async (options, message) => {
    const edit = await run(options);

    expect(jsonError()).toContain(message);
    expect(edit).not.toHaveBeenCalled();
  });

  it('refuses a malformed taskId', async () => {
    const { container, edit } = services();
    await editCommand(container, 'bad-id', { json: true, title: 'x' });

    expect(jsonError()).toContain('Invalid taskId format');
    expect(edit).not.toHaveBeenCalled();
  });

  it('passes each field: a padded time, a clear as null, a body ending in a newline', async () => {
    const edit = await run({ title: '表示名', time: '9:05', estimate: false, project: 'P', body: 'one line' });

    expect(edit).toHaveBeenCalledWith(TASK_ID, { title: '表示名', scheduledTime: '09:05', estimatedMinutes: null, project: 'P', body: 'one line\n' });
  });

  it('reads --body-file from a file, and from stdin with "-"', async () => {
    const file = join(dir, 'body.md');
    writeFileSync(file, '\uFEFF# From file\n\ntext\n');

    expect(await run({ bodyFile: file })).toHaveBeenCalledWith(TASK_ID, { body: '# From file\n\ntext\n' });
    expect(await run({ bodyFile: '-' }, true, 'piped\n')).toHaveBeenCalledWith(TASK_ID, { body: 'piped\n' });
    expect(await run({ body: '' })).toHaveBeenCalledWith(TASK_ID, { body: '' });
  });

  it.each([
    ['a missing file', (d: string) => join(d, 'missing.md'), 'Cannot read --body-file'],
    ['a folder', (d: string) => d, 'not a regular file'],
    ['a file over 1 MiB', (d: string) => {
      writeFileSync(join(d, 'big.md'), 'x'.repeat(1024 * 1024 + 1));
      return join(d, 'big.md');
    }, 'larger than'],
    ['not UTF-8', (d: string) => {
      writeFileSync(join(d, 'sjis.md'), Buffer.from([0x82, 0xa0, 0x0a]));
      return join(d, 'sjis.md');
    }, 'is not UTF-8 text.'],
  ])('refuses a --body-file that is %s', async (_, path, message) => {
    const edit = await run({ bodyFile: path(dir) });

    expect(jsonError()).toContain(message);
    expect(edit).not.toHaveBeenCalled();
  });

  it('prints the result with action "edit" after success', async () => {
    const after = { ...FIELDS, title: 'New' };
    const { container } = services({ changed: ['title'], after });
    await editCommand(container, TASK_ID, { json: true, title: 'New' });

    const out = JSON.parse(log.mock.calls[0][0] as string) as Record<string, unknown>;
    expect(Object.keys(out)).toEqual(['success', 'action', 'taskId', 'filePath', 'changed', 'before', 'after']);
    expect(out).toMatchObject({ success: true, action: 'edit', changed: ['title'], before: FIELDS, after });
    expect(exit).not.toHaveBeenCalled();
  });

  it('prints old → new per field in human output, lengths for the body', async () => {
    const after = { ...FIELDS, scheduledTime: null, bodyLength: 340, bodyHead: ['new'] };
    const { container } = services({ changed: ['scheduled_time', '開始時刻', 'body'], after });
    await editCommand(container, TASK_ID, { json: false, time: false, body: 'new' });

    expect(log).toHaveBeenCalledWith([
      `Edited ${TASK_ID} (TaskChute/Task/old.md)`,
      '  scheduled_time: 09:00 → (none)',
      '  開始時刻: removed',
      '  body: 14 chars → 340 chars',
    ].join('\n'));
  });
});
