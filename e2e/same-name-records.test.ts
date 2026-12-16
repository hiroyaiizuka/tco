import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PLAIN_ID, titleCommands } from '../tests/titleCommands';
import { Sandbox } from './tco';

const DAY = '2026-03-10';
const A = { id: 'tc-task-aaaa-1', path: 'TaskChute/Task/aaa/Mtg.md' };
const Z = { id: 'tc-task-zzzz-1', path: 'TaskChute/Task/zzz/Mtg.md' };
const GOAL = 'TaskChute/Goals/Goal.md';

type Json = Record<string, unknown>;

/** A test may run many tcos one after another. */
jest.setTimeout(60_000);

describe('two tasks of one name (CLI E2E, LEV-584)', () => {
  let box: Sandbox;

  const write = (path: string, text: string): void => {
    mkdirSync(join(box.path(path), '..'), { recursive: true });
    writeFileSync(box.path(path), text);
  };
  const note = (id: string, date: string): string =>
    `---\ntaskId: ${id}\ntarget_date: '${date}'\nai_task: true\nai_task_host: claude\ntags:\n  - task\n---\n\n## Prompt\n\nDo it.\n`;
  const run = (fields: Json): Json => ({
    taskTitle: 'Mtg', startTime: '10:00:00', stopTime: '10:30:00', isCompleted: true, executionComment: 'before', recordedAt: '2026-03-10T00:00:00.000Z', ...fields,
  });
  const logRuns = (...runs: Json[]): void => write('TaskChute/Log/2026-03-tasks.json', JSON.stringify({ taskExecutions: { [DAY]: runs } }));
  /** Every file of the vault and the home folder, with its bytes and when it was written. */
  const files = (): Record<string, string> => Object.fromEntries((readdirSync(box.root, { recursive: true }) as string[])
    .filter(name => statSync(join(box.root, name)).isFile())
    .map(name => [name, `${statSync(join(box.root, name)).mtimeMs} ${readFileSync(join(box.root, name), 'latin1')}`]));
  const comments = (): unknown[] => box.json<{ executions: Json[] }>('log', DAY).body.executions.map(entry => entry.executionComment);
  const ambiguous = (...tasks: Array<{ id: string; path: string }>): unknown => ({
    status: 1,
    body: {
      success: false,
      code: 'ambiguous',
      error: expect.stringContaining(tasks[0].path) as string,
      candidates: tasks.map(({ id, path }) => ({ taskId: id, title: 'Mtg', filePath: path })),
    },
  });

  beforeEach(() => {
    box = new Sandbox();
    write(A.path, note(A.id, DAY));
    write(Z.path, note(Z.id, DAY));
    writeFileSync(join(box.home, '.tcorc'), JSON.stringify({ deviceId: 'tc-dev-e2e-same' }));
  });
  afterEach(() => box.dispose());

  it('lists, reviews and resets the run of the task it was logged for, not the other of the name', () => {
    logRuns(run({ taskId: Z.id, taskPath: Z.path, instanceId: 'run-z' }));

    const rows = box.json<{ tasks: Json[] }>('list', DAY).body.tasks.filter(row => row.name === 'Mtg');
    expect(rows.map(row => [row.taskId, row.filePath, row.state])).toEqual(expect.arrayContaining([[A.id, A.path, 'idle'], [Z.id, Z.path, 'done']]));
    expect(rows).toHaveLength(2);

    expect(box.json('reset', A.id, '--date', DAY).body).toMatchObject({ success: true, was: 'idle', resetInstances: [] });
    expect(box.json('review', A.id, '--comment', 'x', '--date', DAY)).toMatchObject({ status: 1, body: { code: 'not_found' } });
    expect(comments()).toEqual(['before']);

    expect(box.json('review', Z.id, '--comment', 'after', '--date', DAY)).toMatchObject({ status: 0, body: { taskId: Z.id } });
    expect(comments()).toEqual(['after']);
    expect(box.json('reset', Z.id, '--date', DAY)).toMatchObject({ status: 0, body: { was: 'done' } });
    expect(comments()).toEqual([]);
  });

  it('refuses to review, reset or start either task when the log does not tell whose run it is, with nothing written', () => {
    logRuns(run({ instanceId: 'run-old' }));
    const before = files();

    for (const { id } of [A, Z]) {
      expect(box.json('review', id, '--comment', 'x', '--date', DAY)).toEqual(ambiguous(A, Z));
      expect(box.json('reset', id, '--date', DAY)).toEqual(ambiguous(A, Z));
      expect(box.json('start', id, '--date', DAY)).toEqual(ambiguous(A, Z));
    }

    expect(files()).toEqual(before);
  });

  describe('of two days, by title:<name>', () => {
    beforeEach(() => {
      write(A.path, note(A.id, '2020-01-01'));
      write(Z.path, note(Z.id, '2020-02-02'));
      write('TaskChute/Task/Plain.md', note(PLAIN_ID, '2020-01-01'));
      write(GOAL, '---\nname: Goal\n---\n');
      write('.obsidian/plugins/taskchute-plus/data.json', JSON.stringify({ goalFeatureEnabled: true, goalsFolder: 'TaskChute/Goals' }));
    });

    it('is refused by every command and option that takes it, with nothing written', () => {
      const before = files();

      for (const [place, args] of titleCommands('title:Mtg')) {
        expect({ place, ...box.json(...args) }).toEqual({ place, ...(ambiguous(A, Z) as Json) });
      }

      expect(files()).toEqual(before);
    });

    it('tells a person the place, the taskId and the planned day of each', () => {
      const { status, stdout, stderr } = box.run('delete', 'title:Mtg', '--permanent');

      expect({ status, stdout }).toEqual({ status: 1, stdout: '' });
      expect(stderr).toBe(
        `Error: Multiple tasks match title "Mtg": "Mtg" (${A.id}, ${A.path}, planned for 2020-01-01), ` +
        `"Mtg" (${Z.id}, ${Z.path}, planned for 2020-02-02). Specify a taskId.\n`,
      );
    });
  });
});
