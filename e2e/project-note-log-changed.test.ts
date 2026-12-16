import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OTHER, PRELOAD } from './otherWriter';
import { Sandbox } from './tco';

const PROJECT = 'TaskChute/Projects/Project - Log.md';
const BEFORE = '---\nstatus: todo\n---\nbody\n\n## ログ\n- [[2020-01-01]]\n    - Old\n        - ✓ done\n';
const COMMENT = 'what I did';
const APPEND = `fs.appendFileSync(NOTE, ${JSON.stringify(OTHER)});`;
/** The other writer comes once only, however often tco writes a temp file. */
const once = (act: string): string => `if (globalThis.came) return; globalThis.came = true; ${act}`;

/** Every command that copies a comment into a project note. `saved`: the only other file that has the comment. */
type Case = [name: string, saved: RegExp, before: string[], args: (taskId: string) => string[]];
const COMMANDS: Case[] = [
  ['tco comment', /-state\.json$/u, [], id => ['comment', id, COMMENT]],
  ['tco stop --comment', /inbox\/.*\.jsonl$/u, [], id => ['stop', id, '--comment', COMMENT, '--focus', '4', '--energy', '3']],
  ['tco review --comment', /inbox\/.*\.jsonl$/u, ['stop'], id => ['review', id, '--comment', COMMENT]],
];

describe('a project note another writer changes while tco is copying a comment into it (CLI E2E, LEV-535)', () => {
  let box: Sandbox;
  let taskId: string;

  const prepare = (before: string[]): void => {
    box?.dispose();
    box = new Sandbox();
    expect(box.json('project', 'add', 'Log').status).toBe(0);
    writeFileSync(box.path(PROJECT), BEFORE);
    taskId = box.json<{ taskId: string }>('add', 'Writing', '--project', '[[Project - Log]]').body.taskId;
    for (const command of ['start', ...before]) expect(box.json(command, taskId).status).toBe(0);
  };
  afterEach(() => box.dispose());

  const run = (args: string[], cut: string, act = '', more: Record<string, string> = {}): { status: number | null; body: Record<string, unknown>; looks: number } => {
    const preload = join(box.root, 'preload.cjs');
    const looks = join(box.root, 'looks');
    writeFileSync(preload, PRELOAD);
    writeFileSync(looks, '');
    const env = { NODE_OPTIONS: `--require ${preload.replaceAll('\\', '/')}`, NOTE: box.path(PROJECT), CUT: cut, OTHER, LOOKS: looks, ACT: act, ...more };
    const { status, stdout } = box.runWithEnv(env, ...args, '--json');
    return { status, body: JSON.parse(stdout) as Record<string, unknown>, looks: readFileSync(looks, 'utf8').split('\n').length - 1 };
  };
  const text = (path = PROJECT): string => readFileSync(box.path(path), 'utf8');
  /** How often each file of the vault that has the comment has it. */
  const copies = (): Record<string, number> => Object.fromEntries((readdirSync(box.vault, { recursive: true }) as string[])
    .filter(name => statSync(box.path(name)).isFile())
    .map((name): [string, number] => [name.replaceAll('\\', '/'), text(name).split(COMMENT).length - 1])
    .filter(([, count]) => count > 0));
  const savedAnd = (saved: RegExp, ...notes: string[]): Record<string, number> => {
    const file = Object.keys(copies()).find(path => saved.test(path));
    return Object.fromEntries([file ?? `no file like ${saved}`, ...notes].map(path => [path, 1]));
  };

  it.each(COMMANDS)('%s: whichever look at the note another writer comes after, both changes are in it and the comment is nowhere twice', (_name, saved, before, args) => {
    prepare(before);
    const { looks, status } = run(args(taskId), '0');
    expect(status).toBe(0);
    expect(looks).toBeGreaterThan(1);
    for (const cut of [...Array.from({ length: looks }, (_, at) => String(at + 1)), 'temp']) {
      prepare(before);
      const result = run(args(taskId), cut, once(APPEND));
      expect({ cut, status: result.status, success: result.body.success, warnings: result.body.warnings })
        .toEqual({ cut, status: 0, success: true, warnings: undefined });
      expect({ cut, kept: text().includes(OTHER.trim()), copies: copies() }).toEqual({ cut, kept: true, copies: savedAnd(saved, PROJECT) });
      expect(text()).toContain('    - Old\n        - ✓ done');
    }
  }, 120_000);

  it.each(COMMANDS)('%s gives up after 10 tries, says what is saved, and leaves the note to the other writer', (_name, saved, before, args) => {
    prepare(before);

    const { status, body } = run(args(taskId), 'temp');

    expect({ status, body }).toEqual({
      status: 1,
      body: { success: false, code: 'conflict', reason: 'note_changed', error: expect.stringContaining(`${PROJECT} kept changing`) },
    });
    expect(body.error).toMatch(/is saved/u);
    expect(text()).toBe(BEFORE + OTHER.repeat(10));
    expect(copies()).toEqual(savedAnd(saved));
    expect(readdirSync(box.path('TaskChute/Projects')).filter(name => name.startsWith('.'))).toEqual([]);
  }, 60_000);

  it.each(COMMANDS)('%s only plans the copy under --dry-run and TCO_READONLY, however often the note changes', (_name, _saved, before, args) => {
    prepare(before);
    const plannedWrites = expect.arrayContaining([expect.objectContaining({ op: 'write', path: expect.stringMatching(/Project - Log\.md$/u) })]);

    const dryRun = run([...args(taskId), '--dry-run'], 'every');
    const readonly = run(args(taskId), 'every', '', { TCO_READONLY: '1' });

    expect(dryRun).toMatchObject({ status: 0, body: { success: true, dryRun: true, plannedWrites } });
    expect(readonly).toMatchObject({ status: 1, body: { success: false, code: 'readonly', error: 'TCO_READONLY is set; refusing to write', plannedWrites } });
    expect(text()).toBe(BEFORE + OTHER.repeat(dryRun.looks + readonly.looks));
    expect(copies()).toEqual({});
  }, 30_000);

  describe.each(COMMANDS)('%s, tried again', (_name, saved, before, args) => {
    beforeEach(() => prepare(before));

    it('warns, as for a note that was never there, when the note is gone', () => {
      const { status, body } = run(args(taskId), 'temp', once('fs.unlinkSync(NOTE);'));

      expect({ status, warnings: body.warnings }).toEqual({ status: 0, warnings: [expect.objectContaining({ code: 'project-not-found' })] });
      expect(copies()).toEqual(savedAnd(saved));
    });

    it('follows the link to where the note was moved', () => {
      const act = 'const to = path.join(process.env.TCO_VAULT_PATH, "Moved"); fs.mkdirSync(to); fs.renameSync(NOTE, path.join(to, path.basename(NOTE)));';

      const { status, body } = run(args(taskId), 'temp', once(act));

      expect({ status, warnings: body.warnings }).toEqual({ status: 0, warnings: undefined });
      expect(copies()).toEqual(savedAnd(saved, 'Moved/Project - Log.md'));
      expect(readdirSync(box.path('TaskChute/Projects'))).toEqual([]);
    });

    it('adds the log section again when the other writer took it out', () => {
      const { status } = run(args(taskId), 'temp', once('fs.writeFileSync(NOTE, "another body\\n");'));

      expect(status).toBe(0);
      expect(text()).toMatch(new RegExp(`^another body\\n\\n## ログ\\n[^]*    - Writing\\n        - .*${COMMENT}\\n$`, 'u'));
    });

    it('does not try again when the note cannot be read', () => {
      const act = once(`${APPEND} const { readFile } = fs.promises; fs.promises.readFile = async (file, ...rest) => {
        if (String(file) !== NOTE) return readFile(file, ...rest);
        fs.appendFileSync(process.env.LOOKS + '.reads', '.');
        throw Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' });
      };`);

      const { status, body } = run(args(taskId), '2', act);

      expect({ status, body }).toEqual({ status: 1, body: { success: false, code: 'io_error', error: expect.stringContaining('EIO') } });
      expect(text()).toBe(BEFORE + OTHER);
      expect(readFileSync(join(box.root, 'looks.reads'), 'utf8')).toBe('.');
    });
  });

  /** The command the failure names in quotes, without the --json that box.json adds. */
  const named = (body: Record<string, unknown>, command: string): string[] => {
    const [, args] = String(body.error).match(new RegExp(`"tco (${command} \\S+) --json"`, 'u')) ?? [];
    return (args ?? `(no ${command} in the error)`).split(' ');
  };

  it('tco comment names a command that shows the comment', () => {
    prepare([]);

    const { body } = run(['comment', taskId, COMMENT], 'temp');

    const listed = box.json<{ tasks: Array<{ comments: Array<{ text: string }> }> }>(...named(body, 'list'));
    expect(listed.body.tasks.flatMap(task => task.comments.map(comment => comment.text))).toEqual([COMMENT]);
  }, 30_000);

  it('tco review names a command that shows the comment', () => {
    prepare(['stop']);

    const { body } = run(['review', taskId, '--comment', COMMENT], 'temp');

    const logged = box.json<{ executions: Array<{ executionComment: string | null }> }>(...named(body, 'log'));
    expect(logged.body.executions.map(entry => entry.executionComment)).toEqual([COMMENT]);
  }, 30_000);

  it.each([[[]], [['--instance']]])('tco stop stops the timer and says not to run it again, and run again it changes nothing (%j)', given => {
    prepare([]);
    const running = box.json<{ tasks: Array<{ taskId: string; instanceId: string }> }>('list').body.tasks.find(row => row.taskId === taskId)!;
    const stop = ['stop', taskId, ...given.flatMap(option => [option, running.instanceId])];
    const review = ['--comment', COMMENT, '--focus', '4', '--energy', '3'];
    const files = (): string[] => (readdirSync(box.vault, { recursive: true }) as string[]).sort()
      .filter(name => statSync(box.path(name)).isFile()).map(name => `${name}\n${text(name)}`);

    const { body } = run([...stop, ...review], 'temp');

    expect(body.error).toMatch(/its timer is stopped: do not run the command again\. Only the project note does not have the comment: add it there by hand\.$/u);
    expect(JSON.parse(text('TaskChute/Log/running-task.json'))).toEqual([]);
    expect(box.json<{ executions: unknown[] }>('log').body.executions)
      .toEqual([expect.objectContaining({ executionComment: COMMENT, focusLevel: 4, energyLevel: 3 })]);
    const after = files();
    for (const again of [[...stop, ...review], stop]) {
      expect(box.json(...again)).toMatchObject({ status: 1, body: { success: false, code: 'conflict', error: expect.stringMatching(/is not running/u) } });
      expect(files()).toEqual(after);
    }
  }, 30_000);
});
