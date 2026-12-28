import { readFileSync, writeFileSync } from 'node:fs';
import { birthMs, DAY_MS, describeWithOlderFiles, makeOlder } from '../tests/birthTime';
import type { Added } from './externalMarker';
import { dayOf } from './heldTco';
import { Sandbox } from './tco';

type Warned = { success: boolean; changed?: string[] | boolean; warnings?: Array<{ code: string; path: string; message: string; targetDate: string }> };
type Row = { taskId: string; externalId: string | null };
interface Note { taskId: string; path: string }

/** tco's rewrite keeps a note's birth time on macOS only; elsewhere the day has to be written into the note. */
const WRITES_DAY = process.platform !== 'darwin';

const AI = ['ai_task: true', 'ai_task_host: claude'];
const LINK = ['obsidian_sync:', '  enabled: true', '  taskTitle: 会議', '  matchType: exact'];

/** The commands that rewrite a task's note and leave its day alone, with the frontmatter each needs. */
const REWRITES: Array<[what: string, keys: string[], run: (id: string) => string[]]> = [
  ['edit --title', [], id => ['edit', id, '--title', '別の名前']],
  ['edit --time', [], id => ['edit', id, '--time', '10:30']],
  ['edit --body', [], id => ['edit', id, '--body', '本文']],
  ['edit --estimate', [], id => ['edit', id, '--estimate', '30']],
  ['remind --time', [], id => ['remind', id, '--time', '09:30']],
  ['remind --clear', ['reminder_time: \'09:30\''], id => ['remind', id, '--clear']],
  ['ai link', AI, id => ['ai', 'link', id, '--to', '会議']],
  ['ai unlink', [...AI, ...LINK], id => ['ai', 'unlink', id]],
  // The plugin's goal view ("off today", or "no date" in its edit dialog) leaves a note made on an earlier day without target_date.
  ['edit --title, after the goal view took the date out and marked it done', ['status: done'], id => ['edit', id, '--title', '別の名前']],
];

/** Frontmatter tco reads but cannot add a line to. */
const ODD_NOTES = new Map<string, (id: string) => string[]>([
  ['a flow map', id => [`{taskId: ${id}, tags: [task]}`]],
  ['keys all indented', id => [`  taskId: ${id}`, '  tags: [task]']],
  ['"..." at its end', id => [`taskId: ${id}`, 'tags: [task]', '...']],
]);

/** LEV-534: the note is a new file after tco's rewrite, made today on Linux and Windows, by the disk's own birth time. */
describeWithOlderFiles('the day of a task made yesterday, after tco rewrites its note', () => {
  let sandbox: Sandbox;
  let yesterday: string;
  let today: string;
  const notes = new Map<string, Note>();

  const putNote = (name: string, frontmatter: (id: string) => string[]): void => {
    const taskId = `tc-task-keep-${notes.size}`;
    const path = sandbox.path('TaskChute', 'Task', `${taskId}.md`);
    writeFileSync(path, ['---', ...frontmatter(taskId), '---', '', `# ${taskId}`, ''].join('\n'));
    notes.set(name, { taskId, path });
  };
  const put = (name: string, keys: string[]): void => putNote(name, id => [...keys, `taskId: ${id}`, 'tags:', '  - task']);
  const marker = (id: string): string[] => ['会議', '--source', 'gcal', '--source-id', id];
  /** Imported for yesterday, its target_date then cleared in Obsidian (in place). */
  const importYesterday = (id: string): void => {
    const { taskId, filePath } = sandbox.json<Added>('add', ...marker(id), '--date', yesterday).body;
    const path = sandbox.path(...filePath.split('/'));
    writeFileSync(path, readFileSync(path, 'utf8').replace(/^target_date: .*\n/mu, ''));
    notes.set(id, { taskId, path });
  };

  beforeAll(() => {
    sandbox = new Sandbox();
    const now = Date.now();
    [yesterday, today] = [dayOf(now - DAY_MS), dayOf(now)];
    for (const [what, keys] of REWRITES) put(what, keys);
    put('dry run', []);
    put('human output', []);
    put('same title', ['title: 同じ題']);
    put('dated', [`target_date: ${yesterday}`]);
    put('createdMillis', [`createdMillis: ${now - DAY_MS}`]);
    put('routine', ['isRoutine: true', 'routine_type: daily', 'routine_interval: 1', 'routine_enabled: true']);
    for (const [name, frontmatter] of ODD_NOTES) putNote(name, frontmatter);
    importYesterday('both');
    importYesterday('only');
    makeOlder([...notes.values()].map(({ path }) => path), now - DAY_MS);
    put('made today', []);
  }, 60_000);

  afterAll(() => sandbox.dispose());

  const listed = (date: string): Row[] => sandbox.json<{ tasks: Row[] }>('list', date).body.tasks;
  const daysOf = ({ taskId }: Note): boolean[] => [yesterday, today].map(date => listed(date).some(row => row.taskId === taskId));
  const marked = (id: string): number[] => [yesterday, today].map(date => listed(date).filter(row => row.externalId === id).length);
  const targetOf = ({ path }: Note): string | undefined => readFileSync(path, 'utf8').match(/^target_date: '?([\d-]+)'?$/mu)?.[1];

  it.each(REWRITES)('is still yesterday after %s', (what, _keys, run) => {
    const note = notes.get(what)!;
    expect(daysOf(note)).toEqual([true, false]);

    const { body } = sandbox.json<Warned>(...run(note.taskId));

    expect(body.success).toBe(true);
    // The disk did make a new file today where tco cannot carry the time, so the day is kept by the note, not by luck.
    expect(dayOf(birthMs(note.path))).toBe(WRITES_DAY ? today : yesterday);
    expect(daysOf(note)).toEqual([true, false]);
    expect(targetOf(note)).toBe(WRITES_DAY ? yesterday : undefined);
    expect(body.warnings).toEqual(WRITES_DAY
      ? [{ code: 'target-date-written', path: `TaskChute/Task/${note.taskId}.md`, message: expect.stringContaining(yesterday), targetDate: yesterday }]
      : undefined);
    if (Array.isArray(body.changed)) expect(body.changed.indexOf('target_date')).toBe(WRITES_DAY ? body.changed.length - 1 : -1);
  }, 30_000);

  it('is planned under --dry-run, with nothing written', () => {
    const note = notes.get('dry run')!;
    const before = readFileSync(note.path, 'utf8');

    const { body } = sandbox.json<Warned>('edit', note.taskId, '--title', '別の名前', '--dry-run');

    expect(body.warnings?.map(({ targetDate }) => targetDate)).toEqual(WRITES_DAY ? [yesterday] : undefined);
    expect(readFileSync(note.path, 'utf8')).toBe(before);
  }, 30_000);

  it('is told in the human output of the command that writes it', () => {
    const note = notes.get('human output')!;

    const { stdout } = sandbox.run('edit', note.taskId, '--title', '別の名前');

    expect(stdout.includes(`  target_date: (none) → ${yesterday}\n`)).toBe(WRITES_DAY);
    expect(stdout.split('\n').filter(line => line.startsWith('Warning: ') && line.includes(yesterday))).toHaveLength(WRITES_DAY ? 1 : 0);
  }, 30_000);

  it.each<[name: string, days: boolean[], args: string[]]>([
    ['same title', [true, false], ['--title', '同じ題']],
    ['dated', [true, false], ['--title', '別の名前']],
    ['createdMillis', [true, false], ['--title', '別の名前']],
    ['routine', [true, true], ['--title', '別の名前']],
    ['made today', [false, true], ['--title', '別の名前']],
  ])('is not written where a rewrite does not move the task: %s', (name, days, args) => {
    const note = notes.get(name)!;
    const target = targetOf(note);

    const { body } = sandbox.json<Warned>('edit', note.taskId, ...args);

    expect(body.success).toBe(true);
    expect(body).not.toHaveProperty('warnings');
    expect(targetOf(note)).toBe(target);
    expect(daysOf(note)).toEqual(days);
  }, 30_000);

  it.each([...ODD_NOTES.keys()])('gets a new body, and moves as before, where target_date cannot be added: %s', name => {
    const note = notes.get(name)!;
    const frontmatter = readFileSync(note.path, 'utf8').split('\n---\n')[0];

    const { body } = sandbox.json<Warned>('edit', note.taskId, '--body', '新しい本文 #task');

    expect(body).toMatchObject({ success: true, changed: ['body'] });
    expect(body).not.toHaveProperty('warnings');
    expect(readFileSync(note.path, 'utf8')).toBe(`${frontmatter}\n---\n新しい本文 #task\n`);
    expect(daysOf(note)).toEqual(WRITES_DAY ? [false, true] : [true, false]);
  }, 30_000);

  it('keeps one imported task a day, and a second import of yesterday makes none, when today has its own', () => {
    sandbox.json('add', ...marker('both'), '--date', today);

    sandbox.json('edit', notes.get('both')!.taskId, '--estimate', '30');

    expect(marked('both')).toEqual([1, 1]);
    expect(sandbox.json<Added>('add', ...marker('both'), '--date', yesterday).body.alreadyExists).toBe(true);
    expect(marked('both')).toEqual([1, 1]);
  }, 30_000);

  it('leaves today free for its own import when it had none yet', () => {
    sandbox.json('edit', notes.get('only')!.taskId, '--estimate', '30');

    expect(marked('only')).toEqual([1, 0]);
    expect(sandbox.json<Added>('add', ...marker('only'), '--date', today).body.alreadyExists).toBe(false);
    expect(marked('only')).toEqual([1, 1]);
  }, 30_000);
});
