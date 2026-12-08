import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { VaultService } from '../../src/services/VaultService';
import { SettingsService } from '../../src/services/SettingsService';
import { PathService } from '../../src/services/PathService';
import { FrontmatterService } from '../../src/services/FrontmatterService';
import { GoalService } from '../../src/services/GoalService';
import { compareGoals, goalName, readGoalFields } from '../../src/services/goalConfig';

describe('goalConfig helpers', () => {
  it('reads goal frontmatter fields like the plugin (status, due, order, parentLink)', () => {
    expect(readGoalFields({
      parent_goal: '[[Goal - Top|Top]]',
      status: 'completed',
      due: '2026-12-23',
      order: '2',
    })).toEqual({
      parentLink: 'Goal - Top',
      status: 'done',
      due: '2026-12-23',
      order: 2,
    });

    expect(readGoalFields({
      status: 'in_progress',
      due: new Date('2026-07-04T00:00:00.000Z'),
      order: 0,
    })).toEqual({
      parentLink: null,
      status: 'in-progress',
      due: '2026-07-04',
      order: 0,
    });

    // Invalid calendar date (2026-02-31), unknown status, non-numeric order -> safe defaults
    expect(readGoalFields({
      status: 'unknown',
      due: '2026-02-31',
      order: 'not-a-number',
      goal_order: 1, // project/task key, ignored on goal notes
    })).toEqual({
      parentLink: null,
      status: 'todo',
      due: null,
      order: null,
    });
  });

  it('strips goalTitlePrefix and falls back to basename when stripping leaves empty string', () => {
    expect(goalName('Goal - Launch')).toBe('Launch');
    expect(goalName('Goal -   Launch')).toBe('Launch');
    expect(goalName('Goal - ')).toBe('Goal - ');
    expect(goalName('Custom Note')).toBe('Custom Note');
    expect(goalName('Goal - Launch', 'Ｇｏａｌ - ')).toBe('Launch');
    expect(goalName('Goal - Launch', '')).toBe('Goal - Launch');
    // macOS NFD filename with Japanese dakuten prefix
    expect(goalName('ゴール - 達成'.normalize('NFD'), 'ゴール - '.normalize('NFC'))).toBe('達成');
  });

  it('orders goals with compareGoals: ordered first ascending, then unordered by Japanese localeCompare', () => {
    const items = [
      { name: 'わかば', order: null },
      { name: 'あさひ', order: null },
      { name: 'B', order: 2 },
      { name: 'A', order: 1 },
      { name: 'C', order: 2 },
    ];
    expect([...items].sort(compareGoals).map(i => i.name)).toEqual(['A', 'B', 'C', 'あさひ', 'わかば']);
  });
});

describe('GoalService', () => {
  let tempRoot: string;
  let vaultDir: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'tco-goal-service-'));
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
    const frontmatterService = new FrontmatterService(vault);
    return new GoalService(vault, pathService, frontmatterService, settingsService);
  }

  it('returns goalFeature "off" and empty goals when goalFeatureEnabled is false', async () => {
    await writeVaultFile('Goals/Goal - Alpha.md', '---\nstatus: todo\n---\n');
    const service = await createGoalService({ goalFeatureEnabled: false, goalsFolder: 'Goals' });

    expect(await service.listGoals()).toEqual({
      goalFeature: 'off',
      goalsFolder: 'Goals',
      goals: [],
      warnings: [],
    });
    expect(await service.buildGoalTree()).toEqual({
      goalFeature: 'off',
      goalsFolder: 'Goals',
      goals: [],
      warnings: [],
    });
  });

  it('returns warning when goalFeatureEnabled is on but goalsFolder is unset', async () => {
    const service = await createGoalService({ goalFeatureEnabled: true, goalsFolder: null });
    const result = await service.listGoals();

    expect(result.goalFeature).toBe('on');
    expect(result.goalsFolder).toBeNull();
    expect(result.goals).toEqual([]);
    expect(result.warnings).toEqual([
      expect.objectContaining({ code: 'goals-folder-unset' }),
    ]);
  });

  it('returns warning when goalsFolder does not exist yet', async () => {
    const service = await createGoalService({ goalFeatureEnabled: true, goalsFolder: 'TaskChute/Goals' });
    const result = await service.listGoals();

    expect(result.goalFeature).toBe('on');
    expect(result.goalsFolder).toBe('TaskChute/Goals');
    expect(result.goals).toEqual([]);
    expect(result.warnings).toEqual([
      expect.objectContaining({ code: 'goals-folder-missing', path: 'TaskChute/Goals' }),
    ]);
  });

  it('loads goals recursively, builds tree in compareGoals order, and handles due dates including invalid 2/31', async () => {
    await writeVaultFile('Goals/Goal - Top B.md', '---\nstatus: in-progress\ndue: 2026-12-31\norder: 2\n---\n');
    await writeVaultFile('Goals/Goal - Top A.md', '---\nstatus: completed\ndue: 2026-02-31\norder: 1\ngoal_order: 99\n---\n');
    await writeVaultFile('Goals/Sub/Goal - Child 2.md', '---\nparent_goal: "[[Goal - Top A]]"\nstatus: todo\n---\n');
    await writeVaultFile('Goals/Sub/Goal - Child 1.md', '---\nparent_goal: "[[Goals/Goal - Top A]]"\nstatus: todo\norder: 1\n---\n');
    await writeVaultFile('Goals/Goal - Unordered.md', '---\nstatus: todo\ngoal_order: 0\n---\n');

    const service = await createGoalService({ goalFeatureEnabled: true, goalsFolder: 'Goals' });
    const list = await service.listGoals();

    expect(list.warnings).toEqual([]);
    // Ordered goals (1, 1, 2) first, then unordered by localeCompare('ja')
    expect(list.goals.map(g => g.name)).toEqual(['Child 1', 'Top A', 'Top B', 'Child 2', 'Unordered']);
    expect(list.goals.find(g => g.name === 'Top A')).toMatchObject({
      path: 'Goals/Goal - Top A.md',
      status: 'done',
      due: null, // 2026-02-31 rejected (not rolled over to 2026-03-03)
      order: 1,
      parent: null,
    });
    expect(list.goals.find(g => g.name === 'Top B')).toMatchObject({
      status: 'in-progress',
      due: '2026-12-31',
      order: 2,
    });

    const tree = await service.buildGoalTree();
    expect(tree.goals.map(g => g.name)).toEqual(['Top A', 'Top B', 'Unordered']);
    expect(tree.goals[0].children.map(c => c.name)).toEqual(['Child 1', 'Child 2']);
    expect(tree.goals[0].children[0].parent).toEqual({ path: 'Goals/Goal - Top A.md', name: 'Top A' });
  });

  it('places missing, outside-folder, self-referencing, and cyclic parents at root with warnings without looping', async () => {
    await writeVaultFile('Other/Note.md', '# Not a goal\n');
    await writeVaultFile('Goals/Goal - Missing.md', '---\nparent_goal: "[[Does Not Exist]]"\n---\n');
    await writeVaultFile('Goals/Goal - Outside.md', '---\nparent_goal: "[[Note]]"\n---\n');
    await writeVaultFile('Goals/Goal - Self.md', '---\nparent_goal: "[[Goal - Self]]"\n---\n');
    await writeVaultFile('Goals/Goal - Loop A.md', '---\nparent_goal: "[[Goal - Loop B]]"\norder: 1\n---\n');
    await writeVaultFile('Goals/Goal - Loop B.md', '---\nparent_goal: "[[Goal - Loop A]]"\norder: 2\n---\n');
    await writeVaultFile('Goals/Goal - Under Loop.md', '---\nparent_goal: "[[Goal - Loop A]]"\n---\n');

    const service = await createGoalService({ goalFeatureEnabled: true, goalsFolder: 'Goals' });
    const tree = await service.buildGoalTree();

    // Missing, Outside, Self, Loop A, Loop B are all roots; Under Loop stays under Loop A
    expect(tree.goals.map(g => g.name)).toEqual(['Loop A', 'Loop B', 'Missing', 'Outside', 'Self']);
    expect(tree.goals[0].children.map(c => c.name)).toEqual(['Under Loop']);
    expect(tree.goals.every(g => g.parent === null)).toBe(true);

    expect(tree.warnings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'parent-not-found', path: 'Goals/Goal - Missing.md' }),
      expect.objectContaining({ code: 'parent-outside-goals-folder', path: 'Goals/Goal - Outside.md' }),
      expect.objectContaining({ code: 'parent-self', path: 'Goals/Goal - Self.md' }),
      expect.objectContaining({ code: 'parent-cycle', path: 'Goals/Goal - Loop A.md' }),
      expect.objectContaining({ code: 'parent-cycle', path: 'Goals/Goal - Loop B.md' }),
    ]));
    expect(tree.warnings.find(w => w.path === 'Goals/Goal - Under Loop.md')).toBeUndefined();
  });

  it('counts linked projects (skipping project-instructions) and effective task goals (own > project)', async () => {
    await writeVaultFile('Goals/Goal - Alpha.md', '---\norder: 1\n---\n');
    await writeVaultFile('Goals/Goal - Beta.md', '---\norder: 2\n---\n');

    // Projects
    await writeVaultFile('Projects/Project - P1.md', '---\ngoal: "[[Goal - Alpha]]"\n---\n');
    await writeVaultFile('Projects/Project - P2.md', '---\ngoal: "[[Goal - Beta]]"\n---\n');
    // AI instructions note in Projects folder must NOT be counted as a project
    await writeVaultFile('Projects/Project - P1 の指示.md', '---\ntaskchute_kind: project-instructions\ngoal: "[[Goal - Alpha]]"\n---\n');

    // Tasks
    // 1. Direct goal -> Alpha
    await writeVaultFile('TaskChute/Tasks/t1.md', '---\ntaskId: tc-task-1\ngoal: "[[Goal - Alpha]]"\n---\n');
    // 2. Inherited from P1 via [[Project - P1]] -> Alpha
    await writeVaultFile('TaskChute/Tasks/t2.md', '---\ntaskId: tc-task-2\nproject: "[[Project - P1]]"\n---\n');
    // 3. Inherited from P2 via project_path -> Beta
    await writeVaultFile('TaskChute/Tasks/t3.md', '---\ntaskId: tc-task-3\nproject_path: "Projects/Project - P2.md"\n---\n');
    // 4. Own goal (Beta) overrides project goal (P1 -> Alpha) -> Beta
    await writeVaultFile('TaskChute/Tasks/t4.md', '---\ntaskId: tc-task-4\ngoal: "[[Goal - Beta]]"\nproject: "[[Project - P1]]"\n---\n');
    // 5. Broken own goal falls back to project goal (P1 -> Alpha) -> Alpha
    await writeVaultFile('TaskChute/Tasks/t5.md', '---\ntaskId: tc-task-5\ngoal: "[[Missing Goal]]"\nproject: "[[Project - P1]]"\n---\n');
    // 6. Goal pointing outside goalsFolder -> ignored (not counted)
    await writeVaultFile('Other/NotAGoal.md', '# Other\n');
    await writeVaultFile('TaskChute/Tasks/t6.md', '---\ntaskId: tc-task-6\ngoal: "[[NotAGoal]]"\n---\n');

    const service = await createGoalService({
      goalFeatureEnabled: true,
      goalsFolder: 'Goals',
      projectsFolder: 'Projects',
    });

    const listed = await service.listGoals();
    expect(listed.goals).toEqual([
      expect.objectContaining({ name: 'Alpha', projectCount: 1, taskCount: 3 }),
      expect.objectContaining({ name: 'Beta', projectCount: 1, taskCount: 2 }),
    ]);

    // Direct resolveTaskGoal checks for LEV-465 / LEV-467 reuse
    const t2Resolved = await service.resolveTaskGoal('TaskChute/Tasks/t2.md', { project: '[[Project - P1]]' });
    expect(t2Resolved).toMatchObject({
      source: 'project',
      projectPath: 'Projects/Project - P1.md',
      goal: { path: 'Goals/Goal - Alpha.md', name: 'Alpha' },
    });

    const t4Resolved = await service.resolveTaskGoal('TaskChute/Tasks/t4.md', {
      goal: '[[Goal - Beta]]',
      project: '[[Project - P1]]',
    });
    expect(t4Resolved).toMatchObject({
      source: 'task',
      projectPath: 'Projects/Project - P1.md',
      goal: { path: 'Goals/Goal - Beta.md', name: 'Beta' },
    });

    const t6Resolved = await service.resolveTaskGoal('TaskChute/Tasks/t6.md', { goal: '[[NotAGoal]]' });
    expect(t6Resolved).toBeNull();

    // Reusing preloaded goal notes yields the same result
    const preloaded = await service.loadGoalNotes();
    expect(await service.resolveTaskGoal('TaskChute/Tasks/t2.md', { project: '[[Project - P1]]' }, preloaded)).toEqual(t2Resolved);
  });

  it('emits invalid-frontmatter warning on broken YAML and still lists the goal with defaults', async () => {
    await writeVaultFile('Goals/Goal - Broken.md', '---\nstatus: [unclosed\n---\n# Broken\n');
    const service = await createGoalService({ goalFeatureEnabled: true, goalsFolder: 'Goals' });

    const list = await service.listGoals();
    expect(list.goals).toEqual([
      {
        path: 'Goals/Goal - Broken.md',
        name: 'Broken',
        parent: null,
        status: 'todo',
        due: null,
        order: null,
        projectCount: 0,
        taskCount: 0,
      },
    ]);
    expect(list.warnings).toEqual([
      expect.objectContaining({ code: 'invalid-frontmatter', path: 'Goals/Goal - Broken.md' }),
    ]);
  });
});
