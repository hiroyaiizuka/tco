import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { runCli } from '../../src/cli';
import { VaultService } from '../../src/services/VaultService';
import * as dates from '../../src/utils/date';
import { ExecutionSandbox } from './execution-sandbox';

const TODAY = '2026-12-09';
const SETTINGS = '.obsidian/plugins/taskchute-plus/data.json';
const PROJECTS = 'TaskChute/Projects';
const ROOMS = 'TaskChute/AI/Projects';

describe('tco project add makes the AI room (LEV-471)', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
    jest.spyOn(dates, 'today').mockReturnValue(TODAY);
  });
  afterEach(async () => {
    await box.tearDown();
  });

  async function tco(...args: string[]): Promise<{ exitCode: number | undefined; body: Record<string, unknown> }> {
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);
    log.mockClear();
    exit.mockClear();
    await runCli(['node', 'tco', ...args, '--vault', box.vault, '--json']);
    const printed = log.mock.calls.at(-1)?.[0] as string | undefined;
    return { exitCode: (exit.mock.calls[0] as [number] | undefined)?.[0], body: printed ? JSON.parse(printed) as Record<string, unknown> : {} };
  }

  /** Every file and folder in the vault, folders ending in "/", with each file's content. */
  async function tree(dir = ''): Promise<string[]> {
    const entries = await readdir(box.path(dir), { withFileTypes: true });
    const listed = await Promise.all(entries.map(async entry => {
      const path = dir ? `${dir}/${entry.name}` : entry.name;
      return entry.isDirectory() ? [`${path}/`, ...await tree(path)] : [`${path} ${JSON.stringify(await box.readText(path))}`];
    }));
    return listed.flat().sort();
  }

  it('makes the room with an empty AGENTS.md and MEMORY.md, CLAUDE.md and sources/, which tco reads as no instructions', async () => {
    const added = await tco('project', 'add', 'Launch');

    const room = `${ROOMS}/Project - Launch`;
    expect(await tree('TaskChute/AI')).toEqual([
      'TaskChute/AI/Projects/',
      `${room}/`,
      `${room}/AGENTS.md ""`,
      `${room}/CLAUDE.md "@AGENTS.md\\n"`,
      `${room}/MEMORY.md ""`,
      `${room}/sources/`,
    ]);
    expect(added.body).toMatchObject({ project: { hasInstructions: false }, room: { path: room, agents: `${room}/AGENTS.md` }, warnings: [] });
    expect((await tco('project', 'show', 'Launch')).body).toMatchObject({ instructions: null, warnings: [] });
    const taskId = (await tco('add', 'Write', '--date', TODAY)).body.taskId as string;
    await tco('edit', taskId, '--project', '[[Project - Launch]]');
    expect((await tco('context', taskId)).body).toMatchObject({ project: { path: `${PROJECTS}/Project - Launch.md` }, instructions: null });
  });

  it('numbers a taken room from 2 and leaves what is there as it was, while notes are numbered from 1', async () => {
    await box.write(`${ROOMS}/Project - Launch/AGENTS.md`, 'Someone else\'s rules\n');
    await box.write(`${ROOMS}/Project - Launch 2`, 'a file, not a folder\n');
    const before = await tree(ROOMS);

    const first = await tco('project', 'add', 'Launch');
    const second = await tco('project', 'add', 'Launch');

    expect([first.body.project, second.body.project]).toMatchObject([
      { path: `${PROJECTS}/Project - Launch.md` },
      { path: `${PROJECTS}/Project - Launch 1.md` },
    ]);
    expect([first.body.room, second.body.room]).toMatchObject([
      { path: `${ROOMS}/Project - Launch 3` },
      { path: `${ROOMS}/Project - Launch 1` },
    ]);
    expect(await box.readText(`${PROJECTS}/Project - Launch.md`)).toContain(`ai_instructions: "[[${ROOMS}/Project - Launch 3/AGENTS]]"\n`);
    expect((await tree(ROOMS)).filter(entry => before.includes(entry))).toEqual(before);
  });

  it('puts the rooms under the TaskChute folder of the base folder the plugin is set to', async () => {
    await box.writeJson(SETTINGS, { locationMode: 'specifiedFolder', specifiedFolder: 'Work' });

    const added = await tco('project', 'add', 'Launch');

    expect(added.body).toMatchObject({
      project: { path: 'Work/TaskChute/Projects/Project - Launch.md' },
      room: { path: 'Work/TaskChute/AI/Projects/Project - Launch' },
    });
    expect(box.exists('Work/TaskChute/AI/Projects/Project - Launch/AGENTS.md')).toBe(true);
  });

  it('refuses when a file is where a folder of the room has to be, and leaves the vault as it was', async () => {
    await box.write('TaskChute/AI', 'a file named AI\n');
    const before = await tree();

    const refused = await tco('project', 'add', 'Launch');

    expect(refused.exitCode).toBe(1);
    expect(refused.body).toEqual({ success: false, error: `ENOTDIR: not a directory, mkdir '${box.path('TaskChute/AI')}'` });
    expect(await tree()).toEqual(before);
  });

  it('removes the room and the folders it made when the note cannot be made last', async () => {
    const createFile = VaultService.prototype.createFile;
    jest.spyOn(VaultService.prototype, 'createFile').mockImplementation(async function (this: VaultService, path, content) {
      return path.endsWith('Project - Launch.md') ? false : createFile.call(this, path, content);
    });
    const before = await tree();

    const failed = await tco('project', 'add', 'Launch');

    expect(failed.exitCode).toBe(1);
    expect(failed.body.error).toBe(`${PROJECTS}/Project - Launch.md appeared while the project was being made; nothing was written. Run the command again.`);
    expect(await tree()).toEqual(before);
  });

  it('names what it could not remove after a failure', async () => {
    jest.spyOn(VaultService.prototype, 'createFile').mockImplementation(async function (this: VaultService, path) {
      if (path.endsWith('MEMORY.md')) return false;
      await this.writeFile(path, '');
      return true;
    });
    jest.spyOn(VaultService.prototype, 'removeMadeFile').mockRejectedValue(new Error('EBUSY'));

    const failed = await tco('project', 'add', 'Launch');

    const room = `${ROOMS}/Project - Launch`;
    expect(failed.body.error).toBe(`${room}/MEMORY.md appeared while the project was being made; nothing was written. Run the command again. ` +
      `What it had made could not all be removed; remove these by hand: ${room}/CLAUDE.md, ${room}/AGENTS.md, ${room}, ${ROOMS}, TaskChute/AI`);
    expect((await stat(join(box.vault, room, 'AGENTS.md'))).isFile()).toBe(true);
  });
});
