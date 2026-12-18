import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { runCli } from '../../src/cli';
import { projectAddCommand } from '../../src/commands/projectAdd';
import { ProjectService } from '../../src/services/ProjectService';
import { VaultService } from '../../src/services/VaultService';
import * as dates from '../../src/utils/date';
import { ExecutionSandbox } from './execution-sandbox';

const TODAY = '2026-12-09';
const SETTINGS = '.obsidian/plugins/taskchute-plus/data.json';
const PROJECTS = 'TaskChute/Projects';
const SHIP = 'TaskChute/Goals/Goal - Ship.md';
const ROOMS = 'TaskChute/AI/Projects';

/** The line createRoom adds to a project note: its link to the room's AGENTS.md. */
function aiLink(noteName: string): string {
  return `ai_instructions: "[[${ROOMS}/${noteName}/AGENTS]]"\n`;
}

describe('tco project add (LEV-471)', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
    jest.spyOn(dates, 'today').mockReturnValue(TODAY);
  });
  afterEach(async () => {
    delete process.env.TCO_READONLY;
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

  async function projectNotes(folder = PROJECTS): Promise<string[]> {
    return box.exists(folder) ? (await readdir(box.path(folder))).sort() : [];
  }

  function nothingMade(): void {
    expect([box.exists(PROJECTS), box.exists('TaskChute/AI')]).toEqual([false, false]);
  }

  async function settings(value: Record<string, unknown>): Promise<void> {
    await box.writeJson(SETTINGS, { locationMode: 'vaultRoot', ...value });
  }

  async function goals(): Promise<void> {
    await settings({ goalFeatureEnabled: true, goalsFolder: 'TaskChute/Goals' });
    await box.write(SHIP, '---\nstatus: in-progress\n---\n## 目的\n');
    await box.write('TaskChute/Goals/Twins/A/Goal - Twin.md', '---\nstatus: todo\n---\n');
    await box.write('TaskChute/Goals/Twins/B/Goal - Twin.md', '---\nstatus: todo\n---\n');
  }

  it('makes the note as createProject does, and answers with the project as tco project list shows it', async () => {
    const added = await tco('project', 'add', 'Launch');

    expect(added.exitCode).toBeUndefined();
    expect(await box.readText(`${PROJECTS}/Project - Launch.md`)).toBe(`---\nstatus: todo\nstart: ${TODAY}\n${aiLink('Project - Launch')}---\n`);
    expect(added.body).toEqual({
      success: true,
      action: 'project-add',
      project: {
        path: `${PROJECTS}/Project - Launch.md`,
        name: 'Launch',
        status: 'todo',
        goal: null,
        hasInstructions: false,
        taskCount: 0,
        linkValue: '[[Project - Launch]]',
      },
      template: null,
      room: {
        path: `${ROOMS}/Project - Launch`,
        agents: `${ROOMS}/Project - Launch/AGENTS.md`,
        claude: `${ROOMS}/Project - Launch/CLAUDE.md`,
        memory: `${ROOMS}/Project - Launch/MEMORY.md`,
        sources: `${ROOMS}/Project - Launch/sources`,
      },
      warnings: [],
    });
    const listed = await tco('project', 'list');
    expect((listed.body.projects as unknown[])[0]).toEqual((added.body as { project: unknown }).project);
  });

  it('keeps a prefix already typed, and names the note as sanitizeFileTitle does', async () => {
    await tco('project', 'add', 'Project - Launch');
    await tco('project', 'add', '  ..a/b:c?*"<x>|  y.. ');
    await tco('project', 'add', 'ﾌﾟﾛｼﾞｪｸﾄ #1 [draft]');

    expect(await projectNotes()).toEqual(['Project - ..abcx y.md', 'Project - Launch.md', 'Project - プロジェクト #1 [draft].md']);
  });

  it('numbers a name that is taken from 1: <name> 1, <name> 2', async () => {
    for (let i = 0; i < 3; i += 1) expect((await tco('project', 'add', 'Launch')).exitCode).toBeUndefined();

    expect(await projectNotes()).toEqual(['Project - Launch 1.md', 'Project - Launch 2.md', 'Project - Launch.md']);
    const third = await tco('project', 'show', 'TaskChute/Projects/Project - Launch 2.md');
    expect(third.body.project).toMatchObject({ name: 'Launch 2', linkValue: '[[Project - Launch 2]]' });
  });

  it('writes --status, and refuses one the plugin has not, writing nothing', async () => {
    await tco('project', 'add', 'Doing', '--status', 'in-progress');
    expect(await box.readText(`${PROJECTS}/Project - Doing.md`)).toBe(`---\nstatus: in-progress\nstart: ${TODAY}\n${aiLink('Project - Doing')}---\n`);

    const refused = await tco('project', 'add', 'Bad', '--status', 'completed');
    expect(refused.exitCode).toBe(1);
    expect(refused.body).toEqual({ success: false, error: '--status must be one of todo, in-progress, done (got "completed").', code: 'invalid_argument' });
    expect(await projectNotes()).toEqual(['Project - Doing.md']);
    expect(await readdir(box.path(ROOMS))).toEqual(['Project - Doing']);
  });

  it('refuses an empty name and makes no folder', async () => {
    const refused = await tco('project', 'add', '   ');

    expect(refused.exitCode).toBe(1);
    expect(refused.body).toEqual({ success: false, error: 'The project name must not be empty.', code: 'invalid_argument' });
    nothingMade();
  });

  it('starts from projectTemplatePath as createProject does: its keys rewritten by processFrontMatter, its body kept', async () => {
    await settings({ projectTemplatePath: ' Templates/Project.md ' });
    await box.write('Templates/Project.md', [
      '\uFEFF---',
      'title: Template title',
      'status: done',
      'owner: "me"',
      'tags: [plan, work]',
      'priority: high',
      'order: 3',
      'created: 2026-01-01',
      'start: 2020-01-01',
      '---',
      '# Plan',
      '',
      '- [ ] first step',
      '',
    ].join('\n'));

    const added = await tco('project', 'add', 'Templated', '--status', 'in-progress');

    expect(added.body).toMatchObject({ success: true, template: 'Templates/Project.md', warnings: [] });
    expect(await box.readText(`${PROJECTS}/Project - Templated.md`)).toBe([
      '---',
      'status: in-progress',
      'owner: me',
      'tags:',
      '  - plan',
      '  - work',
      `start: ${TODAY}`,
      aiLink('Project - Templated').trimEnd(),
      '---',
      '# Plan',
      '',
      '- [ ] first step',
      '',
    ].join('\n'));
  });

  it('goes on without a template it cannot find, with a warning', async () => {
    await settings({ projectTemplatePath: 'Templates/Gone.md' });
    await box.write('Templates/project.md', '---\nowner: me\n---\n');

    const added = await tco('project', 'add', 'Plain');

    expect(added.body).toMatchObject({ template: null, warnings: [expect.objectContaining({ code: 'template-not-found', path: 'Templates/Gone.md' })] });
    expect(await box.readText(`${PROJECTS}/Project - Plain.md`)).toBe(`---\nstatus: todo\nstart: ${TODAY}\n${aiLink('Project - Plain')}---\n`);
  });

  it('refuses a template whose frontmatter is not YAML, writing nothing', async () => {
    await settings({ projectTemplatePath: 'Templates/Broken.md' });
    await box.write('Templates/Broken.md', '---\nowner: me\nowner: you\n---\n');

    const refused = await tco('project', 'add', 'Broken');

    expect(refused.exitCode).toBe(1);
    expect(refused.body.success).toBe(false);
    expect(refused.body.code).toBe('io_error');
    nothingMade();
  });

  describe('--goal', () => {
    beforeEach(goals);

    it('links the goal one name names, as setNoteGoal writes it after createProject', async () => {
      const added = await tco('project', 'add', 'Launch', '--goal', 'Ship');

      expect(await box.readText(`${PROJECTS}/Project - Launch.md`)).toBe(`---\nstatus: todo\nstart: ${TODAY}\ngoal: "[[Goal - Ship]]"\n${aiLink('Project - Launch')}---\n`);
      expect(added.body.project).toMatchObject({ goal: { path: SHIP, name: 'Ship' } });
      const shown = await tco('goal', 'show', 'Ship');
      expect(shown.body.projects).toEqual([expect.objectContaining({ path: `${PROJECTS}/Project - Launch.md` })]);
    });

    it('writes the goal after a template\'s keys', async () => {
      await settings({ goalFeatureEnabled: true, goalsFolder: 'TaskChute/Goals', projectTemplatePath: 'Templates/Project.md' });
      await box.write('Templates/Project.md', '---\nowner: me\n---\nBody\n');

      await tco('project', 'add', 'Launch', '--goal', SHIP);

      expect(await box.readText(`${PROJECTS}/Project - Launch.md`))
        .toBe(`---\nowner: me\nstatus: todo\nstart: ${TODAY}\ngoal: "[[Goal - Ship]]"\n${aiLink('Project - Launch')}---\nBody\n`);
    });

    it.each([
      ['two goals', 'Twin', { code: 'ambiguous', candidates: [{ path: 'TaskChute/Goals/Twins/A/Goal - Twin.md', name: 'Twin' }, { path: 'TaskChute/Goals/Twins/B/Goal - Twin.md', name: 'Twin' }] }],
      ['no goal', 'Nowhere', { code: 'not_found' }],
    ])('refuses a name that names %s, writing nothing', async (_label, query, extra) => {
      const refused = await tco('project', 'add', 'Launch', '--goal', query);

      expect(refused.exitCode).toBe(1);
      expect(refused.body).toEqual({ success: false, error: expect.any(String), ...extra });
      nothingMade();
    });

    it('links a task by linkValue, by name or by path, and the task takes the project\'s goal unless it has its own', async () => {
      await box.write('Archive/Project - Twin.md', '# not a project\n');
      const launch = (await tco('project', 'add', 'Launch', '--goal', 'Ship')).body.project as { path: string; linkValue: string };
      const twin = (await tco('project', 'add', 'Twin', '--goal', 'Ship')).body.project as { path: string; linkValue: string };
      expect([launch.linkValue, twin.linkValue]).toEqual(['[[Project - Launch]]', '[[TaskChute/Projects/Project - Twin]]']);
      const task = async (name: string, ...args: string[]): Promise<string> =>
        (await tco('add', name, '--date', TODAY, ...args)).body.taskId as string;
      const carried = await task('Carried');
      const pathLinked = await task('Path linked');
      const own = await task('Own goal', '--goal', 'TaskChute/Goals/Twins/A/Goal - Twin.md');

      expect((await tco('edit', carried, '--project', launch.linkValue)).body).toMatchObject({ success: true, changed: ['project'] });
      expect((await tco('edit', carried, '--project', launch.linkValue)).body).toMatchObject({ success: true, changed: [] });
      await tco('edit', pathLinked, '--project', twin.linkValue);
      await tco('edit', own, '--project', launch.linkValue);

      expect((await tco('project', 'show', launch.path)).body.tasks).toEqual([
        expect.objectContaining({ taskId: carried }),
        expect.objectContaining({ taskId: own }),
      ]);
      expect((await tco('project', 'show', twin.path)).body.tasks).toEqual([expect.objectContaining({ taskId: pathLinked })]);
      expect((await tco('context', carried)).body).toMatchObject({ project: { path: launch.path }, goal: { path: SHIP, source: 'project' } });
      expect((await tco('context', pathLinked)).body).toMatchObject({ project: { path: twin.path }, goal: { path: SHIP, source: 'project' } });
      expect((await tco('context', own)).body).toMatchObject({
        project: { path: launch.path },
        goal: { path: 'TaskChute/Goals/Twins/A/Goal - Twin.md', source: 'task' },
      });
    });

    it('refuses --goal while the goal feature is off', async () => {
      await settings({ goalFeatureEnabled: false, goalsFolder: 'TaskChute/Goals' });

      const refused = await tco('project', 'add', 'Launch', '--goal', 'Ship');

      expect(refused.exitCode).toBe(1);
      expect(refused.body).toEqual({ success: false, error: 'Goal feature is off (goalFeatureEnabled is not enabled in plugin settings).', code: 'goal_feature_off' });
      nothingMade();
    });
  });

  it('makes a note whose name no [[link]] can hold, as the plugin does, but warns and gives no hint to link a task', async () => {
    const added = await tco('project', 'add', 'Release #2');

    expect(added.body).toMatchObject({
      success: true,
      project: { path: `${PROJECTS}/Project - Release #2.md` },
      warnings: [{ code: 'project-link-unresolvable', path: `${PROJECTS}/Project - Release #2.md`, message: expect.any(String) }],
    });
    const people = await box.text(services => projectAddCommand(services, 'Release #3', { json: false }));
    expect(people.stdout).toContain('Created project "Release #3"');
    expect(people.stdout).not.toContain('To link a task');
    expect(people.stdout).toContain('project-link-unresolvable');

    const plain = await box.text(services => projectAddCommand(services, 'Release', { json: false }));
    expect(plain.stdout).toContain(`  AI room  ${ROOMS}/Project - Release\n\n` +
      `AI instructions for its tasks go in ${ROOMS}/Project - Release/AGENTS.md (or the project's Edit dialog in Obsidian).\n` +
      'To link a task to it: tco edit <taskId> --project \'[[Project - Release]]\'');

    await box.write(`${ROOMS}/Project - Notes/AGENTS.md`, 'Rules written before\n');
    const adopted = await box.text(services => projectAddCommand(services, 'Notes', { json: false }));
    expect(adopted.stdout).toContain(`  AI room  ${ROOMS}/Project - Notes\n\n` +
      `The AI room was there already: the instructions in ${ROOMS}/Project - Notes/AGENTS.md now go to every AI run of its tasks.\n`);

    await box.write(`${ROOMS}/Project - Log/MEMORY.md`, 'Learned before\n');
    const blank = await box.text(services => projectAddCommand(services, 'Log', { json: false }));
    expect(blank.stdout).toContain(`  AI room  ${ROOMS}/Project - Log\n\n` +
      'The AI room was there already and is used with what is in it. ' +
      `AI instructions for its tasks go in ${ROOMS}/Project - Log/AGENTS.md (or the project's Edit dialog in Obsidian).\n`);
  });

  it('refuses a template that would make an AI instructions note, which no project list shows, writing nothing', async () => {
    await settings({ projectTemplatePath: 'Templates/Instructions.md' });
    await box.write('Templates/Instructions.md', '---\ntaskchute_kind: project-instructions\n---\nFollow these.\n');

    const refused = await tco('project', 'add', 'Launch');

    expect(refused.exitCode).toBe(1);
    expect(refused.body).toEqual({ success: false, error: expect.stringContaining('project-instructions'), code: 'conflict' });
    nothingMade();
  });

  it('reads no memory, so gives none and no memory warning: only project show and context give it (LEV-512)', async () => {
    const unreadable = jest.spyOn(VaultService.prototype, 'readRegularFile')
      .mockRejectedValue(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }));
    try {
      const added = await tco('project', 'add', 'Launch');

      expect(added.exitCode).toBeUndefined();
      expect(added.body).not.toHaveProperty('memory');
      expect(added.body.warnings).toEqual([]);
      const shown = await tco('project', 'show', 'Launch');
      expect(shown.body.memory).toBeNull();
      expect((shown.body.warnings as Array<{ code: string }>).map(warning => warning.code)).toContain('memory-unreadable');
    } finally {
      unreadable.mockRestore();
    }
  });

  it('says the note was made when reading it back fails, so it is not made twice', async () => {
    jest.spyOn(ProjectService.prototype, 'showProject').mockRejectedValueOnce(new Error('disk hiccup'));

    const failed = await tco('project', 'add', 'Launch');

    expect(failed.exitCode).toBe(1);
    expect(failed.body.error).toBe(`${PROJECTS}/Project - Launch.md was made, but reading it back failed (disk hiccup). ` +
      'Do not run tco project add again for it; look at the note with tco project show.');
    expect(await projectNotes()).toEqual(['Project - Launch.md']);
  });

  it('writes into projectsFolder as the plugin normalizes it, where tco project list reads', async () => {
    await settings({ projectsFolder: 'My\u00A0Projects' });

    const added = await tco('project', 'add', 'Launch');

    expect(added.body).toMatchObject({ success: true, project: { path: 'My Projects/Project - Launch.md' }, warnings: [] });
    expect(await projectNotes('My Projects')).toEqual(['Project - Launch.md']);
    expect((await tco('project', 'list')).body).toMatchObject({ projectsFolder: 'My Projects', projects: [{ path: 'My Projects/Project - Launch.md' }] });
  });

  it('gives the vault path as the link when another note has the same name', async () => {
    await box.write('Archive/project - launch.md', '# old\n');

    const added = await tco('project', 'add', 'Launch');

    expect(added.body.project).toMatchObject({ linkValue: '[[TaskChute/Projects/Project - Launch]]' });
  });

  it('uses an old vault\'s singular Project folder', async () => {
    await box.write('TaskChute/Project/Project - Old.md', '---\nstatus: todo\n---\n');

    const added = await tco('project', 'add', 'New');

    expect(added.body.project).toMatchObject({ path: 'TaskChute/Project/Project - New.md' });
    expect(await projectNotes('TaskChute/Project')).toEqual(['Project - New.md', 'Project - Old.md']);
  });

  it('--dry-run plans the folders, the room and the note, answers as it would, and writes nothing', async () => {
    const before = await box.files();

    const planned = await tco('project', 'add', 'Launch', '--dry-run');

    expect(planned.exitCode).toBeUndefined();
    expect(planned.body).toMatchObject({
      success: true,
      dryRun: true,
      project: { path: `${PROJECTS}/Project - Launch.md`, linkValue: '[[Project - Launch]]', taskCount: 0 },
      warnings: [],
      plannedWrites: [
        { op: 'mkdir', path: box.path(PROJECTS) },
        { op: 'mkdir', path: box.path(`${ROOMS}/Project - Launch`) },
        { op: 'create', path: box.path(`${ROOMS}/Project - Launch/AGENTS.md`), bytes: 0 },
        { op: 'create', path: box.path(`${ROOMS}/Project - Launch/CLAUDE.md`), bytes: '@AGENTS.md\n'.length },
        { op: 'create', path: box.path(`${ROOMS}/Project - Launch/MEMORY.md`), bytes: 0 },
        { op: 'mkdir', path: box.path(`${ROOMS}/Project - Launch/sources`) },
        {
          op: 'create',
          path: box.path(`${PROJECTS}/Project - Launch.md`),
          bytes: `---\nstatus: todo\nstart: ${TODAY}\n${aiLink('Project - Launch')}---\n`.length,
        },
      ],
    });
    expect(await box.files()).toEqual(before);
    nothingMade();
  });

  it('TCO_READONLY=1 refuses with the plan, and writes nothing; with the folders there it plans no mkdir for them', async () => {
    await box.write(`${PROJECTS}/Project - Other.md`, '---\nstatus: todo\n---\n');
    await box.write(`${ROOMS}/Project - Other/AGENTS.md`, '');
    const before = await box.files();
    process.env.TCO_READONLY = '1';

    const refused = await tco('project', 'add', 'Launch');

    expect(refused.exitCode).toBe(1);
    expect(refused.body).toEqual({
      success: false,
      error: 'TCO_READONLY is set; refusing to write',
      code: 'readonly',
      plannedWrites: [
        { op: 'mkdir', path: join(box.vault, ROOMS, 'Project - Launch') },
        ...['AGENTS.md', 'CLAUDE.md', 'MEMORY.md'].map(file => ({ op: 'create', path: join(box.vault, ROOMS, 'Project - Launch', file), bytes: expect.any(Number) })),
        { op: 'mkdir', path: join(box.vault, ROOMS, 'Project - Launch', 'sources') },
        { op: 'create', path: join(box.vault, PROJECTS, 'Project - Launch.md'), bytes: expect.any(Number) },
      ],
    });
    expect(await box.files()).toEqual(before);
  });
});
