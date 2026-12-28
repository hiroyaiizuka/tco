import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { itWithPosixPermissions } from '../tests/permissions';
import { PLAIN_ID, titleCommands } from '../tests/titleCommands';
import { DAY_MS, dayOf } from './heldTco';
import { Sandbox, type RunResult } from './tco';

type Json = Record<string, unknown>;
type Answer = { status: number | null; body: Json };

/** On the board only through the execution log: its own day is long past. Without its note, only the log tells of it. */
const DONE = { id: 'tc-task-same-done', path: 'TaskChute/Task/Done.md' };
/** On the board every day, under the same name. */
const DUE = { id: 'tc-task-same-due', path: 'TaskChute/Task/Other/Due.md' };
const TITLE = 'title:Same';
const DEVICE = 'tc-dev-e2e-title';
const GOAL = 'TaskChute/Goals/Goal.md';

/** tco may run past midnight: the log of today and that of tomorrow are written, and spoilt, alike. */
const NOW = Date.now();
const DAYS = [dayOf(NOW), dayOf(NOW + DAY_MS)];
const MONTHS = [...new Set(DAYS.map(day => day.slice(0, 7)))];
const SNAPSHOTS = MONTHS.map(month => `TaskChute/Log/${month}-tasks.json`);
const INBOXES = MONTHS.map(month => `TaskChute/Log/inbox/${DEVICE}/${month}.jsonl`);

/** Each test runs up to four tcos one after another. */
jest.setTimeout(60_000);

describe('title:<name> while the execution log is there but cannot be read (CLI E2E, LEV-568)', () => {
  let box: Sandbox;

  const write = (path: string, text: string): void => {
    mkdirSync(join(box.path(path), '..'), { recursive: true });
    writeFileSync(box.path(path), text);
  };
  const note = (id: string, ...frontmatter: string[]): string =>
    ['---', `taskId: ${id}`, 'tags:', '  - task', ...frontmatter, '---', '', '## Prompt', '', 'Do it.', ''].join('\n');
  const entry = (day: string): Json => ({
    taskTitle: 'Same', taskPath: DONE.path, taskId: DONE.id, instanceId: `${DONE.id}::${day}`, slotKey: 'none',
    startTime: '00:00:00', stopTime: '00:00:01', durationSec: 1, isCompleted: true, recordedAt: '2026-01-01T00:00:00.000Z',
  });
  const logOf = (month: string): string =>
    JSON.stringify({ taskExecutions: Object.fromEntries(DAYS.filter(day => day.startsWith(month)).map(day => [day, [entry(day)]])) });

  beforeEach(() => {
    box = new Sandbox();
    write(DONE.path, note(DONE.id, 'title: Same', 'target_date: \'2020-01-01\'', 'ai_task: true', 'ai_task_host: claude'));
    write(DUE.path, note(DUE.id, 'title: Same', 'isRoutine: true', 'routine_type: daily', 'routine_start: \'2020-01-01\'', 'ai_task: true', 'ai_task_host: claude'));
    write('TaskChute/Task/Plain.md', note(PLAIN_ID, 'target_date: \'2020-01-01\''));
    write(GOAL, '---\nname: Goal\n---\n');
    write('.obsidian/plugins/taskchute-plus/data.json', JSON.stringify({ goalFeatureEnabled: true, goalsFolder: 'TaskChute/Goals' }));
    MONTHS.forEach((month, i) => write(SNAPSHOTS[i], logOf(month)));
    writeFileSync(join(box.home, '.tcorc'), JSON.stringify({ deviceId: DEVICE }));
  });
  afterEach(() => box.dispose());

  /** Every file of the vault and the home folder, with its bytes and when it was written. */
  const files = (): Record<string, string> => Object.fromEntries((readdirSync(box.root, { recursive: true }) as string[])
    .filter(name => statSync(join(box.root, name)).isFile())
    .map(name => [name, `${statSync(join(box.root, name)).mtimeMs} ${readFileSync(join(box.root, name), 'latin1')}`]));
  const answer = ({ status, stdout }: RunResult): Answer => ({ status, body: JSON.parse(stdout) as Json });
  /** Each way to run a command: for real, and the two that write nothing. */
  const runs = (args: string[]): Answer[] => [
    answer(box.run(...args, '--json')),
    answer(box.run(...args, '--json', '--dry-run')),
    answer(box.runWithEnv({ TCO_READONLY: '1' }, ...args, '--json')),
  ];
  /** What each of `paths` is refused with: no candidates and no advice, and which file it is. */
  const refusal = (what: string, paths: string[]): unknown => ({
    status: 1,
    body: {
      success: false,
      code: 'io_error',
      error: expect.stringMatching(new RegExp(`^Execution log ${what}: (${paths.join('|')}) \\([^\\n]*\\)$`)) as string,
    },
  });
  const BROKEN = 'snapshot is broken';
  const cutShort = (): void => SNAPSHOTS.forEach(path => write(path, readFileSync(box.path(path), 'utf8').slice(0, -1)));

  it.each(titleCommands(TITLE))('stops tco %s with nothing written, where a log that can be read tells two tasks of that name', (_place, args) => {
    const readable = files();
    expect(answer(box.run(...args, '--json'))).toEqual({
      status: 1,
      body: {
        success: false,
        code: 'ambiguous',
        error: expect.stringContaining('Multiple tasks match title "Same": ') as string,
        candidates: expect.arrayContaining([DONE, DUE].map(({ id, path }) => ({ taskId: id, title: 'Same', filePath: path }))) as Json[],
      },
    });
    expect(files()).toEqual(readable);
    cutShort();
    const before = files();

    for (const run of runs(args)) expect(run).toEqual(refusal(BROKEN, SNAPSHOTS));

    expect(files()).toEqual(before);
  });

  it('does not move the note of another task to the trash when the one that is done has no note left', () => {
    rmSync(box.path(DONE.path));
    cutShort();
    const before = files();

    for (const run of runs(['delete', TITLE, '--permanent'])) expect(run).toEqual(refusal(BROKEN, SNAPSHOTS));

    expect(files()).toEqual(before);
    expect(existsSync(box.path('.trash'))).toBe(false);
  });

  it('tells a person the same on stderr', () => {
    cutShort();

    const { status, stdout, stderr } = box.run('delete', TITLE, '--permanent');

    expect({ status, stdout }).toEqual({ status: 1, stdout: '' });
    expect(stderr).toMatch(/^Error: Execution log snapshot is broken: TaskChute\/Log\/\d{4}-\d{2}-tasks\.json \(.*\)\n$/);
  });

  const CHOSEN = ['delete', TITLE, '--permanent'];
  const folderAt = (path: string): void => {
    rmSync(box.path(path), { force: true });
    mkdirSync(box.path(path), { recursive: true });
  };

  it.each<[how: string, what: string, paths: string[], spoil: () => void]>([
    ['the snapshot is empty', BROKEN, SNAPSHOTS, () => SNAPSHOTS.forEach(path => write(path, ''))],
    ['the snapshot is a folder', BROKEN, SNAPSHOTS, () => SNAPSHOTS.forEach(folderAt)],
    ['its own inbox is a folder', 'inbox cannot be read', INBOXES, () => INBOXES.forEach(folderAt)],
  ])('stops when %s', (_how, what, paths, spoil) => {
    spoil();
    const before = files();

    for (const run of runs(CHOSEN)) expect(run).toEqual(refusal(what, paths));

    expect(files()).toEqual(before);
  });

  // On Windows, the empty and folder cases above run in place of these.
  itWithPosixPermissions.each<[how: string, what: string, paths: string[], locked: string[]]>([
    ['the snapshot may not be read', BROKEN, SNAPSHOTS, SNAPSHOTS],
    ['its own inbox may not be read', 'inbox cannot be read', INBOXES, INBOXES],
    // existsSync says "not there" of a file in a folder that may not be searched.
    ['the inbox folder may not be searched', 'inbox cannot be read', INBOXES, ['TaskChute/Log/inbox']],
  ])('stops when %s', (_how, what, paths, locked) => {
    INBOXES.forEach(path => write(path, ''));
    const before = files();
    const modes = locked.map(path => statSync(box.path(path)).mode);
    locked.forEach(path => chmodSync(box.path(path), 0));
    let results: Answer[];
    try {
      results = runs(CHOSEN);
    } finally {
      locked.forEach((path, i) => chmodSync(box.path(path), modes[i]));
    }

    for (const result of results) expect(result).toEqual(refusal(what, paths));
    expect(files()).toEqual(before);
  });

  it('answers with the two tasks again once the log can be read, and writes the one left once there is no log', () => {
    rmSync(box.path(DONE.path));
    const readable = SNAPSHOTS.map(path => readFileSync(box.path(path), 'utf8'));
    cutShort();
    expect(answer(box.run(...CHOSEN, '--json')).body.code).toBe('io_error');
    SNAPSHOTS.forEach((path, i) => write(path, readable[i]));
    expect(answer(box.run(...CHOSEN, '--json')).body.code).toBe('ambiguous');

    rmSync(box.path('TaskChute/Log'), { recursive: true });

    expect(answer(box.run('edit', TITLE, '--body', 'changed', '--json'))).toMatchObject({ status: 0, body: { success: true, filePath: DUE.path } });
  });

  it('stops show given the taskId or running as tco list does (LEV-625), and leaves edit and stop as they were', () => {
    expect(box.json('start', DUE.id, '--timer-only').status).toBe(0);
    cutShort();

    for (const selector of [DUE.id, 'running']) {
      expect(answer(box.run('show', selector, '--json'))).toEqual(refusal(BROKEN, SNAPSHOTS));
      expect(answer(box.run('edit', selector, '--body', `by ${selector}`, '--json'))).toMatchObject({ status: 0, body: { filePath: DUE.path } });
    }
    expect(answer(box.run('stop', 'running', '--json'))).toMatchObject({ status: 0, body: { taskId: DUE.id } });
  });
});
