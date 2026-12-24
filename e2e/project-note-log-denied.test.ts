import { chmodSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { itUnlessRoot, itWithPosixPermissions } from '../tests/permissions';
import { Sandbox } from './tco';

const PROJECT = 'TaskChute/Projects/Project - Log.md';
const BEFORE = '---\nstatus: todo\n---\nbody\n\n## ログ\n';
const COMMENT = 'what I did';
const REVIEW = ['--comment', COMMENT, '--focus', '4', '--energy', '3'];

type Case = [name: string, before: string[], args: (taskId: string) => string[], timers: number];
const STOP: Case = ['tco stop --comment', [], id => ['stop', id, ...REVIEW], 1];
const COMMENT_ON: Case = ['tco comment', [], id => ['comment', id, COMMENT], 1];
const REVIEW_OF: Case = ['tco review --comment', ['stop'], id => ['review', id, ...REVIEW], 0];
const COMMANDS = [STOP, COMMENT_ON, REVIEW_OF];

describe('a project note tco may not read or write when it copies a comment into it (CLI E2E, LEV-560)', () => {
  let box: Sandbox;
  let taskId: string;
  let undo: Array<() => void> = [];

  const prepare = (before: string[]): void => {
    box = new Sandbox();
    expect(box.json('project', 'add', 'Log').status).toBe(0);
    writeFileSync(box.path(PROJECT), BEFORE);
    taskId = box.json<{ taskId: string }>('add', 'Writing', '--project', '[[Project - Log]]').body.taskId;
    for (const command of ['start', ...before]) expect(box.json(command, taskId).status).toBe(0);
  };
  const deny = (path: string, mode: number): void => {
    const was = statSync(box.path(path)).mode & 0o777;
    chmodSync(box.path(path), mode);
    undo.push(() => chmodSync(box.path(path), was));
  };
  const allow = (): void => {
    for (const each of undo) each();
    undo = [];
  };
  afterEach(() => {
    allow();
    box.dispose();
  });

  const text = (path = PROJECT): string => readFileSync(box.path(path), 'utf8');
  const timers = (): unknown[] => JSON.parse(text('TaskChute/Log/running-task.json')) as unknown[];
  /** How often each file of the vault that has the comment has it. */
  const copies = (): number[] => (readdirSync(box.vault, { recursive: true }) as string[])
    .filter(name => statSync(box.path(name)).isFile())
    .map(name => text(name).split(COMMENT).length - 1)
    .filter(count => count > 0);
  /** The command the failure names in quotes, without the --json that box.json adds, and with the id it gives at its end. */
  const named = (error: string, command: string): string[] =>
    (error.match(new RegExp(`"tco (${command} [^"]+?)(?: --json)?"`, 'u'))?.[1] ?? `(no ${command} in the error)`).split(' ')
      .map(word => word === '<instanceId>' ? error.match(/ instanceId: (.+)$/u)![1] : word);

  const says = ([, before, args, left]: Case, path: string, mode: number): void => {
    prepare(before);
    deny(path, mode);

    const { status, body } = box.json<{ error: string }>(...args(taskId));

    expect({ status, body }).toEqual({ status: 1, body: { success: false, code: 'io_error', error: expect.stringMatching(/^E(ACCES|PERM): .* is saved /u) } });
    allow();
    expect(text()).toBe(BEFORE);
    expect(copies()).toEqual([1]);
    expect(timers()).toHaveLength(left);
  };
  itUnlessRoot.each(COMMANDS)('%s says that the comment is saved when it may not write the note', (...each) => says(each, PROJECT, 0o444));
  itWithPosixPermissions.each(COMMANDS)('%s says that the comment is saved when it may not read the note', (...each) => says(each, PROJECT, 0o000));
  itWithPosixPermissions.each(COMMANDS)('%s says that the comment is saved when it may not write to the folder', (...each) => says(each, 'TaskChute/Projects', 0o555));

  itUnlessRoot.each(COMMANDS)('%s does not say so under --dry-run and TCO_READONLY, which save nothing', (_name, before, args) => {
    prepare(before);
    deny(PROJECT, 0o444);

    for (const { stdout } of [box.run(...args(taskId), '--dry-run', '--json'), box.runWithEnv({ TCO_READONLY: '1' }, ...args(taskId), '--json')]) {
      expect(JSON.parse(stdout)).toMatchObject({ success: false, error: expect.not.stringContaining('is saved') });
    }
    expect(copies()).toEqual([]);
  });

  itUnlessRoot('tco stop names the command that ends the run with its comment, levels and one copy', () => {
    prepare(STOP[1]);
    deny(PROJECT, 0o444);
    const { error } = box.json<{ error: string }>(...STOP[2](taskId)).body;
    allow();
    expect(error).toContain('the same --comment, --focus and --energy');

    expect(box.json(...named(error, 'stop'), ...REVIEW)).toMatchObject({ status: 0, body: { success: true } });

    expect(timers()).toEqual([]);
    expect(text().split(COMMENT)).toHaveLength(2);
    expect(box.json<{ executions: unknown[] }>('log').body.executions)
      .toEqual([expect.objectContaining({ taskId, executionComment: COMMENT, focusLevel: 4, energyLevel: 3 })]);
  });

  itUnlessRoot('tco comment says not to run it again, and names a command that shows the comment', () => {
    prepare(COMMENT_ON[1]);
    deny(PROJECT, 0o444);

    const { error } = box.json<{ error: string }>(...COMMENT_ON[2](taskId)).body;

    expect(error).toContain('do not run the command again, or the task has it twice');
    const listed = box.json<{ tasks: Array<{ comments: Array<{ text: string }> }> }>(...named(error, 'list'));
    expect(listed.body.tasks.flatMap(task => task.comments.map(comment => comment.text))).toEqual([COMMENT]);
  });

  itUnlessRoot.each([['a first comment', [], BEFORE], ['a changed one', ['--comment', 'before'], '✓ before']])(
    'tco review of %s says not to run it again; run again, it warns that the note does not have it and leaves the note', (_what, given, kept) => {
      prepare([]);
      expect(box.json('stop', taskId, ...given).status).toBe(0);
      const note = text();
      expect(note).toContain(kept);
      deny(PROJECT, 0o444);
      const { error } = box.json<{ error: string }>(...REVIEW_OF[2](taskId)).body;
      allow();

      expect(error).toContain('do not run the command again');
      expect(box.json<{ executions: unknown[] }>(...named(error, 'log')).body.executions).toEqual([expect.objectContaining({ executionComment: COMMENT })]);
      expect(box.json(...REVIEW_OF[2](taskId))).toMatchObject({
        status: 0,
        body: { success: true, warnings: [{ code: 'comment-not-in-project-note', path: PROJECT, message: expect.stringMatching(/project note.* tco did not add it.* by hand/u) }] },
      });
      expect(text()).toBe(note);
    });
});
