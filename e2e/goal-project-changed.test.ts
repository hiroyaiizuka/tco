import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { OTHER, PRELOAD } from './otherWriter';
import { runTco, Sandbox } from './tco';

const GOALS = 'TaskChute/Goals';
const PROJECTS = 'TaskChute/Projects';
const ROOMS = 'TaskChute/AI/Projects';
const goal = (name: string): string => `${GOALS}/Goal - ${name}.md`;
const project = (name: string): string => `${PROJECTS}/Project - ${name}.md`;
const AGENTS = `${ROOMS}/Project - Room/AGENTS.md`;
const LEGACY = 'Notes/Old instructions.md';

const VAULT: Record<string, string> = {
  '.obsidian/plugins/taskchute-plus/data.json': JSON.stringify({ locationMode: 'vaultRoot', goalFeatureEnabled: true, goalsFolder: GOALS }),
  [goal('Top')]: '---\nstatus: todo\norder: 1\n---\n## 目的\n\ntop\n',
  [goal('A')]: '---\nparent_goal: "[[Goal - Top]]"\nstatus: todo\norder: 1\n---\n## 目的\n\na\n',
  [goal('B')]: '---\nparent_goal: "[[Goal - Top]]"\nstatus: todo\norder: 2\n---\n## 目的\n\nb\n',
  [goal('C')]: '---\nparent_goal: "[[Goal - Top]]"\nstatus: todo\norder: 3\n---\n## 目的\n\nc\n',
  [goal('D')]: '---\nparent_goal: "[[Goal - Top]]"\nstatus: todo\ndue: 2026-12-31\norder: 4\n---\n## 目的\n\nold purpose\n\n## 成功ライン\n\nold line\n',
  [project('Room')]: `---\nstatus: todo\ngoal: "[[Goal - A]]"\nai_instructions: "[[${ROOMS}/Project - Room/AGENTS]]"\n---\nroom body\n`,
  [AGENTS]: 'old rules\n',
  [project('Plain')]: '---\nstatus: todo\n---\nplain body\n',
  [project('Legacy')]: '---\nstatus: todo\nai_instructions: "[[Old instructions]]"\n---\nlegacy body\n',
  [LEGACY]: '---\ntaskchute_kind: project-instructions\n---\nold rules\n',
};

/** Every command that writes a goal, a project or an AI instructions note, with one note it writes over. */
type Case = [name: string, note: string, args: string[]];
const ORDER = ['goal', 'edit', 'D', '--order', '1'];
const MIGRATE = ['project', 'edit', 'Legacy', '--status', 'done', '--instructions', 'new rules'];
const COMMANDS: Case[] = [
  ['goal edit --status', goal('D'), ['goal', 'edit', 'D', '--status', 'done']],
  ['goal edit --parent', goal('D'), ['goal', 'edit', 'D', '--parent', 'A']],
  ['goal edit --no-parent', goal('D'), ['goal', 'edit', 'D', '--no-parent']],
  ['goal edit --due', goal('D'), ['goal', 'edit', 'D', '--due', '2027-01-31']],
  ['goal edit --no-due', goal('D'), ['goal', 'edit', 'D', '--no-due']],
  ['goal edit --purpose', goal('D'), ['goal', 'edit', 'D', '--purpose', 'mine']],
  ['goal edit --success-line', goal('D'), ['goal', 'edit', 'D', '--success-line', 'mine']],
  ['goal edit --order, the goal', goal('D'), ORDER],
  ['goal edit --order, its first sibling', goal('A'), ORDER],
  ['goal edit --order, its last sibling', goal('C'), ORDER],
  ['goal edit --parent --order, the new sibling', goal('Top'), ['goal', 'edit', 'D', '--no-parent', '--order', '1']],
  ['project edit --status', project('Room'), ['project', 'edit', 'Room', '--status', 'done']],
  ['project edit --goal', project('Room'), ['project', 'edit', 'Room', '--goal', 'B']],
  ['project edit --no-goal', project('Room'), ['project', 'edit', 'Room', '--no-goal']],
  ['project edit --instructions', AGENTS, ['project', 'edit', 'Room', '--instructions', 'new rules']],
  ['project edit --status --instructions, the instructions', AGENTS, ['project', 'edit', 'Room', '--status', 'done', '--instructions', 'new rules']],
  ['project edit --status --instructions, the project', project('Room'), ['project', 'edit', 'Room', '--status', 'done', '--instructions', 'new rules']],
  ['project edit --instructions into a new room', project('Plain'), ['project', 'edit', 'Plain', '--instructions', 'new rules']],
  ['project edit --instructions from an old note, the project', project('Legacy'), MIGRATE],
];
/** The command asks for what the note holds already: there is nothing to write, only to check. */
const SAME: Case[] = [
  ['goal edit --status, as it is', goal('D'), ['goal', 'edit', 'D', '--status', 'todo']],
  ['goal edit --order, as it is', goal('D'), ['goal', 'edit', 'D', '--order', '4']],
  ['project edit --status, as it is', project('Room'), ['project', 'edit', 'Room', '--status', 'todo']],
  ['project edit --instructions, as they are', AGENTS, ['project', 'edit', 'Room', '--instructions', 'old rules']],
];

describe('a goal, project or AI instructions note another writer changes while tco is writing it (CLI E2E, LEV-535)', () => {
  let sandbox: Sandbox;

  const fresh = (): void => {
    sandbox?.dispose();
    sandbox = new Sandbox();
    for (const [path, text] of Object.entries(VAULT)) {
      mkdirSync(dirname(sandbox.path(path)), { recursive: true });
      writeFileSync(sandbox.path(path), text);
    }
  };
  beforeEach(fresh);
  afterEach(() => sandbox.dispose());

  /** Every file of the vault, hidden ones too, by its path. */
  const files = (): Record<string, string> => Object.fromEntries((readdirSync(sandbox.vault, { recursive: true }) as string[])
    .map(name => sandbox.path(name))
    .filter(path => statSync(path).isFile())
    .map(path => [relative(sandbox.vault, path).replaceAll('\\', '/'), readFileSync(path, 'utf8')]));

  /** Run the command with the other writer at `cut` ('0': never) of `note`. */
  const run = (note: string, args: string[], cut: string, act = '', input?: string, more: Record<string, string> = {}): { status: number | null; body: Record<string, unknown>; looks: number } => {
    const preload = join(sandbox.root, 'preload.cjs');
    const looks = join(sandbox.root, 'looks');
    writeFileSync(preload, PRELOAD);
    writeFileSync(looks, '');
    const env = { NODE_OPTIONS: `--require ${preload.replaceAll('\\', '/')}`, NOTE: sandbox.path(note), CUT: cut, OTHER, LOOKS: looks, ACT: act, ...more };
    const result = runTco(sandbox, [...args, '--json'], input, env);
    return { status: result.status, body: JSON.parse(result.stdout) as Record<string, unknown>, looks: readFileSync(looks, 'utf8').split('\n').length - 1 };
  };
  const looksAt = (note: string, args: string[]): number => {
    const { looks, status } = run(note, args, '0');
    expect(status).toBe(0);
    return looks;
  };
  const refused = (note: string): object =>
    ({ success: false, code: 'conflict', reason: 'note_changed', error: expect.stringContaining(`${note} was changed, moved or removed`) });
  const failed = (...says: string[]): object => ({ success: false, code: 'io_error', error: expect.stringMatching(new RegExp(says.join('[^]*'), 'u')) });

  it.each(COMMANDS)('%s writes the note when nobody else does', (_name, note, args) => {
    const { status, body } = run(note, args, '0');

    expect({ status, success: body.success }).toEqual({ status: 0, success: true });
    expect(files()[note]).not.toBe(VAULT[note]);
  });

  it.each([...COMMANDS, ...SAME])('%s: whichever look at the note another writer comes after, only what they wrote is in the vault', (_name, note, args) => {
    const looks = looksAt(note, args);
    fresh();
    const before = files();
    const unwritten = SAME.some(([, , same]) => same === args);
    // With nothing to write, nothing is after the last look of the check but what tco reads to print it.
    const last = unwritten ? 3 : looks;
    for (let nth = 1; nth <= last; nth += 1) {
      fresh();
      const { status, body } = run(note, args, String(nth));
      expect({ nth, status, body, files: files() })
        .toEqual({ nth, status: 1, body: refused(note), files: { ...before, [note]: VAULT[note] + OTHER } });
    }
    expect(last).toBeGreaterThan(2);
  }, 120_000);

  it.each(COMMANDS)('%s: only what another writer wrote right before tco replaces the note is in the vault', (_name, note, args) => {
    const before = files();

    expect(run(note, args, 'temp')).toMatchObject({ status: 1, body: refused(note) });

    expect(files()).toEqual({ ...before, [note]: VAULT[note] + OTHER });
  });

  it.each(COMMANDS)('%s --dry-run and TCO_READONLY refuse a note that changed since tco chose by it', (_name, note, args) => {
    expect(run(note, [...args, '--dry-run'], '2')).toMatchObject({ status: 1, body: refused(note) });
    fresh();
    expect(run(note, args, '2', '', undefined, { TCO_READONLY: '1' })).toMatchObject({ status: 1, body: refused(note) });
    fresh();
    const before = files();
    expect(run(note, args, '0', '', undefined, { TCO_READONLY: '1' })).toMatchObject({ status: 1, body: { success: false, error: 'TCO_READONLY is set; refusing to write' } });
    expect(files()).toEqual(before);
  });

  it.each(COMMANDS)('%s refuses a note whose modification time alone changed', (_name, note, args) => {
    const act = 'const { atime, mtimeMs } = fs.statSync(NOTE); fs.utimesSync(NOTE, atime, new Date(mtimeMs - 60_000))';
    const before = files();
    for (const cut of ['2', 'temp']) {
      fresh();
      expect({ cut, ...run(note, args, cut, act) }).toMatchObject({ cut, status: 1, body: refused(note) });
      expect(files()).toEqual(before);
    }
  });

  it.each([
    ['the same field', goal('D'), ['goal', 'edit', 'D', '--status', 'done'], 'status: todo', 'status: in-progress'],
    ['the same section', goal('D'), ['goal', 'edit', 'D', '--purpose', 'mine'], 'old purpose', 'theirs'],
    ['the order', goal('B'), ORDER, 'order: 2', 'order: 9'],
    ['the same field of a project', project('Room'), ['project', 'edit', 'Room', '--status', 'done'], 'status: todo', 'status: in-progress'],
    ['the instructions', AGENTS, ['project', 'edit', 'Room', '--instructions', 'new rules'], 'old rules', 'their rules'],
    ['the old instructions', LEGACY, MIGRATE, 'old rules', 'their rules'],
  ])('keeps %s as another writer set it once tco has read every note', (_what, note, args, mine, theirs) => {
    const before = files();
    const act = `fs.writeFileSync(NOTE, fs.readFileSync(NOTE, 'utf8').replace(${JSON.stringify(mine)}, ${JSON.stringify(theirs)}))`;

    expect(run(note, args, '2', act)).toMatchObject({ status: 1, body: refused(note) });

    expect(files()).toEqual({ ...before, [note]: VAULT[note].replace(mine, theirs) });
  });

  describe.each([
    ['moved away', null],
    ['moved away, with another note in its place', '---\nstatus: hold\n---\nanother\n'],
    ['gone', undefined],
  ])('a note %s since tco read it', (_what, inPlace) => {
    const act = inPlace === undefined
      ? 'fs.unlinkSync(NOTE)'
      : `fs.renameSync(NOTE, path.join(process.env.TCO_VAULT_PATH, 'moved.md')); ${inPlace === null ? '' : `fs.writeFileSync(NOTE, ${JSON.stringify(inPlace)})`}`;

    it.each(COMMANDS)('%s writes nothing anywhere', (_name, note, args) => {
      const looks = looksAt(note, args);
      fresh();
      const left: Record<string, string> = { ...files(), 'moved.md': VAULT[note], [note]: inPlace ?? '' };
      if (inPlace === undefined) delete left['moved.md'];
      if (typeof inPlace !== 'string') delete left[note];
      for (const cut of [...Array.from({ length: looks - 1 }, (_, at) => String(at + 2)), 'temp']) {
        fresh();
        const { status, body } = run(note, args, cut, act);
        expect({ cut, status, body, files: files() }).toEqual({ cut, status: 1, body: refused(note), files: left });
      }
    }, 120_000);
  });

  it.each([
    ['goal edit', goal('D'), `${GOALS}/0/Goal - D.md`, ['goal', 'edit', 'D', '--status', 'done']],
    ['project edit', project('Plain'), `${PROJECTS}/0/Project - Plain.md`, ['project', 'edit', 'Plain', '--status', 'done']],
  ])('%s never turns to another note of the same name', (_name, note, twin, args) => {
    const act = `const twin = path.join(process.env.TCO_VAULT_PATH, ${JSON.stringify(twin)}); fs.mkdirSync(path.dirname(twin)); fs.writeFileSync(twin, 'a twin');`;

    expect(run(note, args, '2', act)).toMatchObject({ status: 0, body: { success: true, changed: true } });

    expect(files()[twin]).toBe('a twin');
    expect(files()[note]).toBe(VAULT[note].replace('status: todo', 'status: done'));
  });

  it.each([
    ['goal edit', goal('D'), `${GOALS}/0/Goal - D.md`, ['goal', 'edit', goal('D'), '--status', 'done']],
    ['project edit', project('Plain'), `${PROJECTS}/0/Project - Plain.md`, ['project', 'edit', project('Plain'), '--status', 'done']],
  ])('%s by path writes that note or none when it is away for a moment', (_name, note, twin, args) => {
    const outcomes = ['list1', 'list2', 'list3'].map(cut => {
      fresh();
      mkdirSync(dirname(sandbox.path(twin)));
      writeFileSync(sandbox.path(twin), VAULT[note]);
      const { status, body } = run(note, args, cut);
      expect(files()[twin]).toBe(VAULT[note]);
      expect(files()[note]).toBe(status === 0 ? VAULT[note].replace('status: todo', 'status: done') : VAULT[note]);
      return status === 0 ? 'written' : body.code;
    });
    expect(new Set(outcomes)).toEqual(new Set(['not_found', 'written']));
  });

  it.each([
    ['the goals folder', GOALS, goal('D'), ['goal', 'edit', 'D', '--status', 'done']],
    ['the projects folder', PROJECTS, project('Plain'), ['project', 'edit', 'Plain', '--status', 'done']],
    ['the folder of the instructions', dirname(AGENTS), AGENTS, ['project', 'edit', 'Room', '--instructions', 'new rules']],
  ])('writes through %s that is a link, and nothing once the link leads elsewhere', (_what, folder, note, args) => {
    const linked = (cut: string): ReturnType<typeof run> => {
      fresh();
      renameSync(sandbox.path(folder), sandbox.path('original'));
      mkdirSync(sandbox.path('replacement'));
      writeFileSync(sandbox.path('replacement', basename(note)), VAULT[note] + OTHER);
      // As another spelling of the note, a linked room is found by its real path.
      if (folder === dirname(AGENTS)) writeFileSync(sandbox.path(project('Room')), VAULT[project('Room')].replace(`${dirname(AGENTS)}/AGENTS`, 'original/AGENTS'));
      symlinkSync(sandbox.path('original'), sandbox.path(folder), 'junction');
      const act = `const folder = path.dirname(NOTE); fs.unlinkSync(folder); fs.symlinkSync(${JSON.stringify(sandbox.path('replacement'))}, folder, 'junction')`;
      return run(note, args, cut, act);
    };
    const original = (): string => readFileSync(sandbox.path('original', basename(note)), 'utf8');

    expect(linked('0')).toMatchObject({ status: 0, body: { success: true } });
    expect(original()).not.toBe(VAULT[note]);
    if (folder === dirname(AGENTS)) return;
    const { looks } = linked('0');
    for (const cut of [...Array.from({ length: looks }, (_, at) => String(at + 1)), 'temp']) {
      expect({ cut, ...linked(cut) }).toMatchObject({ cut, status: 1, body: refused(note) });
      expect([cut, original(), readFileSync(sandbox.path('replacement', basename(note)), 'utf8')]).toEqual([cut, VAULT[note], VAULT[note] + OTHER]);
      expect(['original', 'replacement'].flatMap(name => readdirSync(sandbox.path(name))).filter(name => name.startsWith('.'))).toEqual([]);
    }
  }, 60_000);

  describe('the old instructions note an edit moves to the trash', () => {
    it.each([
      ['changed', `fs.appendFileSync(NOTE, ${JSON.stringify(OTHER)})`, VAULT[LEGACY] + OTHER],
      ['replaced by another note', 'fs.unlinkSync(NOTE); fs.writeFileSync(NOTE, "another note");', 'another note'],
      ['gone', 'fs.unlinkSync(NOTE)', undefined],
    ])('stays where it is when it is %s, and the edit is undone', (_what, act, theirs) => {
      const looks = looksAt(LEGACY, MIGRATE);
      fresh();
      const left = files();
      if (theirs === undefined) delete left[LEGACY];
      else left[LEGACY] = theirs;
      // Nothing is between the last look and the move to the trash, which takes whatever is there by then.
      for (let nth = 2; nth < looks; nth += 1) {
        fresh();
        const { status, body } = run(LEGACY, MIGRATE, String(nth), act);
        expect({ nth, status, body, files: files() }).toEqual({ nth, status: 1, body: refused(LEGACY), files: left });
      }
      expect(looks).toBeGreaterThan(4);
    }, 60_000);
  });

  describe('an edit of several notes that is refused at a later one', () => {
    /** The text of the vault's files when the first of the notes are as the other writer left them. */
    const FIRST = `const first = path.join(process.env.TCO_VAULT_PATH, ${JSON.stringify(goal('D'))});`;
    const APPEND = `fs.appendFileSync(NOTE, ${JSON.stringify(OTHER)});`;

    it('says what it put back when every note is as it was', () => {
      const { status, body } = run(goal('C'), ORDER, 'temp');

      expect({ status, body }).toEqual({ status: 1, body: refused(goal('C')) });
      expect(body.error).toContain('All previously updated goal notes were restored.');
    });

    it('writes nothing at all when a later note changed before the first write', () => {
      const times = (): number[] => [goal('D'), goal('A'), goal('B')].map(note => statSync(sandbox.path(note)).mtimeMs);
      const before = times();

      const { status, body } = run(goal('C'), ORDER, '2');

      expect({ status, body, times: times() }).toEqual({ status: 1, body: refused(goal('C')), times: before });
      expect(body.error).not.toContain('restored');
    });

    it.each([
      ['what another writer added to', 'fs.appendFileSync(first, "theirs");', 'theirs'],
      ['the modification time another writer gave', 'const { atime, mtimeMs } = fs.statSync(first); fs.utimesSync(first, atime, new Date(mtimeMs - 60_000));', ''],
    ])('keeps %s a note it had written, and names it', (_what, act, added) => {
      const before = files();

      const { status, body } = run(goal('B'), ORDER, 'temp', `${FIRST} ${act} ${APPEND}`);

      expect({ status, body }).toEqual({ status: 1, body: failed(goal('B'), 'Could not restore', goal('D')) });
      expect(String(body.error).split('Could not restore')[1]).not.toContain(goal('A'));
      expect(files()).toEqual({ ...before, [goal('B')]: VAULT[goal('B')] + OTHER, [goal('D')]: `${VAULT[goal('D')].replace('order: 4', 'order: 1')}${added}` });
    });

    it('names a note it could not put back', () => {
      const act = `${APPEND} const { rename } = fs.promises; fs.promises.rename = async (from, to) => {
        if (path.basename(to) === 'Goal - D.md') throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' });
        return rename(from, to);
      };`;

      expect(run(goal('B'), ORDER, 'temp', act)).toMatchObject({ status: 1, body: failed(goal('B'), 'Could not restore', goal('D')) });

      expect(files()[goal('D')]).toBe(VAULT[goal('D')].replace('order: 4', 'order: 1'));
      expect(files()[goal('A')]).toBe(VAULT[goal('A')]);
    });

    it('keeps what another writer added to the instructions it had written', () => {
      const args = ['project', 'edit', 'Room', '--status', 'done', '--instructions', 'new rules'];
      const act = `fs.appendFileSync(path.join(process.env.TCO_VAULT_PATH, ${JSON.stringify(AGENTS)}), 'theirs'); ${APPEND}`;
      const before = files();

      expect(run(project('Room'), args, 'temp', act)).toMatchObject({ status: 1, body: failed(project('Room'), AGENTS, 'could not be restored') });

      expect(files()).toEqual({ ...before, [project('Room')]: VAULT[project('Room')] + OTHER, [AGENTS]: 'new rules\ntheirs' });
    });

    it('keeps what another writer added to the project note it had linked to the new room, and the room with it', () => {
      const looks = looksAt(LEGACY, MIGRATE);
      fresh();
      const act = `fs.appendFileSync(path.join(process.env.TCO_VAULT_PATH, ${JSON.stringify(project('Legacy'))}), 'theirs'); ${APPEND}`;

      const { status, body } = run(LEGACY, MIGRATE, String(looks - 1), act);

      expect({ status, body }).toEqual({ status: 1, body: failed(LEGACY, 'Could not restore', project('Legacy'), `${ROOMS}/Project - Legacy`) });
      expect(files()[LEGACY]).toBe(VAULT[LEGACY] + OTHER);
      expect(files()[project('Legacy')]).toMatch(/^---\nstatus: done\nai_instructions: "\[\[TaskChute\/AI\/Projects\/Project - Legacy\/AGENTS\]\]"\n---\nlegacy body\ntheirs$/u);
      expect(existsSync(sandbox.path(ROOMS, 'Project - Legacy', 'AGENTS.md'))).toBe(true);
    });
  });

  describe.each([
    ['a new room', 'Plain', ['project', 'edit', 'Plain', '--instructions', 'new rules'], 'new rules\n'],
    ['a new room for old instructions', 'Legacy', MIGRATE, 'new rules\n'],
  ])('%s that is taken back', (_what, name, args, mine) => {
    const room = `${ROOMS}/Project - ${name}`;
    const inRoom = (act: string): string => `const room = path.join(process.env.TCO_VAULT_PATH, ${JSON.stringify(room)}); ${act} fs.appendFileSync(NOTE, OTHER_TEXT);`
      .replace('OTHER_TEXT', JSON.stringify(OTHER));

    it('keeps the file another writer changed, and says to look at it', () => {
      const before = files();

      const { status, body } = run(project(name), args, 'temp', inRoom('fs.appendFileSync(path.join(room, "AGENTS.md"), "TEAM\\n");'));

      expect({ status, body }).toEqual({ status: 1, body: failed(project(name), 'Look at what is there now', `${room}/AGENTS.md`) });
      expect(body.error).not.toMatch(/by hand|Nothing this run made is left/u);
      const { [`${room}/AGENTS.md`]: agents, ...rest } = files();
      expect(agents.endsWith(`${mine}TEAM\n`)).toBe(true);
      expect(rest).toEqual({ ...before, [project(name)]: VAULT[project(name)] + OTHER });
    });

    it('keeps the file another writer wrote over with a text of their own, and the one they added', () => {
      const before = files();

      const { status, body } = run(project(name), args, 'temp', inRoom(
        'fs.writeFileSync(path.join(room, "CLAUDE.md"), "theirs"); fs.writeFileSync(path.join(room, "sources", "Extra.md"), "extra");'));

      expect({ status, body }).toEqual({ status: 1, body: failed('Look at what is there now', `${room}/CLAUDE.md`, `${room}/sources`) });
      expect(files()).toEqual({
        ...before, [project(name)]: VAULT[project(name)] + OTHER, [`${room}/CLAUDE.md`]: 'theirs', [`${room}/sources/Extra.md`]: 'extra',
      });
    });

    // Another room starts with the same CLAUDE.md, MEMORY.md and sources/, so the text alone does not say whose file it is.
    it('keeps the link to a file of the same text that another writer put in the place of a file of the room', () => {
      const CLAUDE = `${ROOMS}/Project - Room/CLAUDE.md`;
      writeFileSync(sandbox.path(CLAUDE), '@AGENTS.md\n');
      const before = files();

      const { status, body } = run(project(name), args, 'temp', inRoom(
        `const claude = path.join(room, "CLAUDE.md"); fs.renameSync(claude, path.join(process.env.TCO_VAULT_PATH, "Moved.md")); fs.symlinkSync(path.join("..", "Project - Room", "CLAUDE.md"), claude);`));

      expect({ status, body }).toEqual({ status: 1, body: failed(project(name), 'Look at what is there now', `${room}/CLAUDE.md`) });
      expect(lstatSync(sandbox.path(room, 'CLAUDE.md')).isSymbolicLink()).toBe(true);
      expect(files()).toEqual({
        ...before, [project(name)]: VAULT[project(name)] + OTHER, 'Moved.md': '@AGENTS.md\n', [`${room}/CLAUDE.md`]: '@AGENTS.md\n',
      });
    });

    it('keeps the files of another room of the same texts that another writer put in its place', () => {
      const before = files();

      const { status, body } = run(project(name), args, 'temp', inRoom(
        'fs.renameSync(room, path.join(process.env.TCO_VAULT_PATH, "Moved")); fs.cpSync(path.join(process.env.TCO_VAULT_PATH, "Moved"), room, { recursive: true });'));

      expect({ status, body }).toEqual({ status: 1, body: failed(project(name), 'Look at what is there now', `${room}/MEMORY.md`, `${room}/CLAUDE.md`, `${room}/AGENTS.md`) });
      const made = { 'AGENTS.md': files()['Moved/AGENTS.md'], 'CLAUDE.md': '@AGENTS.md\n', 'MEMORY.md': '' };
      expect(made['AGENTS.md'].endsWith(mine)).toBe(true);
      const under = (folder: string): Record<string, string> => Object.fromEntries(Object.entries(made).map(([file, text]) => [`${folder}/${file}`, text]));
      expect(files()).toEqual({ ...before, [project(name)]: VAULT[project(name)] + OTHER, ...under('Moved'), ...under(room) });
    });
  });

  describe('a new room whose instructions have U+FFFD in them, taken back', () => {
    const AGENTS_FILE = `${ROOMS}/Project - Plain/AGENTS.md`;
    const EDIT = ['project', 'edit', 'Plain', '--instructions', '\uFFFD\uFFFD'];
    const changed = { [project('Plain')]: VAULT[project('Plain')] + OTHER };

    it('is removed while it is as tco wrote it', () => {
      const before = files();

      const { status, body } = run(project('Plain'), EDIT, 'temp');

      expect({ status, body }).toEqual({ status: 1, body: refused(project('Plain')) });
      expect(files()).toEqual({ ...before, ...changed });
    });

    it('keeps the file another writer saved in another encoding, though it reads as the same text', () => {
      const before = files();

      const { status, body } = run(project('Plain'), EDIT, 'temp',
        `fs.writeFileSync(path.join(process.env.TCO_VAULT_PATH, ${JSON.stringify(AGENTS_FILE)}), Buffer.from([0x82, 0xa0, 0x0a])); fs.appendFileSync(NOTE, ${JSON.stringify(OTHER)});`);

      expect({ status, body }).toEqual({ status: 1, body: failed(project('Plain'), 'Look at what is there now', AGENTS_FILE) });
      expect(readFileSync(sandbox.path(AGENTS_FILE))).toEqual(Buffer.from([0x82, 0xa0, 0x0a]));
      expect(files()).toEqual({ ...before, ...changed, [AGENTS_FILE]: '\uFFFD\uFFFD\n' });
    });
  });

  describe('an instructions note tco reads for more than one reason is read once', () => {
    const settings = (goalsFolder: string): void =>
      writeFileSync(sandbox.path('.obsidian/plugins/taskchute-plus/data.json'), JSON.stringify({ locationMode: 'vaultRoot', goalFeatureEnabled: true, goalsFolder }));
    const EDIT_ROOM = ['project', 'edit', 'Room', '--instructions', 'new rules'];
    const linked = (): void => {
      symlinkSync(sandbox.path(ROOMS), sandbox.path('goalsLink'), 'junction');
      writeFileSync(sandbox.path(project('AAA')), '---\nai_instructions: "[[goalsLink/Project - Room/AGENTS]]"\n---\n');
    };
    /** The vault's files, each under its real path only: some versions of Node list what is behind the link too. */
    const realFiles = (): Record<string, string> => Object.fromEntries(Object.entries(files()).filter(([path]) => !path.startsWith('goalsLink/')));
    const mixed = (): void => writeFileSync(sandbox.path(project('Mix')), '---\nai_instructions: "[[Goal - B]]"\n---\n');

    it.each<[what: string, note: string, args: string[], prepare: () => void]>([
      ['under another name, through a link', AGENTS, EDIT_ROOM, linked],
      ['under another name, and as a goal', AGENTS, EDIT_ROOM, () => {
        linked();
        settings('goalsLink');
      }],
      ['as a goal, in the folder of the rooms', AGENTS, EDIT_ROOM, () => settings(ROOMS)],
      ['as the goal the project is given', goal('B'), ['project', 'edit', 'Mix', '--goal', 'B', '--instructions', 'new rules'], mixed],
    ])('%s: whichever look at it another writer comes after, what they wrote stays', (_what, note, args, prepareVault) => {
      prepareVault();
      const looks = looksAt(note, args);
      expect(files()[note]).toContain('new rules');
      expect(looks).toBeGreaterThan(2);
      for (const cut of [...Array.from({ length: looks }, (_, at) => String(at + 1)), 'temp']) {
        fresh();
        prepareVault();
        const before = realFiles();
        const { status, body } = run(note, args, cut);
        expect({ cut, status, body, files: realFiles() }).toEqual({ cut, status: 1, body: refused(note), files: { ...before, [note]: VAULT[note] + OTHER } });
      }
    }, 60_000);

    it('from the choice made after stdin on, not the one before it', () => {
      const args = ['project', 'edit', 'Mix', '--goal', 'B', '--instructions-file', '-'];
      mixed();
      expect(run(goal('B'), args, 'stdin', 'fs.writeFileSync(NOTE, "---\\nstatus: hold\\n---\\nbody\\n")', 'from stdin\n')).toMatchObject({ status: 0, body: { success: true } });
      expect(files()[goal('B')]).toBe('---\nstatus: hold\n---\n\nfrom stdin\n');

      fresh();
      mixed();
      const { looks } = run(goal('B'), args, '0', '', 'from stdin\n');
      // The first two are of the goal as it was chosen before stdin.
      expect(looks).toBeGreaterThan(4);
      for (let nth = 3; nth <= looks; nth += 1) {
        fresh();
        mixed();
        const { status, body } = run(goal('B'), args, String(nth), '', 'from stdin\n');
        expect({ nth, status, body, note: files()[goal('B')] }).toEqual({ nth, status: 1, body: refused(goal('B')), note: VAULT[goal('B')] + OTHER });
      }
    }, 60_000);
  });

  it('project edit reads its stdin before the notes, so a note that changes meanwhile is the one it edits', () => {
    const args = ['project', 'edit', 'Room', '--status', 'done', '--instructions-file', '-'];

    expect(run(project('Room'), args, 'stdin', '', 'from stdin\n')).toMatchObject({ status: 0, body: { success: true } });

    expect(files()[project('Room')]).toBe(VAULT[project('Room')].replace('status: todo', 'status: done') + OTHER);
    expect(files()[AGENTS]).toBe('from stdin\n');
  });
});
