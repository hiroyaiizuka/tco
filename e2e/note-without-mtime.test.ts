import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { dayOf } from './heldTco';
import { runTco, Sandbox } from './tco';

/**
 * Loaded into tco before dist/tco.js. NOTE's text is read as ever, but a stat of it goes as STATS says, one word a stat
 * and the last one for all that follow: EIO fails, NaN gives no modification time, ok is the real one.
 */
const PRELOAD = `
const fsp = require('node:fs/promises');
const path = require('node:path');
const { stat } = fsp;
const steps = process.env.STATS.split(' ');
fsp.stat = async (file, ...rest) => {
  if (path.basename(String(file)) !== process.env.NOTE) return stat(file, ...rest);
  const step = steps.length > 1 ? steps.shift() : steps[0];
  if (step === 'EIO') throw Object.assign(new Error('EIO: i/o error, stat'), { code: 'EIO' });
  const info = await stat(file, ...rest);
  if (step === 'NaN') info.mtimeMs = NaN;
  return info;
};
`;

const ID = 'tc-task-no-mtime-1';
const NOTE = '下書き.md';
const NOW = Date.now();
const TODAY = dayOf(NOW);
const TEXT = ['---', `taskId: ${ID}`, 'tags:', '  - task', `target_date: '${TODAY}'`, 'reminder_time: \'08:00\'', '---', '', '# 下書き', ''].join('\n');

const CHANGED = { success: false, code: 'conflict', reason: 'note_changed' };
const FAILED = { success: false, code: 'io_error' };

describe('a note whose text tco can read, but not its modification time (CLI E2E, LEV-535)', () => {
  let sandbox: Sandbox;

  beforeEach(() => {
    sandbox = new Sandbox();
    writeFileSync(sandbox.path('TaskChute', 'Task', NOTE), TEXT);
    mkdirSync(sandbox.path('TaskChute', 'Log'), { recursive: true });
    // As the plugin writes it for a note it knows no taskId of.
    writeFileSync(sandbox.path('TaskChute', 'Log', 'running-task.json'), JSON.stringify([{
      date: TODAY, taskTitle: '下書き', taskPath: `TaskChute/Task/${NOTE}`, startTime: new Date(NOW).toISOString(), instanceId: 'plugin-random-id',
    }]));
  });

  afterEach(() => sandbox.dispose());

  const run = (stats: string, args: string[], note = NOTE, more: Record<string, string> = {}): { status: number | null; body: Record<string, unknown> } => {
    const preload = join(sandbox.root, 'preload.cjs');
    writeFileSync(preload, PRELOAD);
    const env = { NODE_OPTIONS: `--require ${preload.replaceAll('\\', '/')}`, NOTE: note, STATS: stats, ...more };
    const result = runTco(sandbox, [...args, '--json'], '', env);
    return { status: result.status, body: JSON.parse(result.stdout) as Record<string, unknown> };
  };
  const timers = (): unknown => JSON.parse(readFileSync(sandbox.path('TaskChute', 'Log', 'running-task.json'), 'utf8'));
  /** Every file of the vault, by its path. */
  const files = (): Record<string, string> => Object.fromEntries((readdirSync(sandbox.vault, { recursive: true }) as string[])
    .map(name => sandbox.path(name))
    .filter(path => statSync(path).isFile())
    .map(path => [relative(sandbox.vault, path), readFileSync(path, 'utf8')]));

  const TIMER = expect.objectContaining({ instanceId: 'plugin-random-id' });

  it.each([
    ['stop', ['stop', 'running'], []],
    ['reset', ['reset', 'running'], []],
    ['comment', ['comment', 'running', 'メモ'], [TIMER]],
    ['show', ['show', 'running'], [TIMER]],
  ])('%s running finds the task of a timer without a taskId', (_name, args, left) => {
    const { status, body } = run('EIO', args);

    expect({ status, body }).toMatchObject({ status: 0, body: { success: true } });
    expect(JSON.stringify(body)).toContain(ID);
    expect(timers()).toEqual(left);
  });

  const WRITES: Array<[name: string, args: string[]]> = [
    ['edit', ['edit', '<task>', '--title', '新しい名前']],
    ['edit --dry-run', ['edit', '<task>', '--title', '新しい名前', '--dry-run']],
    ['remind', ['remind', '<task>', '--time', '09:15']],
    ['delete --permanent', ['delete', '<task>', '--permanent', '--date', TODAY]],
  ];
  const refuses = (stats: string, task: string, args: string[], failure: object): void => {
    // A running task is not deleted, whatever its note says (LEV-736).
    if (args[0] === 'delete') expect(run('ok', ['stop', ID]).status).toBe(0);
    const before = files();

    expect(run(stats, args.map(arg => (arg === '<task>' ? task : arg)))).toMatchObject({ status: 1, body: failure });

    expect(files()).toEqual(before);
  };

  describe.each([ID, 'running', 'title:下書き'])('a command that writes the note of %s', task => {
    const writes = WRITES.filter(([, args]) => task !== 'running' || args[0] !== 'delete');
    it.each(writes)('%s writes nothing when no stat of the note works', (_name, args) => refuses('EIO', task, args, FAILED));

    it.each(writes)('%s writes nothing when the note has no modification time, neither as read nor at the check', (_name, args) =>
      refuses('NaN', task, args, CHANGED));
  });

  // Found by its taskId the note is read once, so every stat after the first is the check before the write.
  describe.each(['EIO ok', 'EIO NaN'])('a note read without its modification time, the stats being %s', stats => {
    it.each(WRITES)('%s writes nothing over it', (_name, args) => refuses(stats, ID, args, CHANGED));
  });

  it.each([
    ['comment', [], ['comment', ID, 'メモ']],
    ['stop --comment', [], ['stop', ID, '--comment', 'メモ', '--focus', '4', '--energy', '2']],
    ['review --comment', ['stop', ID], ['review', ID, '--comment', 'メモ']],
  ])('%s only plans the copy of the comment into such a project note under --dry-run and TCO_READONLY', (_name, before, args) => {
    const project = 'Project - 記録.md';
    mkdirSync(sandbox.path('TaskChute', 'Projects'), { recursive: true });
    writeFileSync(sandbox.path('TaskChute', 'Projects', project), '## ログ\n');
    writeFileSync(sandbox.path('TaskChute', 'Task', NOTE), TEXT.replace('tags:', 'project: "[[Project - 記録]]"\ntags:'));
    if (before.length > 0) expect(run('ok', before).status).toBe(0);
    const left = files();
    const plannedWrites = expect.arrayContaining([expect.objectContaining({ op: 'write', path: expect.stringMatching(/Project - 記録\.md$/u) })]);

    for (const stats of ['NaN', 'EIO', 'ok NaN']) {
      expect({ stats, ...run(stats, [...args, '--dry-run'], project) })
        .toMatchObject({ stats, status: 0, body: { success: true, dryRun: true, plannedWrites } });
      expect({ stats, ...run(stats, args, project, { TCO_READONLY: '1' }) })
        .toMatchObject({ stats, status: 1, body: { success: false, code: 'readonly', plannedWrites } });
    }
    expect(files()).toEqual(left);
  }, 30_000);

  describe('a goal, project or AI instructions note', () => {
    const GOALS = 'TaskChute/Goals';
    const ROOM = 'TaskChute/AI/Projects/Project - Room';
    const VAULT: Record<string, string> = {
      '.obsidian/plugins/taskchute-plus/data.json': JSON.stringify({ locationMode: 'vaultRoot', goalFeatureEnabled: true, goalsFolder: GOALS }),
      [`${GOALS}/Goal - A.md`]: '---\nstatus: todo\norder: 1\n---\n',
      [`${GOALS}/Goal - B.md`]: '---\nstatus: todo\norder: 2\n---\n',
      'TaskChute/Projects/Project - Room.md': `---\nstatus: todo\nai_instructions: "[[${ROOM}/AGENTS]]"\n---\n`,
      [`${ROOM}/AGENTS.md`]: 'old rules\n',
      'TaskChute/Projects/Project - Legacy.md': '---\nstatus: todo\nai_instructions: "[[Old instructions]]"\n---\n',
      'Notes/Old instructions.md': '---\ntaskchute_kind: project-instructions\n---\nold rules\n',
    };
    beforeEach(() => {
      for (const [path, text] of Object.entries(VAULT)) {
        mkdirSync(dirname(sandbox.path(path)), { recursive: true });
        writeFileSync(sandbox.path(path), text);
      }
    });

    it.each<[name: string, note: string, args: string[]]>([
      ['goal edit', 'Goal - B.md', ['goal', 'edit', 'B', '--status', 'done']],
      ['goal edit --order, a sibling', 'Goal - A.md', ['goal', 'edit', 'B', '--order', '1']],
      ['project edit', 'Project - Room.md', ['project', 'edit', 'Room', '--status', 'done']],
      ['project edit --instructions', 'AGENTS.md', ['project', 'edit', 'Room', '--instructions', 'new rules']],
      ['project edit --instructions from an old note', 'Old instructions.md', ['project', 'edit', 'Legacy', '--instructions', 'new rules']],
    ])('%s writes nothing at all', (_name, note, args) => {
      const before = files();
      for (const [stats, failure] of [['EIO', FAILED], ['NaN', CHANGED], ['EIO ok', CHANGED], ['EIO NaN', CHANGED]] as const) {
        for (const more of [[], ['--dry-run']]) {
          expect({ stats, more, ...run(stats, [...args, ...more], note) }).toMatchObject({ stats, more, status: 1, body: failure });
          expect(files()).toEqual(before);
        }
      }
    }, 30_000);
  });
});
