import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { DAY_MS, dayOf } from './heldTco';
import { runTco, Sandbox } from './tco';

/**
 * Loaded into tco before dist/tco.js. Another writer adds OTHER to NOTE, in place as Obsidian does: right after tco's
 * look number CUT at the note (a stat or a read) came back, or, with CUT=temp, right after tco wrote the temp file that
 * is to replace it, or, with CUT=stdin, when tco turns to its stdin. LOOKS gets a line for each look before that temp
 * file: the ones after it are the last comparison. ACT, when given, is what the other writer does instead. With
 * CUT=list<n> the note is away only while tco lists its folder the nth time.
 */
const PRELOAD = `
const fsp = require('node:fs/promises');
const fs = require('node:fs');
const path = require('node:path');
const { readdir, readFile, stat, writeFile } = fsp;
const { NOTE, CUT, OTHER, LOOKS, ACT } = process.env;
let looks = 0;
let written = false;
const other = () => (ACT ? new Function('fs', 'path', 'NOTE', ACT)(fs, path, NOTE) : fs.appendFileSync(NOTE, OTHER));
if (CUT === 'stdin') {
  const { get } = Object.getOwnPropertyDescriptor(process, 'stdin');
  Object.defineProperty(process, 'stdin', { get() {
    Object.defineProperty(process, 'stdin', { get });
    other();
    return process.stdin;
  }, configurable: true });
}
const looking = real => async (file, ...rest) => {
  const seen = await real(file, ...rest);
  if (path.basename(String(file)) !== path.basename(NOTE) || written) return seen;
  looks += 1;
  fs.appendFileSync(LOOKS, 'look\\n');
  if (String(looks) === CUT) other();
  return seen;
};
let lists = 0;
fsp.readdir = async (folder, ...rest) => {
  if (path.basename(String(folder)) !== path.basename(path.dirname(NOTE)) || 'list' + (lists += 1) !== CUT) return readdir(folder, ...rest);
  fs.renameSync(NOTE, NOTE + '.away');
  try {
    return await readdir(folder, ...rest);
  } finally {
    fs.renameSync(NOTE + '.away', NOTE);
  }
};
fsp.readFile = looking(readFile);
fsp.stat = looking(stat);
fsp.writeFile = async (file, ...rest) => {
  await writeFile(file, ...rest);
  if (!path.basename(String(file)).startsWith('.' + path.basename(NOTE) + '.tmp-')) return;
  written = true;
  if (CUT === 'temp') other();
};
`;

const OTHER = '\nwritten by another writer\n';
const ID = 'tc-task-note-changed-1';
const NOW = Date.now();
const YESTERDAY = dayOf(NOW - DAY_MS);
const TODAY = dayOf(NOW);

const note = (...frontmatter: string[]): string =>
  ['---', `taskId: ${ID}`, 'tags:', '  - task', 'reminder_time: \'08:00\'', ...frontmatter, '---', '', '# 下書き', ''].join('\n');
const DATED = note(`target_date: '${YESTERDAY}'`);
const ROUTINE = note('isRoutine: true', 'routine_type: daily', 'routine_start: \'2026-01-01\'');
const AI = note('ai_task: true', 'ai_task_host: claude');
const LINKED = note('ai_task: true', 'obsidian_sync:', '  enabled: true', '  taskTitle: 朝会', '  matchType: exact');

/** Every command that writes a task's note: how it is run, the note it starts from, and what it writes there. */
type Case = [name: string, text: string, args: string[], writes: RegExp];
const COMMANDS: Case[] = [
  ['edit', DATED, ['edit', ID, '--title', '新しい名前'], /^title: 新しい名前$/mu],
  ['edit --no-parent', DATED, ['edit', ID, '--no-parent', '--title', '新しい名前'], /^title: 新しい名前$/mu],
  ['edit title:<name>', DATED, ['edit', 'title:下書き', '--title', '新しい名前'], /^title: 新しい名前$/mu],
  ['remind --time', DATED, ['remind', ID, '--time', '09:15'], /^reminder_time: '09:15'$/mu],
  ['remind --clear', DATED, ['remind', ID, '--clear'], /^---\n(?![^]*reminder_time)/u],
  ['routinize', DATED, ['routinize', ID, '--type', 'daily'], /^isRoutine: true$/mu],
  ['move --date', ROUTINE, ['move', ID, '--from', YESTERDAY, '--date', TODAY, '--slot', '8:00-12:00'], new RegExp(`^target_date: '${TODAY}'$`, 'mu')],
  ['ai link', AI, ['ai', 'link', ID, '--to', '朝会'], /^obsidian_sync:/mu],
  ['ai unlink', LINKED, ['ai', 'unlink', ID], /^---\n(?![^]*obsidian_sync)/u],
  ['ai schedule', AI, ['ai', 'schedule', ID, '--at', '23:59'], /^scheduled_time: '?"?23:59/mu],
  ['start --date <a past day>', DATED, ['start', ID, '--date', YESTERDAY], new RegExp(`^target_date: '${TODAY}'$`, 'mu')],
];
/** It writes nothing in the note, which goes to the trash. */
const DELETE: Case = ['delete --permanent', DATED, ['delete', ID, '--permanent', '--date', YESTERDAY], /(?!)/u];
/** The commands that write the note they were pointed at, pointed at it without its taskId. */
const SELECTED = ['title:下書き', 'running'].flatMap(selector => [...COMMANDS, DELETE]
  .filter(([name, , args]) => args.includes(ID) && !name.startsWith('start'))
  .map(([name, text, args, writes]): Case => [`${name}, by ${selector}`, text, args.map(arg => (arg === ID ? selector : arg)), writes]));

describe('a task note another writer changes while tco is writing it (CLI E2E, LEV-535)', () => {
  let sandbox: Sandbox;

  beforeEach(() => {
    sandbox = new Sandbox();
  });

  afterEach(() => sandbox.dispose());

  const NOTE = ['TaskChute', 'Task', '下書き.md'];
  const textOf = (): string => readFileSync(sandbox.path(...NOTE), 'utf8');
  const log = (name: string): string => sandbox.path('TaskChute', 'Log', name);
  const inTasks = (name: string): string => sandbox.path('TaskChute', 'Task', name);
  /** A file's text, or null when there is none. */
  const textAt = (path: string): string | null => (existsSync(path) ? readFileSync(path, 'utf8') : null);
  /** The only timer is the one of the note with that name. */
  const timerOf = (name: string): void => {
    mkdirSync(sandbox.path('TaskChute', 'Log'), { recursive: true });
    writeFileSync(log('running-task.json'), JSON.stringify([{
      date: YESTERDAY, taskTitle: '下書き', taskPath: `TaskChute/Task/${name}`, startTime: new Date(NOW).toISOString(), instanceId: 'own', taskId: ID,
    }]));
  };
  const hidden = (): string[] =>
    ['Task', 'Log'].flatMap(folder => readdirSync(sandbox.path('TaskChute', folder))).filter(name => name.startsWith('.'));

  /** Run the command on `text` with the other writer at `cut` ('0': never). */
  const run = (
    text: string, args: string[], cut: string, act = '', input = '', notePath = sandbox.path(...NOTE),
  ): { status: number | null; body: Record<string, unknown>; looks: number } => {
    const preload = join(sandbox.root, 'preload.cjs');
    const looks = join(sandbox.root, 'looks');
    writeFileSync(preload, PRELOAD);
    writeFileSync(looks, '');
    writeFileSync(notePath, text);
    const env = { NODE_OPTIONS: `--require ${preload.replaceAll('\\', '/')}`, NOTE: notePath, CUT: cut, OTHER, LOOKS: looks, ACT: act };
    const result = runTco(sandbox, [...args, '--json'], input, env);
    return { status: result.status, body: JSON.parse(result.stdout) as Record<string, unknown>, looks: readFileSync(looks, 'utf8').split('\n').length - 1 };
  };
  const fresh = (): void => {
    sandbox.dispose();
    sandbox = new Sandbox();
  };
  const refused = { success: false, code: 'conflict', reason: 'note_changed', error: expect.stringContaining(basename(NOTE[2])) };

  it.each(COMMANDS)('%s writes the note when nobody else does', (_name, text, args, writes) => {
    const { status, body } = run(text, args, '0');

    expect({ status, success: body.success }).toEqual({ status: 0, success: true });
    expect(textOf()).toMatch(writes);
  });

  it.each(COMMANDS)('%s leaves the note as the other writer left it right before tco replaces it', (_name, text, args) => {
    const { status, body } = run(text, args, 'temp');

    expect({ status, body }).toEqual({ status: 1, body: refused });
    expect(textOf()).toBe(text + OTHER);
    expect(hidden()).toEqual([]);
  });

  it.each(COMMANDS)('%s keeps the other writer\'s text, whichever look at the note it comes after', (name, text, args, writes) => {
    const { looks } = run(text, args, '0');
    const outcomes: string[] = [];
    for (let nth = 1; nth <= looks; nth += 1) {
      fresh();
      const { status, body } = run(text, args, String(nth));
      if (status === 0) {
        expect(textOf()).toMatch(writes);
        expect(textOf().endsWith(OTHER)).toBe(true);
      } else {
        expect({ status, body }).toEqual({ status: 1, body: refused });
        expect(textOf()).toBe(text + OTHER);
      }
      expect(hidden()).toEqual([]);
      outcomes.push(status === 0 ? 'written on the new text' : 'refused');
    }
    // The first look is at the note's modification time, which goes with the text read next: tco writes over no other
    // version, whatever it reads besides. Only start judges the note again after its list.
    const found = name.startsWith('start') ? outcomes.findIndex(outcome => outcome === 'refused') : 0;
    expect([found > 0, outcomes.length > found]).toEqual([name.startsWith('start'), true]);
    expect(outcomes).toEqual(outcomes.map((_, at) => (at < found ? 'written on the new text' : 'refused')));
  }, 60_000);

  describe.each([
    ['moved away', null],
    ['moved away, with another task\'s note in its place', note().replace(ID, 'tc-task-replaced')],
  ])('the note %s', (_what, inPlace) => {
    const MOVE = 'fs.renameSync(NOTE, path.join(NOTE, "../../../moved.md"));';
    const act = inPlace === null ? MOVE : `${MOVE} fs.writeFileSync(NOTE, ${JSON.stringify(inPlace)});`;

    it.each([...COMMANDS, DELETE])('%s never turns to another note of the same task once it has read the first', (name, text, args) => {
      const pair = ['下書き.md', '下書き 写し.md'];
      const withBoth = (cut: string, target: string): ReturnType<typeof run> => {
        fresh();
        for (const file of pair) writeFileSync(inTasks(file), text);
        return run(text, args, cut, act, '', inTasks(target));
      };
      // The one of the two tco writes: the first in the folder's order, or the one a title or a row names.
      withBoth('0', pair[0]);
      const [first] = pair.filter(file => textAt(inTasks(file)) !== text);
      const [other] = pair.filter(file => file !== first);
      const { looks } = withBoth('0', first);

      // Nothing is between the last look of a deletion and the move to the trash, which takes whatever is there by then.
      const last = name === DELETE[0] && inPlace !== null ? looks - 1 : looks;
      const outcomes: unknown[] = [];
      for (let nth = 2; nth <= last; nth += 1) {
        const { status, body } = withBoth(String(nth), first);
        outcomes.push([status, body.code, body.reason, ...[inTasks(first), inTasks(other), sandbox.path('moved.md')].map(textAt)]);
      }
      expect(outcomes.length).toBeGreaterThan(0);
      expect(outcomes).toEqual(outcomes.map(() => [1, 'conflict', 'note_changed', inPlace, text, text]));
    }, 60_000);
  });

  describe('the note a title or a timer chose', () => {
    const done = (text: string, writes: RegExp): void => {
      if (textAt(inTasks('下書き.md')) === null) expect(textAt(sandbox.path('.trash', '下書き.md'))).toBe(text);
      else expect(textOf()).toMatch(writes);
    };

    it.each(SELECTED)('%s: a copy of it made since, first in the folder\'s order, stays as it is', (_name, text, args, writes) => {
      const copy = `${text}a copy made meanwhile\n`;
      timerOf('下書き.md');

      const { status, body } = run(text, args, '2', `fs.writeFileSync(path.join(path.dirname(NOTE), 'AA.md'), ${JSON.stringify(copy)})`);

      expect([status, body.success, textAt(inTasks('AA.md'))]).toEqual([0, true, copy]);
      done(text, writes);
    });

    it.each(SELECTED)('%s: another note of the task stays as it is when the chosen one is away for a moment', (name, text, args, writes) => {
      // The list a title is looked up in is the first one of the folder.
      const since = name.endsWith('running') ? 1 : 2;
      const outcomes = [since, since + 1].map(nth => {
        fresh();
        timerOf('下書き.md');
        writeFileSync(inTasks('後の写し.md'), text);
        const { status, body } = run(text, args, `list${nth}`);
        expect(textAt(inTasks('後の写し.md'))).toBe(text);
        if (status === 0) {
          done(text, writes);
          return 'written';
        }
        expect({ status, body, text: textOf() }).toEqual({ status: 1, body: refused, text });
        return 'refused';
      });
      // Only these list the folder again, for the notes besides the one they write.
      expect(outcomes).toEqual([name.startsWith('ai ') ? 'refused' : 'written', 'written']);
    });

    it.each(SELECTED.filter(([name]) => name.endsWith('running')))('%s: is the one the timer names, not the first of its taskId', (_name, text, args, writes) => {
      writeFileSync(inTasks('AA.md'), text);
      timerOf('下書き.md');

      const { status, body } = run(text, args, '0');

      expect([status, body.success, textAt(inTasks('AA.md'))]).toEqual([0, true, text]);
      done(text, writes);
    });
  });

  it.each([
    ['edit --body-file -', ['edit', ID, '--body-file', '-']],
    ['edit --no-parent --body-file -', ['edit', ID, '--no-parent', '--body-file', '-']],
    ['edit title:<name> --body-file -', ['edit', 'title:下書き', '--body-file', '-']],
  ])('%s keeps what another writer added while tco waited for its stdin', (_name, args) => {
    expect(run(DATED, args, '0', '', 'new body\n')).toMatchObject({ status: 0, body: { success: true, changed: ['body'] } });
    fresh();

    expect(run(DATED, args, 'stdin', '', 'new body\n')).toMatchObject({ status: 1, body: refused });
    expect(textOf()).toBe(DATED + OTHER);
  });

  it('remind keeps a time another writer set in the place of the one tco read', () => {
    const { looks } = run(DATED, ['remind', 'title:下書き', '--time', '09:15'], '0');
    for (let nth = 1; nth <= looks; nth += 1) {
      fresh();
      const act = 'fs.writeFileSync(NOTE, fs.readFileSync(NOTE, "utf8").replace("08:00", "12:34"))';
      expect(run(DATED, ['remind', 'title:下書き', '--time', '09:15'], String(nth), act)).toMatchObject({ status: 1, body: refused });
      expect(textOf()).toBe(DATED.replace('08:00', '12:34'));
    }
  });

  it.each([[[]], [['--dry-run']]])('ai schedule title:<name> %j refuses a note whose modification time alone changed since it was chosen', flags => {
    const args = ['ai', 'schedule', 'title:下書き', '--at', '23:59', ...flags];
    const act = 'const { atime, mtimeMs } = fs.statSync(NOTE); fs.utimesSync(NOTE, atime, new Date(mtimeMs - 60_000))';
    const { looks, status } = run(AI, args, '0');
    expect(status).toBe(0);
    // The time is last looked at before the last read: under --dry-run, with no temp file to write, nothing looks after it.
    for (let nth = 1; nth <= looks - (flags.length === 0 ? 0 : 2); nth += 1) {
      fresh();
      expect([nth, run(AI, args, String(nth), act)]).toMatchObject([nth, { status: 1, body: refused }]);
      expect(textOf()).toBe(AI);
    }
  });

  it('remind running writes only while the note the timer names is as it was read', () => {
    const args = ['remind', 'running', '--time', '09:15'];
    const started = (cut: string): ReturnType<typeof run> => {
      fresh();
      timerOf(NOTE[2]);
      return run(DATED, args, cut);
    };
    const { looks, status } = started('0');
    expect(status).toBe(0);
    for (let nth = 1; nth <= looks; nth += 1) {
      expect(started(String(nth))).toMatchObject({ status: 1, body: refused });
      expect(textOf()).toBe(DATED + OTHER);
    }
  });

  it('writes through a linked task folder, and nothing once the link leads elsewhere', () => {
    const args = ['remind', ID, '--time', '09:15'];
    const linked = (cut: string): ReturnType<typeof run> => {
      fresh();
      const tasks = sandbox.path('TaskChute', 'Task');
      for (const folder of ['original', 'replacement']) mkdirSync(sandbox.path(folder));
      writeFileSync(sandbox.path('replacement', NOTE[2]), DATED + OTHER);
      rmSync(tasks, { recursive: true });
      symlinkSync(sandbox.path('original'), tasks, 'junction');
      const act = `const tasks = path.dirname(NOTE); fs.unlinkSync(tasks); fs.symlinkSync(${JSON.stringify(sandbox.path('replacement'))}, tasks, 'junction')`;
      return run(DATED, args, cut, act);
    };
    const original = (): string => readFileSync(sandbox.path('original', NOTE[2]), 'utf8');

    expect(linked('0')).toMatchObject({ status: 0, body: { success: true } });
    expect(original()).toContain('reminder_time: \'09:15\'');
    expect(linked('temp')).toMatchObject({ status: 1, body: refused });
    expect([original(), textOf()]).toEqual([DATED, DATED + OTHER]);
    expect(['original', 'replacement'].map(folder => readdirSync(sandbox.path(folder)))).toEqual([[NOTE[2]], [NOTE[2]]]);
  });

  it('delete --permanent trashes only the note it found, as it found it', () => {
    const args = ['delete', ID, '--permanent', '--date', TODAY];
    const trash = (): string[] => (existsSync(sandbox.path('.trash')) ? readdirSync(sandbox.path('.trash')) : []);
    const { looks, status } = run(DATED, args, '0');
    expect([status, trash()]).toEqual([0, [NOTE[2]]]);
    for (let nth = 2; nth < looks; nth += 1) {
      fresh();
      expect(run(DATED, args, String(nth), 'fs.writeFileSync(NOTE, fs.readFileSync(NOTE, "utf8").replace(/^taskId: .*$/mu, "taskId: tc-task-other"))'))
        .toMatchObject({ status: 1, body: refused });
      expect(textOf()).toContain('taskId: tc-task-other');
      expect([trash(), existsSync(log(`${TODAY.slice(0, 7)}-state.json`))]).toEqual([[], false]);
    }
    expect(looks).toBeGreaterThan(2);
  });

  describe('what move and start write besides the note', () => {
    const days = (): Record<string, { hiddenRoutines: unknown[]; slotOverrides: Record<string, string> }> =>
      (JSON.parse(readFileSync(log(`${TODAY.slice(0, 7)}-state.json`), 'utf8')) as { days: ReturnType<typeof days> }).days;
    const [, , moveArgs] = COMMANDS.find(([name]) => name === 'move --date')!;
    const [, , startArgs] = COMMANDS.find(([name]) => name.startsWith('start'))!;

    it('move puts the days back as they were, and says so', () => {
      const { body } = run(ROUTINE, moveArgs, 'temp');

      expect(body.error).toContain('Nothing was moved.');
      const today = days()[TODAY];
      expect([today.hiddenRoutines, today.slotOverrides]).toEqual([[], {}]);
      for (const day of [YESTERDAY, TODAY]) {
        const { tasks } = sandbox.json<{ tasks: Array<{ taskId: string }> }>('list', day).body;
        expect(tasks.filter(task => task.taskId === ID)).toHaveLength(1);
      }
    });

    it('move writes nothing at all when the note changed before it began', () => {
      // tco finds the note by a stat and a read.
      const { body } = run(ROUTINE, moveArgs, '2');

      expect(body).toEqual(refused);
      expect(existsSync(log(`${TODAY.slice(0, 7)}-state.json`))).toBe(false);
    });

    it('start takes its timer back', () => {
      const { body } = run(DATED, startArgs, 'temp');

      expect(body.error).toContain('took back the timer it had started');
      expect(JSON.parse(readFileSync(log('running-task.json'), 'utf8'))).toEqual([]);
    });
  });

  it.each(['--dry-run', 'TCO_READONLY'])('plans the write under %s and leaves the note as it is', how => {
    const args = ['remind', ID, '--time', '09:15', ...(how === '--dry-run' ? [how] : [])];
    const planned = { op: 'write', path: sandbox.path(...NOTE), bytes: Buffer.byteLength(DATED) };
    writeFileSync(sandbox.path(...NOTE), DATED);
    const result = sandbox.runWithEnv(how === 'TCO_READONLY' ? { TCO_READONLY: '1' } : {}, ...args, '--json');

    expect(JSON.parse(result.stdout)).toMatchObject({ success: how === '--dry-run', plannedWrites: [planned] });
    expect(textOf()).toBe(DATED);
  });
});
