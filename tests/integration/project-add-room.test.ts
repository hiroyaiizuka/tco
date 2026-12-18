import { mkdir, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createServices, runCli } from '../../src/cli';
import { VaultService } from '../../src/services/VaultService';
import * as dates from '../../src/utils/date';
import type { TcoError } from '../../src/utils/tcoError';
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
    await box.write('Notes/Other.md', `---\nai_instructions: "[[${ROOMS}/Project - Launch/AGENTS]]"\n---\n`);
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

  it('puts the rooms under the TaskChute folder of the base folder the plugin is set to, spelled as the plugin reads it', async () => {
    await box.writeJson(SETTINGS, { locationMode: 'specifiedFolder', specifiedFolder: 'My\u00A0Work' });

    const added = await tco('project', 'add', 'Launch');

    expect(added.body).toMatchObject({
      project: { path: 'My Work/TaskChute/Projects/Project - Launch.md' },
      room: { path: 'My Work/TaskChute/AI/Projects/Project - Launch' },
    });
    expect(await box.readText('My Work/TaskChute/Projects/Project - Launch.md'))
      .toContain('ai_instructions: "[[My Work/TaskChute/AI/Projects/Project - Launch/AGENTS]]"\n');
    expect(box.exists('My Work/TaskChute/AI/Projects/Project - Launch/AGENTS.md')).toBe(true);
  });

  it('refuses when a file is where a folder of the room has to be, and leaves the vault as it was', async () => {
    await box.write('TaskChute/AI', 'a file named AI\n');
    const before = await tree();

    const refused = await tco('project', 'add', 'Launch');

    expect(refused.exitCode).toBe(1);
    expect(refused.body).toEqual({
      success: false,
      error: `ENOTDIR: not a directory, mkdir '${box.path('TaskChute/AI')}' Nothing this run made is left.`,
      code: 'io_error',
    });
    expect(await tree()).toEqual(before);
  });

  it('removes the folders it made above one it could not make', async () => {
    const before = await tree();

    const failed = await tco('project', 'add', 'x'.repeat(300));

    expect(failed.exitCode).toBe(1);
    expect(failed.body.error).toEqual(expect.stringContaining(' Nothing this run made is left.'));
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
    expect(failed.body.error).toBe(`${PROJECTS}/Project - Launch.md appeared while the project was being made; run the command again. Nothing this run made is left.`);
    expect(await tree()).toEqual(before);
  });

  it('keeps a file of the room another writer changed when it undoes, and names it', async () => {
    const createFile = VaultService.prototype.createFile;
    const agents = `${ROOMS}/Project - Launch/AGENTS.md`;
    jest.spyOn(VaultService.prototype, 'createFile').mockImplementation(async function (this: VaultService, path, content) {
      if (!path.endsWith('Project - Launch.md')) return createFile.call(this, path, content);
      await box.write(agents, 'TEAM');
      return false;
    });

    const failed = await tco('project', 'add', 'Launch');

    expect(failed.body).toMatchObject({ code: 'io_error', error: expect.stringContaining(agents) });
    expect(await box.readText(agents)).toBe('TEAM');
    expect(await tree(`${ROOMS}/Project - Launch`)).toEqual([`${agents} "TEAM"`]);
  });

  it('leaves a folder another writer made while it ran when it undoes', async () => {
    // Seen missing when checked, there by the time tco makes them.
    const prototype = VaultService.prototype as unknown as { missingFolders(this: VaultService, dir: string): string[] };
    const missingFolders = prototype.missingFolders;
    jest.spyOn(prototype, 'missingFolders').mockImplementation(function (this: VaultService, dir: string) {
      const found = missingFolders.call(this, dir);
      return dir === `${ROOMS}/Project - Launch` ? ['TaskChute/AI', ROOMS, ...found] : found;
    });
    await mkdir(box.path(ROOMS), { recursive: true });
    const createFile = VaultService.prototype.createFile;
    jest.spyOn(VaultService.prototype, 'createFile').mockImplementation(async function (this: VaultService, path, content) {
      return path.endsWith('Project - Launch.md') ? false : createFile.call(this, path, content);
    });

    const failed = await tco('project', 'add', 'Launch');

    expect(failed.body.error).toBe(`${PROJECTS}/Project - Launch.md appeared while the project was being made; run the command again. Nothing this run made is left.`);
    expect(await tree('TaskChute/AI')).toEqual(['TaskChute/AI/Projects/']);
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
    expect(failed.body.error).toBe(`${room}/MEMORY.md appeared while the AI room was being made; run the command again. ` +
      'What this run made could not all be removed, or another writer changed it. Look at what is there now before you run the command again: ' +
      `${room}/CLAUDE.md, ${room}/AGENTS.md, ${room}, ${ROOMS}, TaskChute/AI`);
    expect((await stat(join(box.vault, room, 'AGENTS.md'))).isFile()).toBe(true);
  });

  it('leaves the room another project add took while this one ran, when its own note cannot be made', async () => {
    const [first, second] = [await createServices(box.vault), await createServices(box.vault)];
    const request = { title: 'Launch', status: 'todo', goal: null } as const;
    const note = `${PROJECTS}/Project - Launch.md`;
    const room = `${ROOMS}/Project - Launch`;
    const createFile = first.vault.createFile.bind(first.vault);
    // The second run plans and writes between the first one's room and its note.
    jest.spyOn(first.vault, 'createFile').mockImplementation(async (path, content) => {
      if (path === note) await second.projectCreateService.write(await second.projectCreateService.plan(request, TODAY));
      return createFile(path, content);
    });
    const planned = await first.projectCreateService.plan(request, TODAY);

    const caught = await first.projectCreateService.write(planned).catch((error: unknown) => error as TcoError);
    expect({ code: caught?.code, message: caught?.message }).toEqual({
      code: 'io_error',
      message: `${note} appeared while the project was being made; run the command again. ` +
        `The AI room ${room} was kept: another note links into it now. ` +
        'What this run made could not all be removed, or another writer changed it. ' +
        `Look at what is there now before you run the command again: ${PROJECTS}`,
    });
    expect(await box.readText(note)).toContain(`ai_instructions: "[[${room}/AGENTS]]"\n`);
    expect(await tree(room)).toEqual([`${room}/AGENTS.md ""`, `${room}/CLAUDE.md "@AGENTS.md\\n"`, `${room}/MEMORY.md ""`, `${room}/sources/`]);
  });

  describe('when it cannot read what it needs to tell whether another note took the room', () => {
    const room = `${ROOMS}/Project - Launch`;
    const appeared = `${PROJECTS}/Project - Launch.md appeared while the project was being made; run the command again.`;

    /** The note cannot be made, and from then on `read` fails. */
    function failNoteThen(read: 'listMarkdownFiles' | 'readFrontmatterText'): void {
      const createFile = VaultService.prototype.createFile;
      let failed = false;
      jest.spyOn(VaultService.prototype, 'createFile').mockImplementation(async function (this: VaultService, path, content) {
        if (!path.endsWith('Project - Launch.md')) return createFile.call(this, path, content);
        failed = true;
        return false;
      });
      const real = VaultService.prototype[read] as (this: VaultService, ...args: unknown[]) => Promise<unknown>;
      jest.spyOn(VaultService.prototype, read).mockImplementation(async function (this: VaultService, ...args: unknown[]) {
        if (failed) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        return real.apply(this, args);
      } as never);
    }

    it('leaves the room it made when the vault cannot be listed, and removes the projects folder it made', async () => {
      failNoteThen('listMarkdownFiles');

      const added = await tco('project', 'add', 'Launch');

      expect(added.body).toMatchObject({
        code: 'io_error',
        error: `${appeared} The AI room ${room} was kept: tco could not read every note to tell whether another links into it (EACCES).`,
      });
      expect(box.exists(PROJECTS)).toBe(false);
      expect(await tree(room)).toEqual([`${room}/AGENTS.md ""`, `${room}/CLAUDE.md "@AGENTS.md\\n"`, `${room}/MEMORY.md ""`, `${room}/sources/`]);
    });

    it('removes a room it made when a note cannot be read: no note older than the room links into it', async () => {
      failNoteThen('readFrontmatterText');
      const before = await tree();

      const added = await tco('project', 'add', 'Launch');

      expect(added.body).toMatchObject({ code: 'conflict', error: `${appeared} Nothing this run made is left.` });
      expect(await tree()).toEqual(before);
    });

    it('says nothing of a room when it made nothing in it', async () => {
      await box.write('TaskChute/AI', 'a file, not a folder\n');
      const ensureVaultDir = VaultService.prototype.ensureVaultDir;
      const listMarkdownFiles = VaultService.prototype.listMarkdownFiles;
      let failed = false;
      jest.spyOn(VaultService.prototype, 'ensureVaultDir').mockImplementation(async function (this: VaultService, dir, made) {
        return ensureVaultDir.call(this, dir, made).catch((error: unknown) => {
          failed = true;
          throw error;
        });
      });
      jest.spyOn(VaultService.prototype, 'listMarkdownFiles').mockImplementation(async function (this: VaultService, dir, options) {
        if (failed) throw new Error('EACCES');
        return listMarkdownFiles.call(this, dir, options);
      });

      const added = await tco('project', 'add', 'Launch');

      expect(added.exitCode).toBe(1);
      expect(added.body.error).toContain('Nothing this run made is left.');
      expect(added.body.error).not.toContain('The AI room');
      expect(box.exists(PROJECTS)).toBe(false);
    });

    it('leaves what it added to a room that was there when a note cannot be read', async () => {
      await box.write(`${room}/AGENTS.md`, 'Rules\n');
      failNoteThen('readFrontmatterText');

      const added = await tco('project', 'add', 'Launch');

      expect(added.body).toMatchObject({
        code: 'io_error',
        error: `${appeared} The AI room ${room} was kept: tco could not read every note to tell whether another links into it.`,
      });
      expect(await tree(room)).toEqual([`${room}/AGENTS.md "Rules\\n"`, `${room}/CLAUDE.md "@AGENTS.md\\n"`, `${room}/MEMORY.md ""`, `${room}/sources/`]);
    });
  });
});
