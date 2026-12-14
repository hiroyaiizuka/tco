import { runCli } from '../../src/cli';
import { ExecutionSandbox, at } from './execution-sandbox';
import { cli, diskTree, TASKS } from './externalHarness';

const MON = '2026-12-14';

type Row = Record<string, unknown>;

describe('externalSource and externalId in tco list and tco show', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(async () => {
    delete process.env.TCO_READONLY;
    await box.tearDown();
  });

  async function rows(): Promise<Row[]> {
    return (await cli(box, 'list', MON)).body.tasks as Row[];
  }

  it('adds the two keys after the others on every row, null on a task without a marker', async () => {
    const marked = await cli(box, 'add', '会議', '--date', MON, '--time', '10:00', '--source', 'gcal', '--source-id', 'abc');
    const plain = await cli(box, 'add', '作業', '--date', MON);
    const ai = await cli(box, 'add', 'AI', '--date', MON, '--ai', '--source', 'linear', '--source-id', 'LEV-1');

    const byId = new Map((await rows()).map(row => [row.taskId, row]));
    const markedRow = byId.get(marked.body.taskId)!;
    const plainRow = byId.get(plain.body.taskId)!;
    const aiRow = byId.get(ai.body.taskId)!;

    expect(Object.keys(markedRow).slice(-4)).toEqual(['isDuplicate', 'isAiTask', 'externalSource', 'externalId']);
    expect(Object.keys(aiRow).slice(-3)).toEqual(['aiHost', 'externalSource', 'externalId']);
    expect(markedRow).toMatchObject({ externalSource: 'gcal', externalId: 'abc' });
    expect(aiRow).toMatchObject({ externalSource: 'linear', externalId: 'LEV-1' });
    expect(plainRow).toMatchObject({ externalSource: null, externalId: null });
  });

  it('shows the marker at the top and on each row of tco show, and null without one', async () => {
    const marked = await cli(box, 'add', '会議', '--date', MON, '--source', 'gcal', '--source-id', 'abc');
    const plain = await cli(box, 'add', '作業', '--date', MON);

    const shownMarked = (await cli(box, 'show', marked.body.taskId as string, '--date', MON)).body;
    const shownPlain = (await cli(box, 'show', plain.body.taskId as string, '--date', MON)).body;

    expect(Object.keys(shownMarked).slice(-2)).toEqual(['externalSource', 'externalId']);
    expect(shownMarked).toMatchObject({ externalSource: 'gcal', externalId: 'abc', instances: [{ externalSource: 'gcal', externalId: 'abc' }] });
    expect(shownPlain).toMatchObject({ externalSource: null, externalId: null, instances: [{ externalSource: null, externalId: null }] });
  });

  it('reads a hand-written number as no marker, and a hand-written date as the string written', async () => {
    await box.write(`${TASKS}/数.md`, `---\ntarget_date: ${MON}\ntaskId: tc-task-number\nexternal_source: gcal\nexternal_id: 12345\n---\n`);
    await box.write(`${TASKS}/日付.md`, `---\ntarget_date: ${MON}\ntaskId: tc-task-date\nexternal_source: gcal\nexternal_id: 2026-12-14\n---\n`);

    const byId = new Map((await rows()).map(row => [row.taskId, row]));
    const shown = (await cli(box, 'show', 'tc-task-number', '--date', MON)).body;

    expect(byId.get('tc-task-number')).toMatchObject({ externalSource: null, externalId: null });
    expect(byId.get('tc-task-date')).toMatchObject({ externalSource: 'gcal', externalId: '2026-12-14' });
    expect(shown).toMatchObject({ externalSource: null, externalId: null, frontmatter: { external_id: 12345 } });
  });

  it('prints a source line in tco show for people only when there is a marker, and leaves the list table as it was', async () => {
    const marked = await cli(box, 'add', '会議', '--date', MON, '--source', 'gcal', '--source-id', 'abc');
    const plain = await cli(box, 'add', '作業', '--date', MON);

    const markedText = await box.showText(marked.body.taskId as string, at(MON, '10:00:00'), MON);
    const plainText = await box.showText(plain.body.taskId as string, at(MON, '10:00:00'), MON);
    const table = await box.text(async () => {
      await runCli(['node', 'tco', 'list', MON, '--vault', box.vault]);
    });

    expect(markedText.split('\n')).toContain('  source     gcal abc');
    expect(plainText).not.toMatch(/^ {2}source /m);
    expect(table.stdout).not.toContain('gcal');
  });

  it('reads the same under --dry-run and TCO_READONLY=1, writing nothing', async () => {
    const marked = await cli(box, 'add', '会議', '--date', MON, '--source', 'gcal', '--source-id', 'abc');
    const taskId = marked.body.taskId as string;
    const list = await cli(box, 'list', MON);
    const show = await cli(box, 'show', taskId, '--date', MON);
    const before = diskTree(box);

    expect(await cli(box, 'list', MON, '--dry-run')).toEqual(list);
    expect(await cli(box, 'show', taskId, '--date', MON, '--dry-run')).toEqual(show);
    process.env.TCO_READONLY = '1';
    expect(await cli(box, 'list', MON)).toEqual(list);
    expect(await cli(box, 'show', taskId, '--date', MON)).toEqual(show);
    expect(diskTree(box)).toEqual(before);
  });
});
