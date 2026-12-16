import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { DAY_MS, dayOf } from './heldTco';
import { Sandbox } from './tco';

/**
 * Loaded into tco before dist/tco.js. Another writer adds OTHER to NOTE, in place as Obsidian does: right after tco's
 * look number CUT at the note (a stat or a read) came back, or, with CUT=temp, right after tco wrote the temp file that
 * is to replace it. LOOKS gets a line for each look before that temp file: the ones after it are the last comparison.
 */
const PRELOAD = `
const fsp = require('node:fs/promises');
const fs = require('node:fs');
const path = require('node:path');
const { readFile, stat, writeFile } = fsp;
const { NOTE, CUT, OTHER, LOOKS } = process.env;
let looks = 0;
let written = false;
const other = () => fs.appendFileSync(NOTE, OTHER);
const looking = real => async (file, ...rest) => {
  const seen = await real(file, ...rest);
  if (path.basename(String(file)) !== path.basename(NOTE) || written) return seen;
  looks += 1;
  fs.appendFileSync(LOOKS, 'look\\n');
  if (String(looks) === CUT) other();
  return seen;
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
const COMMANDS: Array<[name: string, text: string, args: string[], writes: RegExp]> = [
  ['edit', DATED, ['edit', ID, '--title', '新しい名前'], /^title: 新しい名前$/mu],
  ['remind --time', DATED, ['remind', ID, '--time', '09:15'], /^reminder_time: '09:15'$/mu],
  ['remind --clear', DATED, ['remind', ID, '--clear'], /^---\n(?![^]*reminder_time)/u],
  ['routinize', DATED, ['routinize', ID, '--type', 'daily'], /^isRoutine: true$/mu],
  ['move --date', ROUTINE, ['move', ID, '--from', YESTERDAY, '--date', TODAY, '--slot', '8:00-12:00'], new RegExp(`^target_date: '${TODAY}'$`, 'mu')],
  ['ai link', AI, ['ai', 'link', ID, '--to', '朝会'], /^obsidian_sync:/mu],
  ['ai unlink', LINKED, ['ai', 'unlink', ID], /^---\n(?![^]*obsidian_sync)/u],
  ['ai schedule', AI, ['ai', 'schedule', ID, '--at', '23:59'], /^scheduled_time: '?"?23:59/mu],
  ['start --date <a past day>', DATED, ['start', ID, '--date', YESTERDAY], new RegExp(`^target_date: '${TODAY}'$`, 'mu')],
];

describe('a task note another writer changes while tco is writing it (CLI E2E, LEV-535)', () => {
  let sandbox: Sandbox;

  beforeEach(() => {
    sandbox = new Sandbox();
  });

  afterEach(() => sandbox.dispose());

  const NOTE = ['TaskChute', 'Task', '下書き.md'];
  const textOf = (): string => readFileSync(sandbox.path(...NOTE), 'utf8');
  const log = (name: string): string => sandbox.path('TaskChute', 'Log', name);
  const hidden = (): string[] =>
    ['Task', 'Log'].flatMap(folder => readdirSync(sandbox.path('TaskChute', folder))).filter(name => name.startsWith('.'));

  /** Run the command on `text` with the other writer at `cut` ('0': never). */
  const run = (text: string, args: string[], cut: string): { status: number | null; body: Record<string, unknown>; looks: number } => {
    const preload = join(sandbox.root, 'preload.cjs');
    const looks = join(sandbox.root, 'looks');
    writeFileSync(preload, PRELOAD);
    writeFileSync(looks, '');
    writeFileSync(sandbox.path(...NOTE), text);
    const env = { NODE_OPTIONS: `--require ${preload.replaceAll('\\', '/')}`, NOTE: sandbox.path(...NOTE), CUT: cut, OTHER, LOOKS: looks };
    const result = sandbox.runWithEnv(env, ...args, '--json');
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

  it.each(COMMANDS)('%s keeps the other writer\'s text, whichever look at the note it comes after', (_name, text, args, writes) => {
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
    // First, tco has read no text yet; last, it has the text it will write.
    expect([outcomes[0], outcomes.at(-1)]).toEqual(['written on the new text', 'refused']);
  }, 60_000);

  describe('what move and start write besides the note', () => {
    const days = (): Record<string, { hiddenRoutines: unknown[]; slotOverrides: Record<string, string> }> =>
      (JSON.parse(readFileSync(log(`${TODAY.slice(0, 7)}-state.json`), 'utf8')) as { days: ReturnType<typeof days> }).days;
    const [, , moveArgs] = COMMANDS.find(([name]) => name === 'move --date')!;
    const [, , startArgs] = COMMANDS.find(([name]) => name.startsWith('start'))!;

    it('move puts the days back as they were, and says so', () => {
      const { body } = run(ROUTINE, moveArgs, 'temp');

      expect(body.error).toContain(`Nothing was moved: tco put the state of ${TODAY} and ${YESTERDAY} back as it was.`);
      const today = days()[TODAY];
      expect([today.hiddenRoutines, today.slotOverrides]).toEqual([[], {}]);
      for (const day of [YESTERDAY, TODAY]) {
        const { tasks } = sandbox.json<{ tasks: Array<{ taskId: string }> }>('list', day).body;
        expect(tasks.filter(task => task.taskId === ID)).toHaveLength(1);
      }
    });

    it('move writes nothing at all when the note changed before it began', () => {
      // tco finds the note by a stat, a read and a stat.
      const { body } = run(ROUTINE, moveArgs, '3');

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
