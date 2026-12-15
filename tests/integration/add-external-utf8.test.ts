import { readFileSync, writeFileSync } from 'node:fs';
import { SETTINGS_PATH } from '../../src/services/SettingsService';
import { ExecutionSandbox } from './execution-sandbox';
import { cli, diskTree, TASKS } from './externalHarness';

const MON = '2026-12-14';
const cannotTell = `so tco cannot tell whether --source gcal --source-id abc is already on ${MON}; nothing was written.`;

/**
 * Bytes that are not UTF-8 in what tco add's lookup reads: Node would read each as U+FFFD, a name or an id other
 * than the one on disk, so the lookup would look in another folder or miss the note and add the item again.
 */
describe('tco add --source / --source-id: bytes that are not UTF-8', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

  const addMarked = () => cli(box, 'add', '予定', '--date', MON, '--source', 'gcal', '--source-id', 'abc');
  /** The file with its first `from` (ASCII) turned into the byte 0xff. */
  const breakByte = (path: string, from: string): void => {
    const bytes = readFileSync(box.path(path));
    bytes[bytes.indexOf(from)] = 0xff;
    writeFileSync(box.path(path), bytes);
  };

  it('stops the add when the settings that place the task folder hold one, not adding it under another folder', async () => {
    await box.write(SETTINGS_PATH, JSON.stringify({ locationMode: 'specifiedFolder', specifiedFolder: 'Work' }));
    expect((await addMarked()).body).toMatchObject({ success: true, filePath: 'Work/TaskChute/Tasks/予定.md' });
    breakByte(SETTINGS_PATH, 'Work');
    const before = diskTree(box);

    const again = await addMarked();

    expect(again.body).toMatchObject({ success: false, code: 'io_error' });
    expect(again.body.error).toBe(`tco could not read ${SETTINGS_PATH} (it holds bytes that are not UTF-8), which says where ` +
      `the task folder is, ${cannotTell} Make the file readable, as valid JSON in UTF-8, and run the command again.`);
    expect(diskTree(box)).toEqual(before);
    expect((await cli(box, 'list', MON)).exitCode).toBeUndefined();
  });

  it('stops the add when the frontmatter of a note holds one, not making 予定 (1).md', async () => {
    const created = await addMarked();
    breakByte(created.body.filePath as string, 'abc');
    const before = diskTree(box);

    const again = await addMarked();

    expect(again.body).toMatchObject({ success: false, code: 'io_error' });
    expect(again.body.error).toBe(`tco could not read ${TASKS}/予定.md (its frontmatter holds bytes that are not UTF-8), ` +
      `${cannotTell} Make the note readable as UTF-8, or move it out of the task folder, and run the command again.`);
    expect(diskTree(box)).toEqual(before);
  });

  it('stops the add for one in a note whose frontmatter has no closing line', async () => {
    await box.write(`${TASKS}/メモ.md`, ['---', `target_date: ${MON}`, 'memo: Xの話', ''].join('\n'));
    breakByte(`${TASKS}/メモ.md`, 'X');

    expect((await addMarked()).body).toMatchObject({ success: false, code: 'io_error' });
  });

  it('finds the note when one is only in the body after the frontmatter, or U+FFFD is written as UTF-8', async () => {
    const created = await addMarked();
    const path = created.body.filePath as string;
    await box.write(path, `${await box.readText(path)}メモ X\n`);
    breakByte(path, 'X');
    await box.write(`${TASKS}/置換.md`, ['---', `target_date: ${MON}`, 'title: "\uFFFD"', '---', ''].join('\n'));

    expect((await addMarked()).body).toMatchObject({ success: true, alreadyExists: true, filePath: path });
  });
});
