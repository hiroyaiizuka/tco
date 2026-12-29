import { chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { itWithPosixPermissions } from '../permissions';
import { ExecutionSandbox, LOG, at } from './execution-sandbox';

// LEV-708: tco comment copies the text to the project of the note that is timed, and refuses when it would go by another.

const DAY = '2026-02-26';
const NOW = at(DAY, '09:30:00');
const ID = 'tc-task-same-id-1';
const NOTES = ['TaskChute/Task/M.md', 'TaskChute/Task/N.md'];
const PROJECTS = ['TaskChute/Projects/Project - one.md', 'TaskChute/Projects/Project - two.md'];
const IDS = {
  'the ID of tco': () => `${ID}::${DAY}`,
  'the ID of Obsidian': (path: string) => `${path}_${DAY}_base`,
};
type Then = 'there' | 'renamed' | 'deleted' | 'taken by another task';

describe('tco comment beside a note with the same taskId', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
    for (const project of PROJECTS) await box.write(project, '# project\n');
  });
  afterEach(() => box.tearDown());

  const note = (taskId: string, project?: string): string =>
    ['---', `taskId: ${taskId}`, 'tags:', '  - task', `target_date: '${DAY}'`, ...project ? [`project: "[[${project}]]"`] : [], '---', ''].join('\n');
  const timerOf = (taskId: string, taskPath: string, instanceId: string) =>
    ({ date: DAY, taskTitle: 'timer', taskPath, startTime: at(DAY, '09:00:00').toISOString(), instanceId, taskId });

  /** The notes, each of the project beside it (none for undefined), with the timer on the note `timed`, which `then` happens to. */
  async function timing(projects: Array<string | undefined>, timed: number, id: keyof typeof IDS, then: Then = 'there'): Promise<void> {
    const path = NOTES[timed];
    for (const [i, project] of projects.entries()) await box.write(NOTES[i], note(ID, project));
    await box.writeJson(`${LOG}/running-task.json`, [timerOf(ID, path, IDS[id](path))]);
    if (then === 'renamed' || then === 'taken by another task') await box.write(path.replace('.md', ' new.md'), await box.readText(path));
    if (then === 'renamed' || then === 'deleted') await box.remove(path);
    if (then === 'taken by another task') await box.write(path, note('tc-task-another-1'));
  }
  const two = PROJECTS.map(path => path.replace('.md', ''));
  const copied = async (): Promise<string[]> => (await Promise.all(PROJECTS.map(async path => (await box.readText(path)).includes('memo') ? [path] : []))).flat();

  async function refused(selector: string, code = 'conflict'): Promise<string> {
    const before = await box.files();
    const run = await box.comment(selector, 'memo', NOW);
    expect(run).toMatchObject({ exitCode: 1, body: { success: false, code } });
    expect(await box.files()).toEqual(before);
    return run.body.error as string;
  }

  describe.each(['running', ID])('given %s', selector => {
    it.each<[keyof typeof IDS, number, Then]>([
      ['the ID of tco', 0, 'there'],
      ['the ID of Obsidian', 0, 'there'],
      ['the ID of Obsidian', 1, 'there'],
    ])('of two notes copies to the project of the timed one: %s, note %i, %s', async (id, timed, then) => {
      await timing(two, timed, id, then);

      expect((await box.comment(selector, 'memo', NOW)).body.success).toBe(true);

      expect(await copied()).toEqual([PROJECTS[timed]]);
    });

    it.each<[keyof typeof IDS, number, Then]>([
      ['the ID of tco', 1, 'there'],
      ['the ID of tco', 0, 'renamed'],
      ['the ID of tco', 1, 'renamed'],
      ['the ID of tco', 0, 'deleted'],
      ['the ID of tco', 1, 'deleted'],
      ['the ID of Obsidian', 0, 'renamed'],
      ['the ID of Obsidian', 1, 'renamed'],
      ['the ID of Obsidian', 0, 'deleted'],
      ['the ID of Obsidian', 1, 'deleted'],
    ])('of two notes writes nothing when it cannot tell the project to be the timed one\'s: %s, note %i, %s', async (id, timed, then) => {
      await timing([...two], timed, id, then);
      // A third note, so that two are left of three once the timed one is gone.
      await box.write('TaskChute/Task/O.md', note(ID, two[1 - timed]));

      expect(await refused(selector)).toContain(`The running timer points at ${NOTES[timed]}, but tco would take `);
    });

    it.each<[keyof typeof IDS, Then]>([
      ['the ID of tco', 'there'],
      ['the ID of tco', 'renamed'],
      ['the ID of Obsidian', 'there'],
      ['the ID of Obsidian', 'renamed'],
    ])('of the only note copies to its project: %s, %s', async (id, then) => {
      await timing(two.slice(0, 1), 0, id, then);

      expect((await box.comment(selector, 'memo', NOW)).body.success).toBe(true);

      expect(await copied()).toEqual([PROJECTS[0]]);
    });

    it.each<[number, Then]>([[1, 'there'], [0, 'renamed'], [1, 'deleted']])('of two notes without a project saves the comment, for there is no copy: note %i, %s', async (timed, then) => {
      await timing([undefined, undefined], timed, 'the ID of tco', then);

      expect((await box.comment(selector, 'memo', NOW)).body.success).toBe(true);
    });

    it('saves the comment when a third note alone has a project, for there is no copy', async () => {
      await timing([undefined, undefined], 1, 'the ID of tco');
      await box.write('TaskChute/Task/O.md', note(ID, two[0]));

      expect((await box.comment(selector, 'memo', NOW)).body.success).toBe(true);

      expect(await copied()).toEqual([]);
    });

    it.each([
      ['gone', 'conflict', () => box.remove(NOTES[1])],
      ['broken', 'io_error', () => box.write(NOTES[1], '---\ntitle: "cut\n---\n')],
    ])('writes nothing when the project of a third note may be the timed one\'s, which is %s: %s', async (_name, code, change) => {
      await timing([undefined, undefined], 1, 'the ID of tco');
      await box.write('TaskChute/Task/O.md', note(ID, two[0]));
      await change();

      await refused(selector, code);
    });

    it('writes nothing for two notes of the same project: the copy would have the title of the other', async () => {
      await timing([two[0], two[0]], 1, 'the ID of tco');

      await refused(selector);
    });

    it('writes nothing when the timed note alone has a project, which the comment would not reach', async () => {
      await timing([undefined, two[1]], 1, 'the ID of tco');

      await refused(selector);
    });

    itWithPosixPermissions('writes nothing when it cannot read the timed note, beside another', async () => {
      await timing([undefined, two[1]], 1, 'the ID of tco');
      const path = join(box.vault, NOTES[1]);
      await chmod(path, 0o000);
      try {
        const run = await box.comment(selector, 'memo', NOW);
        expect(run).toMatchObject({ exitCode: 1, body: { success: false, code: 'io_error' } });
        expect(run.body.error).toContain(`The running timer points at ${NOTES[1]}, which tco could not read`);
        expect(await box.readText(`${LOG}/2026-02-state.json`)).not.toContain('memo');
      } finally {
        await chmod(path, 0o644);
      }
    });
  });

  describe('when the note of another task is where the timer began', () => {
    const ANOTHERS = `The running timer points at ${NOTES[0]}, but another task's note is there now, so tco did nothing.`;

    it('copies to the project of the only note with the taskId', async () => {
      await timing(two.slice(0, 1), 0, 'the ID of tco', 'taken by another task');

      expect((await box.comment(ID, 'memo', NOW)).body.success).toBe(true);

      expect(await copied()).toEqual([PROJECTS[0]]);
    });

    it('writes nothing when the running row is that task\'s', async () => {
      await timing(two.slice(0, 1), 0, 'the ID of Obsidian', 'taken by another task');
      await box.write(NOTES[0], note('tc-task-another-1', two[1]));

      expect(await refused(ID)).toContain(ANOTHERS);
    });

    it('writes nothing to the project of that task when no note has the taskId any more', async () => {
      await timing(two.slice(0, 1), 0, 'the ID of Obsidian', 'deleted');
      await box.write(NOTES[0], note('tc-task-another-1', two[1]));

      expect(await refused(ID)).toContain(ANOTHERS);
    });

    it('saves the comment when that task has no project, for there is no copy', async () => {
      await timing([undefined], 0, 'the ID of Obsidian', 'deleted');
      await box.write(NOTES[0], note('tc-task-another-1'));

      expect((await box.comment(ID, 'memo', NOW)).body.success).toBe(true);
    });

    it('says so when it would take another of the notes with the taskId', async () => {
      await timing([...two], 0, 'the ID of tco', 'taken by another task');

      expect(await refused(ID)).toContain(ANOTHERS);
    });
  });

  it.each([false, true])('goes by the timer of its own instanceId, whichever is first in the file: turned round %s', async turned => {
    await timing(two, 1, 'the ID of tco');
    const timers = await box.readJson<unknown[]>(`${LOG}/running-task.json`);
    timers.push(timerOf('tc-task-daily-001', 'TaskChute/Task/daily-task.md', `tc-task-daily-001::${DAY}`));
    await box.writeJson(`${LOG}/running-task.json`, turned ? timers.reverse() : timers);

    await refused(ID);
  });
});
