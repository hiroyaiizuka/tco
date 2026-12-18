import { chmod, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { VaultService } from '../../src/services/VaultService';
import { SettingsService } from '../../src/services/SettingsService';
import { PathService } from '../../src/services/PathService';
import { FrontmatterService } from '../../src/services/FrontmatterService';
import { GoalService } from '../../src/services/GoalService';
import { ProjectService } from '../../src/services/ProjectService';
import { instructionsText, projectLinkValue, readProjectStatus } from '../../src/services/projectConfig';
import { countNoteNames } from '../../src/utils/wikilink';
import { projectName } from '../../src/utils/projectName';
import { itWithPosixPermissions } from '../permissions';

/**
 * A disk that keeps names in NFD and finds a file by either form, as macOS
 * APFS does with a folder made by a sync tool. A folder listing starts with
 * the folder as the caller spelled it; the rest comes from the disk.
 */
class NfdDiskVault extends VaultService {
  override resolve(vaultRelativePath: string): string {
    return super.resolve(vaultRelativePath.normalize('NFC'));
  }

  override async listMarkdownFiles(dir: string, options?: { recursive?: boolean }): Promise<string[]> {
    const base = dir.replace(/\/+$/, '');
    const files = await super.listMarkdownFiles(dir, options);
    return files.map(file => base ? `${base}${file.slice(base.length).normalize('NFD')}` : file.normalize('NFD'));
  }
}

/** A disk that finds `projects` as `Projects`, as macOS does; a folder listing starts with the folder as the caller spelled it. */
class CaseInsensitiveDiskVault extends VaultService {
  override resolve(vaultRelativePath: string): string {
    return super.resolve(vaultRelativePath.replace(/^projects(?=\/|$)/, 'Projects'));
  }
}

describe('projectConfig helpers', () => {
  it('names a project by its title, else its note name, without the title prefix (plugin projectName)', () => {
    expect(projectName('Project - Launch', {}, 'Project - ')).toBe('Launch');
    expect(projectName('Project - Launch', { title: '  講座の準備 ' }, 'Project - ')).toBe('講座の準備');
    expect(projectName('Project - Launch', { title: 'Project - 公開' }, 'Project - ')).toBe('公開');
    expect(projectName('Project - Launch', { title: '   ' }, 'Project - ')).toBe('Launch');
    expect(projectName('Project - Launch', { title: 42 }, 'Project - ')).toBe('Launch');
    expect(projectName('Launch', null, 'Project - ')).toBe('Launch');
    expect(projectName('Project - Launch', {}, '')).toBe('Project - Launch');
  });

  it('reads status as written, and todo when it is not a string', () => {
    expect(readProjectStatus({ status: 'in-progress' })).toBe('in-progress');
    expect(readProjectStatus({ status: 'Done' })).toBe('Done');
    expect(readProjectStatus({ status: 1 })).toBe('todo');
    expect(readProjectStatus({})).toBe('todo');
    expect(readProjectStatus(null)).toBe('todo');
  });

  it('reads instructions as the plugin hands them to a run: frontmatter off, trimmed', () => {
    expect(instructionsText('---\ntaskchute_kind: project-instructions\n---\n\n日本語で。\n\n短く。\n')).toBe('日本語で。\n\n短く。');
    expect(instructionsText('---\r\nkey: 1\r\n---\r\nCRLF body\r\n')).toBe('CRLF body');
    expect(instructionsText('\n  no frontmatter \n')).toBe('no frontmatter');
    expect(instructionsText('---\nkey: 1\n---\n')).toBe('');
    // Obsidian decodes a note without its byte order mark, so the plugin strips the frontmatter after one.
    expect(instructionsText('\uFEFF---\nfoo: bar\n---\n日本語で答える。\n')).toBe('日本語で答える。');
    expect(instructionsText('')).toBe('');
  });

  it('links by note name, or by path when another note in the vault has the same name', () => {
    expect(projectLinkValue('Projects/Project - A.md', countNoteNames(['Projects/Project - A.md', 'Tasks/t.md']))).toBe('[[Project - A]]');
    expect(projectLinkValue('Projects/Project - A.md', countNoteNames(['Projects/Project - A.md', 'Other/project - a.md']))).toBe('[[Projects/Project - A]]');
    expect(projectLinkValue('Projects/がっこう.md', countNoteNames(['Projects/がっこう.md', `Other/${'がっこう'.normalize('NFD')}.md`]))).toBe('[[Projects/がっこう]]');
  });

  it('writes the link value in NFC, as Obsidian names files, when the note is NFD on disk', () => {
    const nfd = 'がっこう'.normalize('NFD');
    expect(projectLinkValue(`Projects/${nfd}.md`, countNoteNames([`Projects/${nfd}.md`]))).toBe('[[がっこう]]');
    expect(projectLinkValue(`Projects/${nfd}.md`, countNoteNames([`Projects/${nfd}.md`, 'Other/がっこう.md']))).toBe('[[Projects/がっこう]]');
  });
});

const MEMORY = { withMemory: true };

describe('ProjectService', () => {
  let tempRoot: string;
  let vaultDir: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'tco-project-service-'));
    vaultDir = join(tempRoot, 'vault');
    await mkdir(join(vaultDir, '.obsidian', 'plugins', 'taskchute-plus'), { recursive: true });
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  async function writeVaultFile(relPath: string, content: string): Promise<void> {
    const abs = join(vaultDir, relPath);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, content, 'utf-8');
  }

  async function createServices(settings: Record<string, unknown>, Vault = VaultService): Promise<{ goals: GoalService; projects: ProjectService }> {
    await writeVaultFile('.obsidian/plugins/taskchute-plus/data.json', JSON.stringify(settings, null, 2));
    const vault = new Vault(vaultDir);
    const settingsService = new SettingsService(vault);
    await settingsService.loadSettings();
    const pathService = new PathService(settingsService.getSettings(), vault);
    const frontmatterService = new FrontmatterService(vault);
    const goals = new GoalService(vault, pathService, frontmatterService, settingsService);
    return { goals, projects: new ProjectService(vault, pathService, frontmatterService, settingsService, goals) };
  }

  async function createService(settings: Record<string, unknown>, Vault = VaultService): Promise<ProjectService> {
    return (await createServices(settings, Vault)).projects;
  }

  async function snapshot(dir: string): Promise<Record<string, string>> {
    const files: Record<string, string> = {};
    for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) {
        const abs = join(entry.parentPath, entry.name);
        files[abs] = await readFile(abs, 'utf-8');
      }
    }
    return files;
  }

  /** A room project, a legacy-note project, an emptied room, a broken link and one without instructions. */
  async function writeProjects(): Promise<void> {
    await writeVaultFile('Goals/Goal - Top.md', '---\nstatus: in-progress\n---\n');
    await writeVaultFile('Goals/Sub/Goal - Leaf.md', '---\nparent_goal: "[[Goal - Top]]"\n---\n');

    await writeVaultFile('Projects/Project - Launch.md', [
      '---',
      'status: in-progress',
      'goal: "[[Goal - Leaf]]"',
      'ai_instructions: "[[TaskChute/AI/Projects/Project - Launch/AGENTS]]"',
      '---',
      '# Launch',
      '',
    ].join('\n'));
    await writeVaultFile('TaskChute/AI/Projects/Project - Launch/AGENTS.md', '\n日本語で答える。\n\nテストを先に書く。\n');
    await writeVaultFile('TaskChute/AI/Projects/Project - Launch/CLAUDE.md', '@AGENTS.md\n');
    await writeVaultFile('TaskChute/AI/Projects/Project - Launch/MEMORY.md', '---\nupdated: 2026-12-18\n---\n\n- 告知は火曜に出す\n\n');

    await writeVaultFile('Projects/Sub/Project - Old.md', '---\ntitle: 古い形\nai_instructions: "[[Project - Old の指示]]"\n---\n');
    await writeVaultFile(
      'Projects/Sub/Project - Old の指示.md',
      '---\ntaskchute_kind: project-instructions\nproject: "[[Project - Old]]"\n---\n古い指示\n',
    );

    await writeVaultFile('Projects/Project - Emptied.md', '---\nstatus: done\nai_instructions: "[[TaskChute/AI/Projects/Project - Emptied/AGENTS]]"\n---\n');
    await writeVaultFile('TaskChute/AI/Projects/Project - Emptied/AGENTS.md', '\n');
    await writeVaultFile('TaskChute/AI/Projects/Project - Emptied/MEMORY.md', '');

    await writeVaultFile('Projects/Project - Broken.md', '---\nai_instructions: "[[gone/AGENTS]]"\ngoal: "[[Goal - Nowhere]]"\n---\n');
    await writeVaultFile('Projects/Project - Plain.md', 'no frontmatter\n');

    await writeVaultFile('TaskChute/Tasks/t1.md', '---\ntaskId: tc-task-1\nproject: "[[Project - Launch]]"\n---\n');
    await writeVaultFile('TaskChute/Tasks/t2.md', '---\ntaskId: tc-task-2\ntitle: 二つ目\nproject_path: Projects/Project - Launch.md\ngoal_order: 1\n---\n');
    // project_path wins over project, as in the plugin's resolveTaskProjectFile.
    await writeVaultFile('TaskChute/Tasks/t3.md', '---\ntaskId: tc-task-3\nproject_path: Projects/Sub/Project - Old.md\nproject: "[[Project - Launch]]"\n---\n');
    await writeVaultFile('TaskChute/Tasks/t4.md', '---\ntaskId: tc-task-4\nproject: "[[Project - Nowhere]]"\n---\n');
  }

  it('lists every project note with status, goal, instructions, task count and link value, sorted by name', async () => {
    await writeProjects();
    const service = await createService({ goalFeatureEnabled: true, goalsFolder: 'Goals', projectsFolder: 'Projects' });
    const before = await snapshot(vaultDir);

    const listed = await service.listProjects();

    expect(listed.projectsFolder).toBe('Projects');
    expect(listed.projects).toEqual([
      {
        path: 'Projects/Project - Broken.md',
        name: 'Broken',
        status: 'todo',
        goal: null,
        hasInstructions: false,
        taskCount: 0,
        linkValue: '[[Project - Broken]]',
      },
      {
        path: 'Projects/Project - Emptied.md',
        name: 'Emptied',
        status: 'done',
        goal: null,
        hasInstructions: false,
        taskCount: 0,
        linkValue: '[[Project - Emptied]]',
      },
      {
        path: 'Projects/Project - Launch.md',
        name: 'Launch',
        status: 'in-progress',
        goal: { path: 'Goals/Sub/Goal - Leaf.md', name: 'Leaf' },
        hasInstructions: true,
        taskCount: 2,
        linkValue: '[[Project - Launch]]',
      },
      {
        path: 'Projects/Project - Plain.md',
        name: 'Plain',
        status: 'todo',
        goal: null,
        hasInstructions: false,
        taskCount: 0,
        linkValue: '[[Project - Plain]]',
      },
      {
        path: 'Projects/Sub/Project - Old.md',
        name: '古い形',
        status: 'todo',
        goal: null,
        hasInstructions: true,
        taskCount: 1,
        linkValue: '[[Project - Old]]',
      },
    ]);
    expect(listed.warnings).toEqual([
      {
        code: 'goal-not-found',
        path: 'Projects/Project - Broken.md',
        message: 'goal "Goal - Nowhere" is not a note in Goals; the project has no goal',
      },
      {
        code: 'instructions-not-found',
        path: 'Projects/Project - Broken.md',
        message: 'ai_instructions "gone/AGENTS" was not found; the project has no AI instructions',
      },
    ]);
    expect(await snapshot(vaultDir)).toEqual(before);
  });

  it('keeps only one status with the status filter, a project without one being todo', async () => {
    await writeProjects();
    const service = await createService({ goalFeatureEnabled: true, goalsFolder: 'Goals', projectsFolder: 'Projects' });

    expect((await service.listProjects({ status: 'todo' })).projects.map(p => p.name)).toEqual(['Broken', 'Plain', '古い形']);
    const done = await service.listProjects({ status: 'done' });
    expect(done.projects.map(p => p.name)).toEqual(['Emptied']);
    expect(done.warnings).toEqual([]);
    expect((await service.listProjects({ status: 'In-Progress' })).projects).toEqual([]);
  });

  it('shows one project with its frontmatter, body, goal path from the top, tasks and instructions', async () => {
    await writeProjects();
    const service = await createService({ goalFeatureEnabled: true, goalsFolder: 'Goals', projectsFolder: 'Projects' });

    const detail = await service.showProject('Launch', MEMORY);

    expect(detail).toEqual({
      project: {
        path: 'Projects/Project - Launch.md',
        name: 'Launch',
        status: 'in-progress',
        goal: { path: 'Goals/Sub/Goal - Leaf.md', name: 'Leaf' },
        hasInstructions: true,
        taskCount: 2,
        linkValue: '[[Project - Launch]]',
        frontmatter: {
          status: 'in-progress',
          goal: '[[Goal - Leaf]]',
          ai_instructions: '[[TaskChute/AI/Projects/Project - Launch/AGENTS]]',
        },
      },
      body: '# Launch\n',
      goal: { path: 'Goals/Sub/Goal - Leaf.md', name: 'Leaf' },
      ancestors: [{ path: 'Goals/Goal - Top.md', name: 'Top' }],
      tasks: [
        { taskId: 'tc-task-2', path: 'TaskChute/Tasks/t2.md', name: '二つ目' },
        { taskId: 'tc-task-1', path: 'TaskChute/Tasks/t1.md', name: 't1' },
      ],
      instructions: {
        path: 'TaskChute/AI/Projects/Project - Launch/AGENTS.md',
        body: '日本語で答える。\n\nテストを先に書く。',
      },
      memory: {
        path: 'TaskChute/AI/Projects/Project - Launch/MEMORY.md',
        body: '- 告知は火曜に出す',
      },
      warnings: [],
    });
  });

  it('gives the memory beside AGENTS.md, an empty one with an empty body, and null beside another note or none', async () => {
    await writeProjects();
    await writeVaultFile('Projects/Project - Bare.md', '---\nai_instructions: "[[TaskChute/AI/Projects/Project - Bare/AGENTS]]"\n---\n');
    await writeVaultFile('TaskChute/AI/Projects/Project - Bare/AGENTS.md', '指示\n');
    await writeVaultFile('Projects/Project - Note.md', '---\nai_instructions: "[[Notes/Note の指示]]"\n---\n');
    await writeVaultFile('Notes/Note の指示.md', '指示\n');
    await writeVaultFile('Notes/MEMORY.md', 'beside a note that is not AGENTS.md\n');
    const service = await createService({ projectsFolder: 'Projects' });

    const memories = await Promise.all(['Emptied', 'Note', 'Bare', 'Broken', 'Plain'].map(async query => {
      const { memory, warnings } = await service.showProject(query, MEMORY);
      return [query, memory, warnings.filter(warning => warning.code === 'memory-unreadable')];
    }));
    expect(memories).toEqual([
      ['Emptied', { path: 'TaskChute/AI/Projects/Project - Emptied/MEMORY.md', body: '' }, []],
      ['Note', null, []],
      ['Bare', null, []],
      ['Broken', null, []],
      ['Plain', null, []],
    ]);
  });

  it('finds the memory as the disk spells it, beside an AGENTS.md linked in another letter case', async () => {
    await writeVaultFile('Projects/Project - Case.md', '---\nai_instructions: "[[Rooms/Case/agents]]"\n---\n');
    await writeVaultFile('Rooms/Case/AGENTS.md', '指示\n');
    await writeVaultFile('Rooms/Case/Memory.md', '覚えたこと\n');
    const service = await createService({ projectsFolder: 'Projects' });

    expect((await service.showProject('Case', MEMORY)).memory).toEqual({ path: 'Rooms/Case/Memory.md', body: '覚えたこと' });
  });

  it('gives null memory, without a warning, for a MEMORY.md that leads out of the vault or nowhere', async () => {
    await writeProjects();
    const outside = join(tempRoot, 'outside.md');
    await writeFile(outside, '外のメモ\n', 'utf-8');
    await rm(join(vaultDir, 'TaskChute/AI/Projects/Project - Launch/MEMORY.md'));
    await symlink(outside, join(vaultDir, 'TaskChute/AI/Projects/Project - Launch/MEMORY.md'));
    await rm(join(vaultDir, 'TaskChute/AI/Projects/Project - Emptied/MEMORY.md'));
    await symlink(join(vaultDir, 'gone.md'), join(vaultDir, 'TaskChute/AI/Projects/Project - Emptied/MEMORY.md'));
    const service = await createService({ projectsFolder: 'Projects' });

    for (const query of ['Launch', 'Emptied']) {
      const detail = await service.showProject(query, MEMORY);
      expect(detail.memory).toBeNull();
      expect(detail.warnings).toEqual([]);
    }
  });

  it.each([
    ['is gone', async (file: string) => rm(file)],
    ['leads out of the vault', async (file: string, outside: string) => {
      await rm(file);
      await symlink(outside, file);
    }],
    ['is a folder', async (file: string) => {
      await rm(file);
      await mkdir(file);
    }],
  ])('gives null memory, without a warning, for a MEMORY.md that %s between listing and reading', async (_, change) => {
    await writeProjects();
    const outside = join(tempRoot, 'outside.md');
    await writeFile(outside, '外のメモ\n', 'utf-8');
    class ChangingVault extends VaultService {
      override async readRegularFile(vaultRelativePath: string): Promise<string | null> {
        await change(join(vaultDir, vaultRelativePath), outside);
        return super.readRegularFile(vaultRelativePath);
      }
    }
    const service = await createService({ projectsFolder: 'Projects' }, ChangingVault);

    const detail = await service.showProject('Launch', MEMORY);
    expect(detail.memory).toBeNull();
    expect(detail.warnings).toEqual([]);
  });

  itWithPosixPermissions('gives null memory, without waiting on it, for a MEMORY.md that is a FIFO', async () => {
    await writeProjects();
    const memoryFile = join(vaultDir, 'TaskChute/AI/Projects/Project - Launch/MEMORY.md');
    await rm(memoryFile);
    expect(spawnSync('mkfifo', [memoryFile]).status).toBe(0);
    const service = await createService({ projectsFolder: 'Projects' });

    const detail = await service.showProject('Launch', MEMORY);
    expect([detail.memory, detail.warnings]).toEqual([null, []]);
  }, 10_000);

  itWithPosixPermissions('gives null memory and a memory-unreadable warning when MEMORY.md cannot be read', async () => {
    await writeProjects();
    const memoryFile = join(vaultDir, 'TaskChute/AI/Projects/Project - Launch/MEMORY.md');
    await chmod(memoryFile, 0o000);
    const service = await createService({ projectsFolder: 'Projects' });

    try {
      const detail = await service.showProject('Launch', MEMORY);
      expect(detail.memory).toBeNull();
      expect(detail.instructions?.body).toBe('日本語で答える。\n\nテストを先に書く。');
      expect(detail.warnings).toEqual([{
        code: 'memory-unreadable',
        path: 'Projects/Project - Launch.md',
        message: expect.stringMatching(
          /^"TaskChute\/AI\/Projects\/Project - Launch\/MEMORY\.md" could not be read: .*EACCES/,
        ) as string,
      }]);
      const withoutMemory = await service.showProject('Launch');
      expect(['memory' in withoutMemory, withoutMemory.warnings]).toEqual([false, []]);
    } finally {
      await chmod(memoryFile, 0o644);
    }
  });

  itWithPosixPermissions('gives null memory, without a warning, for a room folder that can be listed but not entered', async () => {
    await writeProjects();
    const room = join(vaultDir, 'TaskChute/AI/Projects/Project - Launch');
    await chmod(room, 0o644);
    const service = await createService({ projectsFolder: 'Projects' });

    try {
      const detail = await service.showProject('Launch', MEMORY);
      expect([detail.instructions, detail.memory]).toEqual([null, null]);
      expect(detail.warnings.map(warning => warning.code)).toEqual(['instructions-not-found']);
    } finally {
      await chmod(room, 0o755);
    }
  });

  it('reads a legacy instructions note and finds a project by path, note name or display name, in any case when nothing matches as written', async () => {
    await writeProjects();
    const service = await createService({ goalFeatureEnabled: true, goalsFolder: 'Goals', projectsFolder: 'Projects' });

    for (const query of ['Projects/Sub/Project - Old.md', 'Projects/Sub/Project - Old', 'Project - Old', 'Project - Old.md', 'project - old', '古い形']) {
      const detail = await service.showProject(query);
      expect(detail.project.path).toBe('Projects/Sub/Project - Old.md');
      expect(detail.instructions).toEqual({ path: 'Projects/Sub/Project - Old の指示.md', body: '古い指示' });
      expect(detail.tasks).toEqual([{ taskId: 'tc-task-3', path: 'TaskChute/Tasks/t3.md', name: 't3' }]);
    }
    await expect(service.showProject('Project - Old の指示')).rejects.toThrow('Project not found: "Project - Old の指示"');
  });

  it('gives null instructions with a warning when ai_instructions points nowhere, and null for an emptied room', async () => {
    await writeProjects();
    const service = await createService({ goalFeatureEnabled: true, goalsFolder: 'Goals', projectsFolder: 'Projects' });

    const broken = await service.showProject('Broken');
    expect(broken.instructions).toBeNull();
    expect(broken.warnings.map(w => w.code)).toEqual(['goal-not-found', 'instructions-not-found']);

    const emptied = await service.showProject('Emptied');
    expect(emptied.instructions).toBeNull();
    expect(emptied.warnings).toEqual([]);
  });

  it('fails with the candidates when a name matches two projects', async () => {
    await writeProjects();
    await writeVaultFile('Projects/Other/Launch.md', '---\nstatus: todo\n---\n');
    const service = await createService({ projectsFolder: 'Projects' });

    await expect(service.showProject('Launch')).rejects.toMatchObject({
      name: 'ProjectLookupError',
      candidates: [
        { path: 'Projects/Other/Launch.md', name: 'Launch' },
        { path: 'Projects/Project - Launch.md', name: 'Launch' },
      ],
    });
    expect((await service.showProject('Projects/Other/Launch')).project.path).toBe('Projects/Other/Launch.md');
  });

  it('leaves goals out while the goal feature is off, and carries the goal chain warnings into show', async () => {
    await writeProjects();
    const off = await createService({ goalFeatureEnabled: false, goalsFolder: 'Goals', projectsFolder: 'Projects' });
    const launchOff = await off.showProject('Launch');
    expect(launchOff.goal).toBeNull();
    expect(launchOff.ancestors).toEqual([]);
    expect(launchOff.warnings).toEqual([]);

    await writeVaultFile('Goals/Goal - Top.md', '---\nparent_goal: "[[Goal - Leaf]]"\n---\n');
    const cyclic = await createService({ goalFeatureEnabled: true, goalsFolder: 'Goals', projectsFolder: 'Projects' });
    const launch = await cyclic.showProject('Launch');
    expect(launch.goal).toEqual({ path: 'Goals/Sub/Goal - Leaf.md', name: 'Leaf' });
    expect(launch.ancestors).toEqual([]);
    expect(launch.warnings.map(w => [w.code, w.path])).toEqual([['parent-cycle', 'Goals/Sub/Goal - Leaf.md']]);
  });

  it('uses TaskChute/Projects (or Project in older vaults) when projectsFolder is unset, and warns when it is missing', async () => {
    const none = await createService({});
    expect(await none.listProjects()).toEqual({
      projectsFolder: 'TaskChute/Projects',
      projects: [],
      warnings: [{
        code: 'projects-folder-missing',
        path: 'TaskChute/Projects',
        message: 'Projects folder "TaskChute/Projects" does not exist',
      }],
    });
    await expect(none.showProject('Launch')).rejects.toThrow('Project not found: "Launch" (Projects folder "TaskChute/Projects" does not exist)');

    await writeVaultFile('TaskChute/Project/Project - Legacy.md', '---\nstatus: todo\n---\n');
    const singular = await createService({});
    const listed = await singular.listProjects();
    expect(listed.projectsFolder).toBe('TaskChute/Project');
    expect(listed.projects.map(p => p.path)).toEqual(['TaskChute/Project/Project - Legacy.md']);
    expect(listed.warnings).toEqual([]);
  });

  it('lists a project whose YAML is broken with a warning and defaults', async () => {
    await writeVaultFile('Projects/Project - Bad.md', '---\nstatus: [unclosed\n---\n# Bad\n');
    const service = await createService({ projectsFolder: 'Projects', projectTitlePrefix: '' });

    const listed = await service.listProjects();
    expect(listed.projects).toEqual([expect.objectContaining({ name: 'Project - Bad', status: 'todo', hasInstructions: false })]);
    expect(listed.warnings).toEqual([expect.objectContaining({ code: 'invalid-frontmatter', path: 'Projects/Project - Bad.md' })]);
  });

  it('links tasks and goals to a project when the folders are NFD on disk while the settings are NFC', async () => {
    await writeVaultFile('ゴール/Goal - 上.md', '---\nstatus: todo\n---\n');
    await writeVaultFile('ゴール/Goal - 下.md', '---\nparent_goal: "[[Goal - 上]]"\n---\n');
    await writeVaultFile('プロジェクト/Project - 配布.md', '---\nstatus: todo\ngoal: "[[Goal - 下]]"\n---\n');
    await writeVaultFile('TaskChute/Tasks/t1.md', '---\ntaskId: tc-task-1\nproject: "[[Project - 配布]]"\n---\n');
    await writeVaultFile('TaskChute/Tasks/t2.md', '---\ntaskId: tc-task-2\nproject_path: プロジェクト/Project - 配布.md\n---\n');
    const { goals, projects: service } = await createServices({ goalFeatureEnabled: true, goalsFolder: 'ゴール', projectsFolder: 'プロジェクト' }, NfdDiskVault);

    const detail = await service.showProject('配布');
    expect(detail.project.taskCount).toBe(2);
    expect(detail.tasks.map(task => task.taskId)).toEqual(['tc-task-1', 'tc-task-2']);
    expect(detail.goal?.name).toBe('下');
    expect(detail.ancestors.map(goal => goal.name)).toEqual(['上']);
    expect(detail.warnings).toEqual([]);
    expect((await service.listProjects()).projects.map(project => [project.taskCount, project.goal?.name])).toEqual([[2, '下']]);
    expect((await goals.showGoal('下')).projects.map(project => project.path)).toEqual([detail.project.path]);
  });

  it('links tasks to projects when the projects folder setting differs in case from the disk, as macOS finds it', async () => {
    await writeVaultFile('Projects/Project - A.md', '---\nstatus: todo\n---\n');
    await writeVaultFile('TaskChute/Tasks/t.md', '---\ntaskId: tc-task-t\nproject: "[[Project - A]]"\n---\n');
    const service = await createService({ projectsFolder: 'projects' }, CaseInsensitiveDiskVault);

    expect((await service.listProjects()).projects.map(project => [project.path, project.taskCount])).toEqual([['Projects/Project - A.md', 1]]);
  });

  it('lists the projects and goals in folders that are symlinks inside the vault', async () => {
    await writeVaultFile('.store/Projects/Project - Linked.md', '---\nstatus: todo\n---\n');
    await writeVaultFile('.store/Goals/Goal - Linked.md', '---\nstatus: todo\n---\n');
    await symlink(join(vaultDir, '.store/Projects'), join(vaultDir, 'Projects'));
    await symlink(join(vaultDir, '.store/Goals'), join(vaultDir, 'Goals'));
    const { goals, projects } = await createServices({ goalFeatureEnabled: true, goalsFolder: 'Goals', projectsFolder: 'Projects' });

    expect((await projects.listProjects()).projects.map(project => project.path)).toEqual(['Projects/Project - Linked.md']);
    expect((await goals.loadGoalNotes()).goals.map(goal => goal.path)).toEqual(['Goals/Goal - Linked.md']);
  });

  it('falls back to the project link when project_path names the project in another case, as the plugin does', async () => {
    await writeVaultFile('Projects/Project - A.md', '---\nstatus: todo\n---\n');
    await writeVaultFile('Projects/Project - B.md', '---\nstatus: todo\n---\n');
    await writeVaultFile('TaskChute/Tasks/t.md', '---\ntaskId: tc-task-t\nproject_path: projects/project - a.md\nproject: "[[Project - B]]"\n---\n');
    const service = await createService({ projectsFolder: 'Projects' });

    expect((await service.listProjects()).projects.map(project => [project.name, project.taskCount])).toEqual([['A', 0], ['B', 1]]);
  });

  it('reads a task\'s id as the other tco commands do: taskId trimmed, an empty one missing, taskchuteId not read', async () => {
    await writeVaultFile('Projects/Project - Ids.md', '---\nstatus: todo\n---\n');
    await writeVaultFile('TaskChute/Tasks/a.md', '---\ntaskId: "  tc-task-a  "\nproject: "[[Project - Ids]]"\n---\n');
    await writeVaultFile('TaskChute/Tasks/b.md', '---\ntaskId: ""\ntaskchuteId: tc-task-b\nproject: "[[Project - Ids]]"\n---\n');
    await writeVaultFile('TaskChute/Tasks/c.md', '---\ntaskId: " "\nproject: "[[Project - Ids]]"\n---\n');
    const service = await createService({ projectsFolder: 'Projects' });

    expect((await service.showProject('Ids')).tasks).toEqual([
      { taskId: 'tc-task-a', path: 'TaskChute/Tasks/a.md', name: 'a' },
      { taskId: null, path: 'TaskChute/Tasks/b.md', name: 'b' },
      { taskId: null, path: 'TaskChute/Tasks/c.md', name: 'c' },
    ]);
  });

  it('says why no project has a goal when the goals folder is unset or missing', async () => {
    await writeProjects();
    const unset = await createService({ goalFeatureEnabled: true, projectsFolder: 'Projects' });
    const unsetWarning = { code: 'goals-folder-unset', path: '.obsidian/plugins/taskchute-plus/data.json' };
    expect((await unset.listProjects()).warnings).toEqual([
      expect.objectContaining(unsetWarning),
      expect.objectContaining({ code: 'instructions-not-found', path: 'Projects/Project - Broken.md' }),
    ]);
    expect((await unset.showProject('Launch')).warnings).toEqual([expect.objectContaining(unsetWarning)]);

    const missing = await createService({ goalFeatureEnabled: true, goalsFolder: 'Nowhere', projectsFolder: 'Projects' });
    expect((await missing.listProjects()).warnings.map(w => [w.code, w.path])).toEqual([
      ['goals-folder-missing', 'Nowhere'],
      ['instructions-not-found', 'Projects/Project - Broken.md'],
    ]);
    expect((await missing.showProject('Plain')).warnings).toEqual([expect.objectContaining({ code: 'goals-folder-missing', path: 'Nowhere' })]);
  });
});
