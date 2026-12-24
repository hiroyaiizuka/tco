import { rename } from 'node:fs/promises';
import { ExecutionSandbox, LOG, at } from './execution-sandbox';
import { RUNNING } from './pastDayStart';

const TASK = 'tc-task-daily-001';
const NOTE = 'TaskChute/Task/daily-task.md';
const RENAMED = 'TaskChute/Task/renamed.md';
const DAY = '2026-02-26';
const NOW = at(DAY, '12:00:00');

/** LEV-714: a duplicate's entry keeps the place its note had, so the note of a renamed one is found by its taskId. */
describe('a duplicate of a task whose note was renamed since', () => {
  const box = new ExecutionSandbox();
  let id: string;

  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

  const note = (more = ''): string => `---\ntarget_date: "${DAY}"\ntaskId: "${TASK}"\n${more}tags:\n  - task\n---\n\n# Daily Task\n`;
  async function duplicated(text: string): Promise<void> {
    await box.write(NOTE, text);
    id = String((await box.duplicate(TASK, at(DAY, '10:00:00'))).body.instanceId);
  }
  const renameNote = (to = RENAMED): Promise<void> => rename(box.path(NOTE), box.path(to));
  const start = () => box.start(TASK, NOW, undefined, id);
  const row = async (): Promise<Record<string, unknown> | undefined> => (await box.list(DAY)).find(one => one.instanceId === id);

  it('of an AI task is refused by tco start, as before the rename', async () => {
    await duplicated(note('ai_task: true\nai_task_host: claude\n'));
    expect((await start()).body).toMatchObject({ success: false, code: 'ai_task' });
    await renameNote();

    expect(await start()).toMatchObject({ exitCode: 1, body: { success: false, code: 'ai_task' } });

    expect(box.exists(RUNNING)).toBe(false);
  });

  it('of another task starts at the place its note has now', async () => {
    await duplicated(note('title: 朝のレビュー\n'));
    await renameNote();

    expect(await row()).toMatchObject({ filePath: RENAMED, title: '朝のレビュー', state: 'idle', isDuplicate: true });
    expect((await start()).body).toMatchObject({ success: true, alreadyRunning: false, instanceId: id, title: '朝のレビュー' });

    expect(await box.readJson(RUNNING)).toMatchObject([{ instanceId: id, taskId: TASK, taskPath: RENAMED }]);
    expect(await row()).toMatchObject({ filePath: RENAMED, state: 'running', isDuplicate: true });
  });

  it('is of the note at its place while there is one, whatever other note has the taskId', async () => {
    await duplicated(note());
    await box.write('TaskChute/Task/a-copy.md', note('ai_task: true\n'));

    expect(await row()).toMatchObject({ filePath: NOTE });
  });

  it('stays as it was when two notes have the taskId, for either may be the renamed one', async () => {
    await duplicated(note());
    await renameNote();
    await box.write('TaskChute/Task/a-copy.md', note());

    expect(await row()).toMatchObject({ filePath: NOTE, state: 'idle', isDuplicate: true });
  });

  it('stays as it was when its note is in the trash and a new task has the name', async () => {
    await duplicated(note());
    await rename(box.path(NOTE), box.path('thrown-away.md'));
    await box.write(NOTE, note().replace(TASK, 'tc-task-new-1'));

    expect(await start()).toMatchObject({ exitCode: 1, body: { code: 'not_found' } });
  });

  it('stays as it was when its entry has no taskId', async () => {
    await duplicated(note());
    const path = `${LOG}/2026-02-state.json`;
    await box.write(path, (await box.readText(path)).replace(/,\s*"originalTaskId": "[^"]*"/u, ''));
    await renameNote();

    expect(await row()).toMatchObject({ filePath: NOTE });
    expect((await row())?.taskId).toBeUndefined();
  });

  it('is found when the name is in NFD on the disk and in NFC in the entry, as the plugin writes it', async () => {
    const [nfc, nfd] = ['TaskChute/Task/が.md', 'TaskChute/Task/か\u3099.md'];
    await duplicated(note('ai_task: true\n'));
    await renameNote(nfd);
    const path = `${LOG}/2026-02-state.json`;
    await box.write(path, (await box.readText(path)).replaceAll(NOTE, nfc));

    expect((await start()).body).toMatchObject({ success: false, code: 'ai_task' });
  });
});
