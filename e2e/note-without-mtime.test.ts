import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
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

describe('a task note whose text tco can read, but not its modification time (CLI E2E, LEV-535)', () => {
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

  const run = (stats: string, args: string[]): { status: number | null; body: Record<string, unknown> } => {
    const preload = join(sandbox.root, 'preload.cjs');
    writeFileSync(preload, PRELOAD);
    const env = { NODE_OPTIONS: `--require ${preload.replaceAll('\\', '/')}`, NOTE, STATS: stats };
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
    const before = files();

    expect(run(stats, args.map(arg => (arg === '<task>' ? task : arg)))).toMatchObject({ status: 1, body: failure });

    expect(files()).toEqual(before);
  };

  describe.each([ID, 'running', 'title:下書き'])('a command that writes the note of %s', task => {
    it.each(WRITES)('%s writes nothing when no stat of the note works', (_name, args) => refuses('EIO', task, args, FAILED));

    it.each(WRITES)('%s writes nothing when the note has no modification time, neither as read nor at the check', (_name, args) =>
      refuses('NaN', task, args, CHANGED));
  });

  // Found by its taskId the note is read once, so every stat after the first is the check before the write.
  describe.each(['EIO ok', 'EIO NaN'])('a note read without its modification time, the stats being %s', stats => {
    it.each(WRITES)('%s writes nothing over it', (_name, args) => refuses(stats, ID, args, CHANGED));
  });
});
