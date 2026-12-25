import { chmodSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { itWithPosixPermissions } from '../tests/permissions';
import { dayOf } from './heldTco';
import { Sandbox, type RunResult } from './tco';

type Json = Record<string, unknown>;

const ID = 'tc-task-same-id-1';
const FIRST = 'TaskChute/Task/Z.md';
const SECOND = 'TaskChute/Task/ZZ.md';
const RUNNING = 'TaskChute/Log/running-task.json';
const NOW = Date.now();
const TODAY = dayOf(NOW);

const note = (body: string, ...frontmatter: string[]): string =>
  ['---', `taskId: ${ID}`, 'tags:', '  - task', `target_date: '${TODAY}'`, ...frontmatter, '---', '', body, ''].join('\n');
const HUMAN: string[] = [];
const AI = ['ai_task: true', 'ai_task_host: claude'];
const LINKED = [...AI, 'obsidian_sync:', '  enabled: true', '  taskTitle: 朝会', '  matchType: exact'];

const PRESS_START = ' Press ▶ on the note you mean in Obsidian.';
const STOP_BY_RUN = ' If you know the runId, "tco ai stop --run <runId>" stops that AI run alone; leave out --timer, which goes by the taskId even then. ' +
  'If you do not, stop it in Obsidian.';
const CLOSE_BY_RUN = ' If you know the runId, "tco ai close --run <runId>" closes that tab alone. If you do not, close it in Obsidian.';

/** Every command that is refused, the frontmatter both notes have for it, and, where the plugin looks for the note, what its error ends with. */
const REFUSED: Array<[name: string, frontmatter: string[], args: string[], instead?: string]> = [
  ['edit --body', HUMAN, ['edit', 'running', '--body', '書き換えた本文']],
  ['edit --body-file -', HUMAN, ['edit', 'running', '--body-file', '-']],
  ['remind --time', HUMAN, ['remind', 'running', '--time', '09:15']],
  ['remind --clear', ['reminder_time: \'08:00\''], ['remind', 'running', '--clear']],
  ['routinize', HUMAN, ['routinize', 'running', '--type', 'daily']],
  ['move --date', HUMAN, ['move', 'running', '--date', 'tomorrow']],
  ['move --slot', HUMAN, ['move', 'running', '--slot', '8:00-12:00']],
  ['delete', HUMAN, ['delete', 'running']],
  ['delete --permanent', HUMAN, ['delete', 'running', '--permanent']],
  ['duplicate', HUMAN, ['duplicate', 'running']],
  ['ai link', AI, ['ai', 'link', 'running', '--to', '朝会']],
  ['ai unlink', LINKED, ['ai', 'unlink', 'running']],
  ['ai schedule', AI, ['ai', 'schedule', 'running', '--at', '23:59']],
  ['ai start', AI, ['ai', 'start', 'running'], PRESS_START],
  ['ai stop', AI, ['ai', 'stop', 'running'], STOP_BY_RUN],
  ['ai stop --timer', AI, ['ai', 'stop', 'running', '--timer'], STOP_BY_RUN],
  ['ai close', AI, ['ai', 'close', 'running'], CLOSE_BY_RUN],
];

/** Each test runs up to four tcos one after another. */
jest.setTimeout(60_000);

describe('two notes with one taskId, and the timer on the second of them (CLI E2E, LEV-555)', () => {
  let box: Sandbox;

  beforeEach(() => {
    box = new Sandbox();
  });

  afterEach(() => box.dispose());

  const write = (path: string, text: string): void => writeFileSync(box.path(path), text);
  const read = (path: string): string => readFileSync(box.path(path), 'utf8');
  const twoNotes = (frontmatter: string[]): void => {
    write(FIRST, note('FIRST', ...frontmatter));
    write(SECOND, note('SECOND', ...frontmatter));
  };
  const timerOn = (...taskPaths: string[]): void => write(RUNNING, JSON.stringify(taskPaths.map((taskPath, i) => ({
    date: TODAY, taskTitle: 'Z', taskPath, startTime: new Date(NOW).toISOString(), instanceId: `${ID}_timer_${i}`, taskId: ID,
  }))));
  /** Every file of the vault and the home folder, with its bytes. */
  const files = (): Map<string, string> => {
    const found = new Map<string, string>();
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else found.set(path, readFileSync(path).toString('base64'));
      }
    };
    walk(box.root);
    return found;
  };
  const answer = ({ status, stdout }: RunResult): { status: number | null; body: Json } => ({ status, body: JSON.parse(stdout) as Json });
  /** The three ways to run a command that writes: as it is, as a rehearsal, and with writes switched off. */
  const MODES: Array<(args: string[]) => RunResult> = [
    args => box.run(...args, '--json'),
    args => box.run(...args, '--json', '--dry-run'),
    args => box.runWithEnv({ TCO_READONLY: '1' }, ...args, '--json'),
  ];
  const OTHER_NOTE = `The running timer points at ${SECOND}, but tco would take ${FIRST} by its taskId, so it did nothing. ` +
    'Do not run the command again with the taskId or title:, which may take another note.';
  const SAME_ID = `2 notes have the same taskId, ${ID}: ${FIRST}, ${SECOND}. ${OTHER_NOTE}`;
  const byPlugin = (timer: string, instead: string): string =>
    `2 notes have the same taskId, ${ID}: ${FIRST}, ${SECOND}. The running timer points at ${timer}, but Obsidian may find another by the taskId, ` +
    `so tco did nothing. Do not run the command again with the taskId or title:, which may take another note.${instead}`;
  const refused = (error = SAME_ID): { status: number; body: Json } => ({ status: 1, body: { success: false, code: 'conflict', error } });

  it.each(REFUSED)('%s running is refused and changes no file', (...[, frontmatter, args, instead]) => {
    twoNotes(frontmatter);
    timerOn(SECOND);
    const before = files();

    for (const run of MODES) {
      expect(answer(run(args))).toEqual(refused(instead === undefined ? SAME_ID : byPlugin(SECOND, instead)));
      expect(files()).toEqual(before);
    }
  });

  it.each(REFUSED.filter(([, , , instead]) => instead !== undefined))('%s running is refused with the timer on the first note too', (_name, frontmatter, args, instead = '') => {
    twoNotes(frontmatter);
    timerOn(FIRST);
    const before = files();

    for (const run of MODES) {
      expect(answer(run(args))).toEqual(refused(byPlugin(FIRST, instead)));
      expect(files()).toEqual(before);
    }
  });

  it('tells a person the same on stderr', () => {
    twoNotes(HUMAN);
    timerOn(SECOND);

    expect(box.run('delete', 'running', '--permanent')).toEqual({ status: 1, stdout: '', stderr: `Error: ${SAME_ID}\n` });
  });

  it.each([
    ['the timer is on the first note', FIRST, 'running'],
    ['the command is given the taskId', SECOND, ID],
    ['the command is given the first note by its title', SECOND, 'title:Z'],
  ])('writes the first note, as before, when %s', (_name, timer, selector) => {
    twoNotes(HUMAN);
    timerOn(timer);

    expect(box.json('edit', selector, '--body', 'CHANGED')).toMatchObject({ status: 0, body: { success: true, filePath: FIRST } });
    expect(read(FIRST)).toContain('CHANGED');
    expect(read(SECOND)).toBe(note('SECOND'));
  });

  it('duplicate running copies a row of the note it checked, not an idle one of the other note', () => {
    twoNotes(HUMAN);
    timerOn(FIRST);

    // The day of the notes, so that midnight may pass before the command runs.
    expect(box.json('duplicate', 'running', '--date', TODAY)).toMatchObject({ status: 0, body: { success: true, title: 'Z' } });
    const month = JSON.parse(read(`TaskChute/Log/${TODAY.slice(0, 7)}-state.json`)) as { days: Record<string, { duplicatedInstances: Json[] }> };
    expect(month.days[TODAY].duplicatedInstances).toEqual([expect.objectContaining({ originalPath: FIRST })]);
  });

  it('writes the only note, wherever the timer says it was', () => {
    const moved = 'TaskChute/Task/Y.md';
    write(FIRST, note('ONLY'));
    timerOn(FIRST);
    renameSync(box.path(FIRST), box.path(moved));

    expect(box.json('edit', 'running', '--body', 'CHANGED')).toMatchObject({ status: 0, body: { filePath: moved } });
    expect(read(moved)).toContain('CHANGED');
  });

  it('is refused when one of two timers is on the second note', () => {
    twoNotes(HUMAN);
    timerOn(FIRST, SECOND);
    const before = files();

    expect(box.json('edit', 'running', '--body', 'CHANGED')).toEqual(refused());
    expect(files()).toEqual(before);
  });

  it('is refused when the note of the timer has lost its taskId, which leaves the other one alone with it', () => {
    twoNotes(HUMAN);
    write(SECOND, note('SECOND').replace(`taskId: ${ID}\n`, ''));
    timerOn(SECOND);
    const before = files();

    for (const run of MODES) {
      expect(answer(run(['delete', 'running', '--permanent']))).toEqual(refused(OTHER_NOTE));
      expect(files()).toEqual(before);
    }
    // The timer still stops: the way to mend the notes starts with that.
    expect(box.json('stop', 'running')).toMatchObject({ status: 0, body: { taskId: ID } });
    expect(read(RUNNING)).toBe('[]');
  });

  it.each(['running', ID])('comment %s is refused when it would be copied to the project of the first note (LEV-708)', selector => {
    twoNotes(['project: "[[Project - 発表準備]]"']);
    write(SECOND, note('SECOND'));
    timerOn(SECOND);
    // The timer has the ID tco gives, which both notes' rows have.
    write(RUNNING, read(RUNNING).replace(`${ID}_timer_0`, `${ID}::${TODAY}`));
    const before = files();

    for (const run of MODES) {
      expect(answer(run(['comment', selector, 'メモ', '--date', TODAY]))).toEqual(refused());
      expect(files()).toEqual(before);
    }
  });

  it('shows, comments and stops as before', () => {
    twoNotes(HUMAN);
    timerOn(SECOND);

    expect(box.json('show', 'running')).toMatchObject({ status: 0, body: { filePath: FIRST } });
    expect(box.json('comment', 'running', 'メモ').status).toBe(0);
    expect(box.json('stop', 'running')).toMatchObject({ status: 0, body: { taskId: ID } });
    expect(read(RUNNING)).toBe('[]');
  });

  /** The timer's note is there, and only the other one can be read: it must not pass for the only note. */
  const UNREAD: Array<[name: string, spoil: (path: string) => void, test: typeof it]> = [
    ['its frontmatter is broken', path => writeFileSync(path, note('SECOND', 'title: "cut short')), it],
    ['a folder is in its place', path => {
      rmSync(path);
      mkdirSync(path);
    }, it],
    ['tco has no permission to read it', path => chmodSync(path, 0o000), itWithPosixPermissions],
  ];
  for (const [name, spoil, test] of UNREAD) {
    test(`is refused when the note of the timer cannot be read: ${name}`, () => {
      twoNotes(HUMAN);
      timerOn(SECOND);
      spoil(box.path(SECOND));

      for (const run of MODES) {
        const { status, body } = answer(run(['delete', 'running', '--permanent']));
        expect({ status, code: body.code }).toEqual({ status: 1, code: 'io_error' });
        expect(body.error).toContain(`The running timer points at ${SECOND}, which tco could not read, so it did nothing`);
        expect(read(FIRST)).toBe(note('FIRST'));
      }
    });
  }
});
