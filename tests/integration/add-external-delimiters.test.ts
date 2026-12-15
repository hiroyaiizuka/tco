import { ExecutionSandbox } from './execution-sandbox';
import { cli, diskTree, TASKS } from './externalHarness';

const MON = '2026-12-14';

type Row = Record<string, unknown>;

/**
 * The frontmatter's `---` lines as tco's task reader (gray-matter) and Obsidian find them: a line Obsidian does not
 * take for a delimiter (a space after `---`, no closing line) may be one for gray-matter, which then reads the
 * marker's keys that Obsidian, and so tco's marker reading, does not. A first line such as `---yaml` is one for neither.
 */
describe('tco add --source / --source-id: a frontmatter whose delimiters the two readers find apart', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

  const add = () => cli(box, 'add', '予定', '--date', MON, '--source', 'gcal', '--source-id', 'abc');
  const stopped = `tco cannot read the frontmatter of ${TASKS}/予定.md the way Obsidian does, and it may hold external_source ` +
    `and external_id, so tco cannot tell whether --source gcal --source-id abc is already on ${MON}; nothing was written. ` +
    'Fix the frontmatter (for example in Obsidian) and run the command again.';
  const keyLines = [`target_date: ${MON}`, 'taskId: tc-task-hand', 'external_source: gcal', 'external_id: abc'];

  it('stops the add once a space follows the closing --- of the note it made, instead of making 予定 (1).md', async () => {
    const created = await add();
    const path = created.body.filePath as string;
    const text = await box.readText(path);
    await box.write(path, text.replace(/\n---\n/u, '\n--- \n'));
    const before = diskTree(box);

    const again = await add();
    const row = ((await cli(box, 'list', MON)).body.tasks as Row[]).find(candidate => candidate.taskId === created.body.taskId);
    const shown = (await cli(box, 'show', created.body.taskId as string, '--date', MON)).body;

    expect(again.exitCode).toBe(1);
    expect(again.body).toMatchObject({ success: false, code: 'io_error' });
    expect(again.body.error).toBe(stopped);
    expect(diskTree(box)).toEqual(before);
    expect(row).toMatchObject({ filePath: path, externalSource: null, externalId: null });
    expect(shown).toMatchObject({ externalSource: null, externalId: null });
  });

  it.each([
    ['a space after the opening ---', ['--- ', ...keyLines, '---']],
    ['a tab after the closing ---', ['---', ...keyLines, '---\t']],
    ['a language after the opening --- (---yaml)', ['---yaml', ...keyLines, '---']],
    ['no closing ---', ['---', ...keyLines]],
  ])('stops the add for %s', async (_case, lines) => {
    await box.write(`${TASKS}/予定.md`, [...lines, '', '# 予定', ''].join('\n'));
    const before = diskTree(box);

    const run = await add();

    expect(run.body).toMatchObject({ success: false, code: 'io_error' });
    expect(run.body.error).toBe(stopped);
    expect(diskTree(box)).toEqual(before);
  });

  it.each([
    ['a closing line cut to --', (text: string) => text.replace(/\n---\n/u, '\n--\n')],
    ['no closing line, with the body going on', (text: string) => text.replace(/\n---\n/u, '\n') + '打ち合わせのメモ\n'],
  ])('stops the add for %s, which neither reader reads, and finds the note again once it is mended', async (_case, breakIt) => {
    const created = await add();
    const path = created.body.filePath as string;
    const text = await box.readText(path);
    await box.write(path, breakIt(text));
    const before = diskTree(box);

    const again = await add();

    expect(again.body).toMatchObject({ success: false, code: 'io_error' });
    expect(again.body.error).toBe(stopped);
    expect(diskTree(box)).toEqual(before);
    await box.write(path, text);
    expect((await add()).body).toMatchObject({ success: true, alreadyExists: true, filePath: path });
  });

  it('does not stop the add for a note neither reader reads that does not open with ---', async () => {
    await box.write(`${TASKS}/メモ.md`, ['# メモ', 'external_source: gcal', 'external_id: abc', '--', ''].join('\n'));

    expect((await add()).body).toMatchObject({ success: true, alreadyExists: false, filePath: `${TASKS}/予定.md` });
  });

  it('does not stop the add for keys written as an example in the body', async () => {
    await box.write(`${TASKS}/手順.md`, ['---', `target_date: ${MON}`, 'taskId: tc-task-howto', '---', '', '例：', '---',
      'external_source: gcal', 'external_id: abc', '---', ''].join('\n'));

    expect((await add()).body).toMatchObject({ success: true, alreadyExists: false, filePath: `${TASKS}/予定.md` });
  });

  it.each([
    ['the keys in what was meant as the frontmatter', ['---x', ...keyLines, '---']],
    ['the keys after a line ---other: 1', ['---x', `target_date: ${MON}`, '---other: 1', ...keyLines.slice(1), '---']],
    ['the keys after a first --- line', ['---x', '---', ...keyLines, '---']],
    ['no closing ---', ['---x', ...keyLines]],
  ])('stops the add for a first line ---x, which opens no frontmatter, with %s', async (_case, lines) => {
    await box.write(`${TASKS}/予定.md`, [...lines, '', '# 予定', ''].join('\n'));
    const before = diskTree(box);

    expect((await add()).body).toMatchObject({ success: false, code: 'io_error', error: stopped });
    expect(diskTree(box)).toEqual(before);
  });

  it('does not stop the add for a first line ---x in a note without the keys', async () => {
    await box.write(`${TASKS}/メモ.md`, ['---x', 'title: メモ', '---', '', '本文', ''].join('\n'));

    expect((await add()).body).toMatchObject({ success: true, alreadyExists: false, filePath: `${TASKS}/予定.md` });
  });

  it('does not stop the add for a hand-written number both readers see as external_id: that is no marker', async () => {
    await box.write(`${TASKS}/数.md`, ['---', `target_date: ${MON}`, 'taskId: tc-task-number', 'external_source: gcal',
      'external_id: 12345', '---', ''].join('\n'));

    expect((await cli(box, 'add', '予定', '--date', MON, '--source', 'gcal', '--source-id', '12345')).body)
      .toMatchObject({ success: true, alreadyExists: false, filePath: `${TASKS}/予定.md` });
  });
});
