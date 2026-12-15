import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { birthMs, fileTimes, itOnMac, setBirthTime } from '../tests/birthTime';
import { diskTree, hiddenInTaskFolder, type Added } from './externalMarker';
import { DAY_MS, dayOf } from './heldTco';
import { Sandbox } from './tco';

/**
 * Loaded into tco before dist/tco.js: at the step KILL_AT of writing NOTE the process is gone, as by kill -9. `aged` is
 * right after the first time is set on the temp file, `timed` right after the second, `rename` right before the rename.
 */
const PRELOAD = `
const fsp = require('node:fs/promises');
const path = require('node:path');
const { utimes, rename } = fsp;
const { KILL_AT, NOTE } = process.env;
const ofNote = file => path.basename(String(file)).startsWith('.' + NOTE + '.tmp-');
const die = async () => {
  process.kill(process.pid, 'SIGKILL');
  await new Promise(() => {});
};
let set = 0;
fsp.utimes = async (file, ...times) => {
  await utimes(file, ...times);
  if (ofNote(file) && ['aged', 'timed'][set++] === KILL_AT) await die();
};
fsp.rename = async (from, to) => {
  if (ofNote(from) && KILL_AT === 'rename') await die();
  return rename(from, to);
};
`;

describe('the day of a task after tco rewrites its note (CLI E2E, LEV-520)', () => {
  let sandbox: Sandbox;

  beforeEach(() => {
    sandbox = new Sandbox();
  });

  afterEach(() => sandbox.dispose());

  const add = (...args: string[]): { taskId: string; note: string } => {
    const { taskId, filePath } = sandbox.json<Added>('add', ...args).body;
    return { taskId, note: sandbox.path(...filePath.split('/')) };
  };

  /** A task made two days ago whose target_date the plugin's "Clear destination" took out, in place. */
  const undated = (...args: string[]): { taskId: string; note: string; made: number } => {
    const task = add(...args);
    writeFileSync(task.note, readFileSync(task.note, 'utf8').replace(/^target_date: .*\n/mu, ''));
    const made = Date.now() - 2 * DAY_MS;
    setBirthTime(task.note, made);
    return { ...task, made };
  };

  const listed = (date: string): Array<{ taskId: string; externalId: string | null }> =>
    sandbox.json<{ tasks: Array<{ taskId: string; externalId: string | null }> }>('list', date).body.tasks;
  const isOn = (date: string, taskId: string): boolean => listed(date).some(task => task.taskId === taskId);

  itOnMac('keeps one task a day for a marker after tco edit, and a re-import of the earlier day writes nothing', () => {
    const marker = ['会議', '--source', 'gcal', '--source-id', 'g-demo'];
    const marked = (date: string): string[] => listed(date).filter(task => task.externalId === 'g-demo').map(task => task.taskId);
    const earlier = undated(...marker);
    const madeDay = dayOf(earlier.made);
    const today = dayOf(Date.now());
    const added = sandbox.json<Added>('add', ...marker, '--date', today).body;
    expect([added.alreadyExists, marked(madeDay), marked(today)]).toEqual([false, [earlier.taskId], [added.taskId]]);

    expect(sandbox.json('edit', earlier.taskId, '--estimate', '30').body).toMatchObject({ success: true });

    expect(readFileSync(earlier.note, 'utf8')).toContain('estimatedMinutes: 30\n');
    expect([marked(madeDay), marked(today)]).toEqual([[earlier.taskId], [added.taskId]]);
    const before = diskTree(sandbox);
    const planned = sandbox.json('add', ...marker, '--date', madeDay, '--dry-run').body;
    expect(planned).toMatchObject({ alreadyExists: true, taskId: earlier.taskId, plannedWrites: [] });
    expect(sandbox.json('add', ...marker, '--date', madeDay).body).toMatchObject({ alreadyExists: true, taskId: earlier.taskId });
    expect(diskTree(sandbox)).toEqual(before);
  });

  const AI = ['--ai', '--prompt', 'p'];

  itOnMac.each<[what: string, setUp: string[], runs: (taskId: string) => string[][]]>([
    ['edit --title --estimate', [], id => [['edit', id, '--title', '別の名前', '--estimate', '30']]],
    ['edit --body', [], id => [['edit', id, '--body', '本文']]],
    ['remind --time, then remind --clear', [], id => [['remind', id, '--time', '09:30'], ['remind', id, '--clear']]],
    ['ai link, then ai unlink', AI, id => [['ai', 'link', id, '--to', '会議'], ['ai', 'unlink', id]]],
  ])('stays on the day its note was made after tco %s', (_what, setUp, runs) => {
    add('会議');
    const { taskId, note, made } = undated('下書き', ...setUp);

    for (const run of runs(taskId)) {
      const { ino } = statSync(note);

      expect(sandbox.json(...run).body).toMatchObject({ success: true });

      expect(statSync(note).ino).not.toBe(ino);
      expect(birthMs(note)).toBe(made);
      expect([isOn(dayOf(made), taskId), isOn(dayOf(Date.now()), taskId)]).toEqual([true, false]);
    }
  });

  itOnMac.each<[what: string, setUp: string[], run: (taskId: string, madeDay: string, today: string) => string[]]>([
    ['move --date', [], (id, madeDay, today) => ['move', id, '--from', madeDay, '--date', today]],
    ['start from that day', [], (id, madeDay) => ['start', id, '--date', madeDay]],
    ['ai schedule', AI, id => ['ai', 'schedule', id, '--at', '23:50']],
  ])('goes to today with tco %s, which writes target_date', (_what, setUp, run) => {
    const { taskId, note, made } = undated('下書き', ...setUp);
    const today = dayOf(Date.now());

    expect(sandbox.json(...run(taskId, dayOf(made), today)).body).toMatchObject({ success: true });

    const target = readFileSync(note, 'utf8').match(/^target_date: '?([\d-]+)'?$/mu)?.[1] ?? 'none';
    expect([today, dayOf(Date.now())]).toContain(target);
    expect([isOn(dayOf(made), taskId), isOn(target, taskId)]).toEqual([false, true]);
  });

  // The times are set on macOS only, so only there is there a step between them to stop at.
  const places = process.platform === 'darwin' ? ['aged', 'timed', 'rename'] : ['rename'];

  describe.each<[what: string, run: (taskId: string, day: string) => string[]]>([
    ['edit (writeFile)', id => ['edit', id, '--estimate', '30']],
    ['start from a past day (writeFileIfUnchanged)', (id, day) => ['start', id, '--date', day]],
  ])('killed while tco %s writes the note', (_what, run) => {
    it.each(places)('at "%s": the note is the old file, whole', place => {
      const yesterday = dayOf(Date.now() - DAY_MS);
      const { taskId, note } = add('下書き', '--date', yesterday);
      if (process.platform === 'darwin') setBirthTime(note, Date.now() - 2 * DAY_MS);
      const before = { text: readFileSync(note, 'utf8'), ...fileTimes(note) };
      const preload = join(sandbox.root, 'preload.cjs');
      writeFileSync(preload, PRELOAD);

      const killed = sandbox.runWithEnv(
        { NODE_OPTIONS: `--require ${preload.replaceAll('\\', '/')}`, NOTE: basename(note), KILL_AT: place },
        ...run(taskId, yesterday), '--json',
      );

      expect([killed.status === 0, killed.stdout]).toEqual([false, '']);
      // The temp file it leaves shows that it was killed while it wrote the note, not before.
      expect(hiddenInTaskFolder(sandbox)).toHaveLength(1);
      expect({ text: readFileSync(note, 'utf8'), ...fileTimes(note) }).toEqual(before);
    });
  });
});
