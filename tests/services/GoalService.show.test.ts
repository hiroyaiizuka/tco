import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { VaultService } from '../../src/services/VaultService';
import { SettingsService } from '../../src/services/SettingsService';
import { PathService } from '../../src/services/PathService';
import { FrontmatterService } from '../../src/services/FrontmatterService';
import { GoalService } from '../../src/services/GoalService';
import { GoalLookupError } from '../../src/services/goalLookup';

describe('GoalService.find / showGoal', () => {
  let tempRoot: string;
  let vaultDir: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'tco-goal-show-'));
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

  async function createGoalService(settings: Record<string, unknown>): Promise<GoalService> {
    await writeVaultFile('.obsidian/plugins/taskchute-plus/data.json', JSON.stringify(settings, null, 2));
    const vault = new VaultService(vaultDir);
    const settingsService = new SettingsService(vault);
    await settingsService.loadSettings();
    const pathService = new PathService(settingsService.getSettings(), vault);
    return new GoalService(vault, pathService, new FrontmatterService(vault), settingsService);
  }

  async function lookupError(promise: Promise<unknown>): Promise<GoalLookupError> {
    try {
      await promise;
    } catch (err) {
      if (err instanceof GoalLookupError) return err;
      throw err;
    }
    throw new Error('expected a GoalLookupError');
  }

  const goalBody = [
    '# G',
    '',
    '### 目的',
    '売上を伸ばす',
    '',
    '### 達成ライン',
    '月 100 件',
    '',
    '## メモ',
    'memo',
    '',
  ].join('\n');

  async function writeGoalTreeVault(): Promise<void> {
    await writeVaultFile('Goals/Goal - Top.md', '---\nstatus: in-progress\n---\n## 目的\nTop purpose\n');
    await writeVaultFile('Goals/Goal - Mid.md', '---\nparent_goal: "[[Goal - Top]]"\n---\n');
    await writeVaultFile(
      'Goals/Goal - G.md',
      `---\nparent_goal: "[[Goal - Mid]]"\nstatus: in-progress\ndue: 2026-12-31\norder: 2\n---\n${goalBody}`,
    );
    await writeVaultFile('Goals/Sub/Goal - Child B.md', '---\nparent_goal: "[[Goal - G]]"\n---\n');
    await writeVaultFile('Goals/Sub/Goal - Child A.md', '---\nparent_goal: "[[Goal - G]]"\nstatus: done\norder: 1\n---\n');
    await writeVaultFile('Goals/Goal - G2.md', '---\nstatus: todo\n---\n');

    await writeVaultFile('Projects/Project - P.md', '---\ngoal: "[[Goal - G]]"\nstatus: in-progress\ngoal_order: 2\n---\n');
    await writeVaultFile('Projects/Project - Q.md', '---\ngoal: "[[Goal - G]]"\ntitle: "Project - 品質"\ngoal_order: 1\n---\n');
    await writeVaultFile('Projects/Project - P の指示.md', '---\ntaskchute_kind: project-instructions\ngoal: "[[Goal - G]]"\n---\n');
    await writeVaultFile('Projects/Project - Other.md', '---\ngoal: "[[Goal - G2]]"\n---\n');

    await writeVaultFile('TaskChute/Tasks/inherit-1.md', '---\ntaskId: tc-task-i1\ntitle: 受け継ぎ 1\nproject: "[[Project - P]]"\n---\n');
    await writeVaultFile('TaskChute/Tasks/inherit-2.md', '---\ntaskId: tc-task-i2\nproject: "[[Project - P]]"\n---\n');
    await writeVaultFile('TaskChute/Tasks/other-goal.md', '---\ntaskId: tc-task-o1\ngoal: "[[Goal - G2]]"\nproject: "[[Project - P]]"\n---\n');
    await writeVaultFile('TaskChute/Tasks/direct.md', '---\ntaskId: tc-task-d1\ngoal: "[[Goal - G]]"\n---\n');
    await writeVaultFile(
      'TaskChute/Tasks/direct-with-project.md',
      '---\ngoal: "[[Goal - G]]"\nproject_path: "Projects/Project - Other.md"\n---\n',
    );
    await writeVaultFile('TaskChute/Tasks/unrelated.md', '---\ntaskId: tc-task-u1\n---\n');
  }

  it('shows the goal, its sections, ancestors top-down, children, linked projects, and tasks by effective goal', async () => {
    await writeGoalTreeVault();
    const service = await createGoalService({ goalFeatureEnabled: true, goalsFolder: 'Goals', projectsFolder: 'Projects' });

    expect(await service.showGoal('G')).toEqual({
      goal: {
        path: 'Goals/Goal - G.md',
        name: 'G',
        parent: { path: 'Goals/Goal - Mid.md', name: 'Mid' },
        status: 'in-progress',
        due: '2026-12-31',
        order: 2,
      },
      purpose: '売上を伸ばす',
      successLine: '月 100 件',
      body: goalBody,
      ancestors: [
        { path: 'Goals/Goal - Top.md', name: 'Top' },
        { path: 'Goals/Goal - Mid.md', name: 'Mid' },
      ],
      children: [
        {
          path: 'Goals/Sub/Goal - Child A.md',
          name: 'Child A',
          parent: { path: 'Goals/Goal - G.md', name: 'G' },
          status: 'done',
          due: null,
          order: 1,
        },
        {
          path: 'Goals/Sub/Goal - Child B.md',
          name: 'Child B',
          parent: { path: 'Goals/Goal - G.md', name: 'G' },
          status: 'todo',
          due: null,
          order: null,
        },
      ],
      projects: [
        { path: 'Projects/Project - Q.md', name: '品質', status: 'todo' },
        { path: 'Projects/Project - P.md', name: 'P', status: 'in-progress' },
      ],
      tasks: [
        { taskId: 'tc-task-d1', path: 'TaskChute/Tasks/direct.md', name: 'direct', source: 'task', projectPath: null },
        {
          taskId: null,
          path: 'TaskChute/Tasks/direct-with-project.md',
          name: 'direct-with-project',
          source: 'task',
          projectPath: 'Projects/Project - Other.md',
        },
        {
          taskId: 'tc-task-i2',
          path: 'TaskChute/Tasks/inherit-2.md',
          name: 'inherit-2',
          source: 'project',
          projectPath: 'Projects/Project - P.md',
        },
        {
          taskId: 'tc-task-i1',
          path: 'TaskChute/Tasks/inherit-1.md',
          name: '受け継ぎ 1',
          source: 'project',
          projectPath: 'Projects/Project - P.md',
        },
      ],
      warnings: [],
    });

    const top = await service.showGoal('Goal - Top');
    expect(top.ancestors).toEqual([]);
    expect(top.purpose).toBe('Top purpose');
    expect(top.successLine).toBe('');
    expect(top.children.map(child => child.name)).toEqual(['Mid']);
    expect(top.projects).toEqual([]);
    expect(top.tasks).toEqual([]);

    // goal list counts come from the same links
    const listed = await service.listGoals();
    expect(listed.goals.find(goal => goal.name === 'G')).toMatchObject({ projectCount: 2, taskCount: 4 });
    expect(listed.goals.find(goal => goal.name === 'G2')).toMatchObject({ projectCount: 1, taskCount: 1 });
  });

  it('finds a goal by vault path (with or without .md), note name, or display name', async () => {
    await writeGoalTreeVault();
    const service = await createGoalService({ goalFeatureEnabled: true, goalsFolder: 'Goals' });

    for (const query of ['Goals/Goal - G.md', 'Goals/Goal - G', 'Goal - G', 'G']) {
      expect((await service.find(query)).path).toBe('Goals/Goal - G.md');
    }
    expect((await service.find('Goals/Sub/Goal - Child A.md')).name).toBe('Child A');
  });

  it('refuses a query that names two goals, listing both as candidates, and one that names none', async () => {
    await writeVaultFile('Goals/Goal - Launch.md', '---\nstatus: todo\n---\n');
    await writeVaultFile('Goals/Sub/Goal - Launch.md', '---\nstatus: todo\n---\n');
    const service = await createGoalService({ goalFeatureEnabled: true, goalsFolder: 'Goals' });

    const ambiguous = await lookupError(service.showGoal('Launch'));
    expect(ambiguous.message).toBe(
      '"Launch" matches 2 goals; pass one of their paths: Goals/Goal - Launch.md, Goals/Sub/Goal - Launch.md',
    );
    expect(ambiguous.candidates).toEqual([
      { path: 'Goals/Goal - Launch.md', name: 'Launch' },
      { path: 'Goals/Sub/Goal - Launch.md', name: 'Launch' },
    ]);
    expect((await service.showGoal('Goals/Sub/Goal - Launch')).goal.path).toBe('Goals/Sub/Goal - Launch.md');

    const missing = await lookupError(service.showGoal('Nope'));
    expect(missing.message).toBe('Goal not found: "Nope"');
    expect(missing.candidates).toEqual([]);
  });

  it('refuses when the goal feature is off, and names an unset goalsFolder', async () => {
    await writeVaultFile('Goals/Goal - G.md', '---\nstatus: todo\n---\n');
    const off = await createGoalService({ goalFeatureEnabled: false, goalsFolder: 'Goals' });
    expect((await lookupError(off.showGoal('G'))).message)
      .toBe('Goal feature is off (goalFeatureEnabled is not enabled in plugin settings).');

    const unset = await createGoalService({ goalFeatureEnabled: true, goalsFolder: null });
    expect((await lookupError(unset.showGoal('G'))).message)
      .toBe('Goal not found: "G" (goalFeatureEnabled is on, but goalsFolder is not set in .obsidian/plugins/taskchute-plus/data.json)');
  });

  it('stops the ancestors where the goal tree cuts a parent loop, with the warnings about that path only', async () => {
    await writeVaultFile('Goals/Goal - A.md', '---\nparent_goal: "[[Goal - B]]"\n---\n');
    await writeVaultFile('Goals/Goal - B.md', '---\nparent_goal: "[[Goal - A]]"\n---\n');
    await writeVaultFile('Goals/Goal - D.md', '---\nparent_goal: "[[Goal - A]]"\n---\n');
    await writeVaultFile('Goals/Goal - Lost.md', '---\nparent_goal: "[[Ghost]]"\n---\n');
    const service = await createGoalService({ goalFeatureEnabled: true, goalsFolder: 'Goals' });

    const d = await service.showGoal('D');
    expect(d.ancestors).toEqual([{ path: 'Goals/Goal - A.md', name: 'A' }]);
    expect(d.warnings).toEqual([expect.objectContaining({ code: 'parent-cycle', path: 'Goals/Goal - A.md' })]);

    const a = await service.showGoal('A');
    expect(a.goal.parent).toBeNull();
    expect(a.ancestors).toEqual([]);
    expect(a.children.map(child => child.name)).toEqual(['D']);
    expect(a.warnings).toEqual([expect.objectContaining({ code: 'parent-cycle', path: 'Goals/Goal - A.md' })]);

    const lost = await service.showGoal('Lost');
    expect(lost.warnings).toEqual([expect.objectContaining({ code: 'parent-not-found', path: 'Goals/Goal - Lost.md' })]);
  });

  it('shows a goal whose frontmatter is broken YAML, with its body and sections', async () => {
    await writeVaultFile('Goals/Goal - Broken.md', '---\nstatus: [unclosed\n---\n## Purpose\nStill readable\n');
    const service = await createGoalService({ goalFeatureEnabled: true, goalsFolder: 'Goals' });

    const shown = await service.showGoal('Broken');
    expect(shown.body).toBe('## Purpose\nStill readable\n');
    expect(shown.purpose).toBe('Still readable');
    expect(shown.warnings).toEqual([expect.objectContaining({ code: 'invalid-frontmatter' })]);
  });

  it('reads a goal note saved with a byte order mark and no frontmatter like Obsidian does', async () => {
    await writeVaultFile('Goals/Goal - Bom.md', '\uFEFF# 目的\n売上\n# 達成ライン\n10 件\n');
    const service = await createGoalService({ goalFeatureEnabled: true, goalsFolder: 'Goals' });

    const shown = await service.showGoal('Bom');
    expect(shown.purpose).toBe('売上');
    expect(shown.successLine).toBe('10 件');
    expect(shown.body).toBe('# 目的\n売上\n# 達成ライン\n10 件\n');
  });

  it('writes nothing to the vault', async () => {
    await writeGoalTreeVault();
    const service = await createGoalService({ goalFeatureEnabled: true, goalsFolder: 'Goals' });
    const before = await readdir(vaultDir, { recursive: true });

    await service.showGoal('G');
    await lookupError(service.showGoal('Nope'));

    expect(await readdir(vaultDir, { recursive: true })).toEqual(before);
  });
});
