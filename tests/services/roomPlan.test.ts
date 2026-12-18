import { chmod, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { VaultService } from '../../src/services/VaultService';
import { planRoom, type RoomPlanRequest } from '../../src/services/roomPlan';
import { roomBeside } from '../../src/services/roomFolder';
import { itWithPosixPermissions } from '../permissions';

const ROOT = 'TaskChute/AI/Projects';
const ROOM = `${ROOT}/Launch`;

describe('the AI room folder, picked as the plugin PR #400 picks it (roomFolder.ts pickRoomFolder)', () => {
  let vaultPath: string;
  let vault: VaultService;

  beforeEach(async () => {
    vaultPath = await mkdtemp(join(tmpdir(), 'tco-room-plan-'));
    await mkdir(join(vaultPath, ROOT), { recursive: true });
    vault = new VaultService(vaultPath);
  });
  afterEach(async () => {
    await chmod(vaultPath, 0o755);
    await rm(vaultPath, { recursive: true, force: true });
  });

  async function put(path: string, content = ''): Promise<void> {
    await mkdir(dirname(join(vaultPath, path)), { recursive: true });
    await writeFile(join(vaultPath, path), content);
  }

  async function folder(path: string): Promise<void> {
    await mkdir(join(vaultPath, path), { recursive: true });
  }

  async function plan(request: Partial<RoomPlanRequest> = {}) {
    return planRoom(vault, {
      root: ROOT,
      basename: 'Launch',
      projectPath: null,
      vaultFiles: (await vault.listMarkdownFiles('')).sort(),
      brokenLink: null,
      agentsText: '',
      writesText: false,
      ...request,
    });
  }

  it('lays out a new room: AGENTS.md with the text, CLAUDE.md pointing at it, an empty MEMORY.md and sources/', async () => {
    expect(await plan({ agentsText: 'Rules.\n', writesText: true })).toEqual({
      room: { path: ROOM, agents: `${ROOM}/AGENTS.md`, claude: `${ROOM}/CLAUDE.md`, memory: `${ROOM}/MEMORY.md`, sources: `${ROOM}/sources` },
      wasThere: false,
      files: [[`${ROOM}/AGENTS.md`, 'Rules.\n'], [`${ROOM}/CLAUDE.md`, '@AGENTS.md\n'], [`${ROOM}/MEMORY.md`, '']],
      makeSources: true,
      fill: null,
    });
  });

  it('uses a folder of the name that is nobody\'s, adding only what it lacks', async () => {
    await put(`${ROOM}/AGENTS.md`, 'Someone\'s rules\n');
    await put(`${ROOM}/CLAUDE.md`, 'custom\n');
    await put(`${ROOM}/notes.md`, 'kept\n');

    const picked = await plan();

    expect(picked.room.path).toBe(ROOM);
    expect(picked.files).toEqual([[`${ROOM}/MEMORY.md`, '']]);
    expect(picked.makeSources).toBe(true);
    expect(picked.fill).toBeNull();
  });

  it('passes over a folder whose AGENTS.md has text when it writes text, as the plugin\'s save does', async () => {
    await put(`${ROOM}/AGENTS.md`, 'Someone\'s rules\n');

    expect((await plan({ agentsText: 'Mine.\n', writesText: true })).room.path).toBe(`${ROOM} 2`);
  });

  it('fills a blank AGENTS.md when it writes text, over the version read', async () => {
    await put(`${ROOM}/AGENTS.md`, ' \n');

    const picked = await plan({ agentsText: 'Mine.\n', writesText: true });

    expect(picked.room.path).toBe(ROOM);
    expect(picked.files).toEqual([[`${ROOM}/CLAUDE.md`, '@AGENTS.md\n'], [`${ROOM}/MEMORY.md`, '']]);
    expect(picked.fill).toMatchObject({ path: `${ROOM}/AGENTS.md`, next: 'Mine.\n', read: { content: ' \n' } });
  });

  it.each([
    ['its link reaches the folder', `[[${ROOM}/AGENTS]]`, true],
    ['its link names the folder that is gone', `[[${ROOM}/AGENTS]]`, false],
    ['its link names the folder by its last part only', '[[Launch/AGENTS]]', false],
  ])('does not use a folder another note claims: %s', async (_, link, made) => {
    if (made) await put(`${ROOM}/AGENTS.md`);
    await put('TaskChute/Projects/Other.md', `---\nai_instructions: "${link}"\n---\n`);

    expect((await plan()).room.path).toBe(`${ROOM} 2`);
  });

  it.each([
    ['a relative link', '[[../AI/Projects/Launch/AGENTS]]', `${ROOM}/AGENTS.md`],
    ['a short link to a note of another name', '[[rules]]', `${ROOM}/rules.md`],
    ['a short link to a file that is not a note', '[[guide.txt]]', `${ROOM}/guide.txt`],
  ])('does not use a folder another note reaches into by %s', async (_, link, file) => {
    await put(file);
    await put('TaskChute/Projects/Other.md', `---\nai_instructions: "${link}"\n---\n`);

    expect((await plan()).room.path).toBe(`${ROOM} 2`);
  });

  it('takes a short link that leads nowhere for one that may mean any folder there is', async () => {
    await folder(ROOM);
    await put('Other.md', '---\nai_instructions: "[[AGENTS]]"\n---\n');

    expect((await plan()).room.path).toBe(`${ROOM} 2`);
  });

  itWithPosixPermissions('takes a note it cannot read for one that may point into any folder there is', async () => {
    await folder(ROOM);
    await put('Locked.md', '---\nai_instructions: "[[Elsewhere/AGENTS]]"\n---\n');
    await chmod(join(vaultPath, 'Locked.md'), 0o000);

    expect((await plan()).room.path).toBe(`${ROOM} 2`);
  });

  it('reads no claim from a note gone since the vault was listed', async () => {
    await folder(ROOM);

    expect((await plan({ vaultFiles: ['Gone.md', 'Gone/Note.md'] })).room.path).toBe(ROOM);
  });

  it('reads no claim from frontmatter that is not YAML, nor from the project\'s own note', async () => {
    await folder(ROOM);
    await put('Broken.md', `---\nai_instructions: "[[${ROOM}/AGENTS]]"\n: : bad\n---\n`);
    await put('TaskChute/Projects/Launch.md', `---\nai_instructions: "[[${ROOM}/AGENTS]]"\n---\n`);

    expect((await plan({ projectPath: 'TaskChute/Projects/Launch.md' })).room.path).toBe(ROOM);
  });

  it('passes over a file of the name, and a numbered folder whose AGENTS.md has text', async () => {
    await put(ROOM, 'a file\n');
    await put(`${ROOM} 2/AGENTS.md`, 'Old rules\n');

    expect((await plan()).room.path).toBe(`${ROOM} 3`);
  });

  it('uses the folder as the disk spells it, and what is in it under any letter case', async () => {
    await put(`${ROOT}/launch/agents.md`, '');
    await put(`${ROOT}/launch/Memory.md`, 'learned\n');

    const picked = await plan();

    expect(picked.room).toEqual({
      path: `${ROOT}/launch`,
      agents: `${ROOT}/launch/agents.md`,
      claude: `${ROOT}/launch/CLAUDE.md`,
      memory: `${ROOT}/launch/Memory.md`,
      sources: `${ROOT}/launch/sources`,
    });
    expect(picked.files).toEqual([[`${ROOT}/launch/CLAUDE.md`, '@AGENTS.md\n']]);
  });

  it('leaves what is there under a room file\'s name but of another kind alone, naming the room path for it', async () => {
    await folder(`${ROOM}/memory.md`);
    await put(`${ROOM}/Sources`, 'a file\n');
    await put(`${ROOM}/claude.md`, 'custom\n');

    const picked = await plan();

    expect(picked.files).toEqual([[`${ROOM}/AGENTS.md`, '']]);
    expect(picked.makeSources).toBe(false);
    expect(picked.room).toEqual({
      path: ROOM,
      agents: `${ROOM}/AGENTS.md`,
      claude: `${ROOM}/claude.md`,
      memory: `${ROOM}/MEMORY.md`,
      sources: `${ROOM}/sources`,
    });
  });

  it('uses the folder a broken link names first, while it is left under the rooms root', async () => {
    await put(`${ROOT}/Old name/MEMORY.md`, 'learned\n');
    await put('Notes/Old/CLAUDE.md');

    expect((await plan({ brokenLink: `${ROOT}/Old name/AGENTS` })).room.path).toBe(`${ROOT}/Old name`);
    expect((await plan({ brokenLink: `${ROOT}/Gone/AGENTS` })).room.path).toBe(ROOM);
    expect((await plan({ brokenLink: 'Notes/Old/AGENTS' })).room.path).toBe(ROOM);
  });

  it('fails, rather than counting on, when the rooms root leads out of the vault', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'tco-room-outside-'));
    await rm(join(vaultPath, ROOT), { recursive: true });
    await symlink(outside, join(vaultPath, ROOT));

    try {
      await expect(plan()).rejects.toMatchObject({ code: 'invalid_argument', message: `Path traversal detected: "${ROOT}" resolves outside vault` });
      expect(await readdir(outside)).toEqual([]);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('writes nothing while it plans', async () => {
    await put(`${ROOM}/AGENTS.md`, '');

    await plan({ agentsText: 'Mine.\n', writesText: true });

    expect(await readdir(join(vaultPath, ROOM))).toEqual(['AGENTS.md']);
  });
});

describe('the memory and sources beside AGENTS.md (the plugin\'s besideNote)', () => {
  let vaultPath: string;
  let vault: VaultService;

  beforeEach(async () => {
    vaultPath = await mkdtemp(join(tmpdir(), 'tco-room-beside-'));
    vault = new VaultService(vaultPath);
  });
  afterEach(async () => {
    await rm(vaultPath, { recursive: true, force: true });
  });

  async function put(path: string, content = ''): Promise<void> {
    await mkdir(dirname(join(vaultPath, path)), { recursive: true });
    await writeFile(join(vaultPath, path), content);
  }

  it('names MEMORY.md and sources/ beside an AGENTS.md, under any letter case, as the disk spells them', async () => {
    await put('Rooms/A/agents.md');
    await put('Rooms/A/memory.md');
    await mkdir(join(vaultPath, 'Rooms/A/Sources'));

    expect(await roomBeside(vault, 'Rooms/A/agents.md')).toEqual({ memory: 'Rooms/A/memory.md', sources: 'Rooms/A/Sources' });
  });

  it('names nothing that is missing or of another kind', async () => {
    await put('Rooms/A/AGENTS.md');
    await mkdir(join(vaultPath, 'Rooms/A/MEMORY.md'), { recursive: true });
    await put('Rooms/A/sources');

    expect(await roomBeside(vault, 'Rooms/A/AGENTS.md')).toEqual({ memory: null, sources: null });
    await put('Rooms/B/AGENTS.md');
    expect(await roomBeside(vault, 'Rooms/B/AGENTS.md')).toEqual({ memory: null, sources: null });
  });

  it('names nothing beside instructions in a note of another name', async () => {
    await put('Projects/Launch の指示.md');
    await put('Projects/MEMORY.md');
    await mkdir(join(vaultPath, 'Projects/sources'));

    expect(await roomBeside(vault, 'Projects/Launch の指示.md')).toEqual({ memory: null, sources: null });
  });

  it('finds them beside an AGENTS.md at the vault root', async () => {
    await put('AGENTS.md');
    await put('MEMORY.md');

    expect(await roomBeside(vault, 'AGENTS.md')).toEqual({ memory: 'MEMORY.md', sources: null });
  });
});
