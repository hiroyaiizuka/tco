import {
  hasEffectiveObsidianGoal,
  isScheduledFor,
  minUnreadableMatchDepth,
  nestTaskHierarchy,
  readTaskRelations,
  resolveParentTaskPathWithUnreadable,
  resolveProjectPathWithUnreadable,
  type TaskHierarchyNodeInput,
} from '../../src/services/taskHierarchy';

describe('taskHierarchy', () => {
  describe('isScheduledFor (P2-4: GoalTreeData.isScheduledFor parity)', () => {
    const TODAY = '2026-02-26';
    const TODAY_MILLIS = new Date(2026, 1, 26, 10, 0, 0).getTime();
    const YESTERDAY_MILLIS = new Date(2026, 1, 25, 10, 0, 0).getTime();

    it('matches target_date for one-off tasks and falls back to file creation date when undated', () => {
      expect(isScheduledFor({ target_date: TODAY }, TODAY, YESTERDAY_MILLIS)).toBe(true);
      expect(isScheduledFor({ target_date: '2026-02-27' }, TODAY, TODAY_MILLIS)).toBe(false);
      expect(isScheduledFor({}, TODAY, TODAY_MILLIS)).toBe(true);
      expect(isScheduledFor({}, TODAY, YESTERDAY_MILLIS)).toBe(false);
      expect(isScheduledFor(undefined, TODAY, TODAY_MILLIS)).toBe(true);
    });

    it('evaluates disabled routines with routine_disabled_without_target_date and date bounds', () => {
      // Disabled routine with routine_disabled_without_target_date: true is NOT scheduled
      expect(isScheduledFor({
        isRoutine: true,
        routine_type: 'daily',
        routine_enabled: false,
        routine_disabled_without_target_date: true,
      }, TODAY, TODAY_MILLIS)).toBe(false);

      // Disabled routine without that flag falls back to rule evaluation within start/end
      expect(isScheduledFor({
        isRoutine: true,
        routine_type: 'daily',
        routine_enabled: false,
        routine_start: '2026-02-01',
      }, TODAY, YESTERDAY_MILLIS)).toBe(true);

      // Disabled routine past routine_end is NOT scheduled
      expect(isScheduledFor({
        isRoutine: true,
        routine_type: 'daily',
        routine_enabled: false,
        routine_end: '2026-02-25',
      }, TODAY, YESTERDAY_MILLIS)).toBe(false);

      // Disabled routine with explicit target_date matches only that target_date
      expect(isScheduledFor({
        isRoutine: true,
        routine_type: 'daily',
        routine_enabled: false,
        routine_disabled_without_target_date: true,
        target_date: TODAY,
      }, TODAY, YESTERDAY_MILLIS)).toBe(true);
    });

    it('matches plugin RoutineService weekly weekday rule (ignores routine_weekdays on weekly, keeps it on monthly)', () => {
      // 2026-02-23 is Monday (1), 2026-02-26 is Thursday (4)
      const weeklyFm = {
        isRoutine: true,
        routine_type: 'weekly',
        routine_weekday: 1,
        routine_weekdays: [4],
      };
      expect(isScheduledFor(weeklyFm, '2026-02-23', YESTERDAY_MILLIS)).toBe(true);
      expect(isScheduledFor(weeklyFm, '2026-02-26', YESTERDAY_MILLIS)).toBe(false);

      // Disabled weekly routine without routine_disabled_without_target_date uses the same rule
      expect(isScheduledFor({ ...weeklyFm, routine_enabled: false }, '2026-02-23', YESTERDAY_MILLIS)).toBe(true);
      expect(isScheduledFor({ ...weeklyFm, routine_enabled: false }, '2026-02-26', YESTERDAY_MILLIS)).toBe(false);

      // Monthly routine STILL uses routine_weekdays (2026-02-26 is 4th Thursday)
      expect(isScheduledFor({
        isRoutine: true,
        routine_type: 'monthly',
        routine_week: 4,
        routine_weekdays: [4],
      }, '2026-02-26', YESTERDAY_MILLIS)).toBe(true);
    });
  });

  describe('resolveParentTaskPathWithUnreadable (P2-6 & Round 2 #4)', () => {
    it('computes exact minUnreadableMatchDepth accounting for overlapping path segments', () => {
      expect(minUnreadableMatchDepth('Other/G/H', 'G/H/Deep')).toBe(3);
      expect(minUnreadableMatchDepth('Other/G', 'G/H/Deep')).toBe(3);
      expect(minUnreadableMatchDepth('Secret', 'Deep')).toBe(1);
      expect(minUnreadableMatchDepth('A/B/C/D', 'Deep')).toBe(4);
    });

    it('keeps certain Tier 1 and Tier 2 matches while refusing uncertain Tier 3 guesses including overlapping segments', () => {
      const vaultFiles = [
        'Root.md',
        'TaskChute/Task/Root.md',
        'TaskChute/Task/Parent.md',
        'TaskChute/Task/Child.md',
        'TaskChute/Task/Sub/Deep.md',
      ];

      // Root.md at vault root wins Tier 1 even when Secret/ is unreadable
      expect(resolveParentTaskPathWithUnreadable(
        'TaskChute/Task/Child.md',
        { parent_task: '[[Root]]' },
        vaultFiles,
        ['Secret'],
      )).toBe('Root.md');

      // Same-folder Tier 2 match is certain when vault root was readable (only TaskChute/AI/Logs unreadable)
      expect(resolveParentTaskPathWithUnreadable(
        'TaskChute/Task/Child.md',
        { parent_task: '[[Parent]]' },
        vaultFiles,
        ['TaskChute/AI/Logs'],
      )).toBe('TaskChute/Task/Parent.md');

      // Tier 3 deep match (depth 3) is uncertain when shallower Secret/ (minDepth 1 <= 3) is unreadable -> null
      expect(resolveParentTaskPathWithUnreadable(
        'TaskChute/Task/Child.md',
        { parent_task: '[[Deep]]' },
        vaultFiles,
        ['Secret'],
      )).toBeNull();

      // Tier 1 explicit vault path is always certain even when Secret/ is unreadable
      expect(resolveParentTaskPathWithUnreadable(
        'TaskChute/Task/Child.md',
        { parent_task: '[[TaskChute/Task/Sub/Deep]]' },
        vaultFiles,
        ['Secret'],
      )).toBe('TaskChute/Task/Sub/Deep.md');

      // Tier 3 deep match (depth 3) is certain when unreadable dir is strictly deeper (minDepth 4 > 3)
      expect(resolveParentTaskPathWithUnreadable(
        'TaskChute/Task/Child.md',
        { parent_task: '[[Deep]]' },
        vaultFiles,
        ['A/B/C/D'],
      )).toBe('TaskChute/Task/Sub/Deep.md');

      // Overlapping path segments: Other/G/H + G/H/Deep has minDepth 3 <= 4 (TaskChute/Task/G/H/Deep.md) -> null
      expect(resolveParentTaskPathWithUnreadable(
        'TaskChute/Task/Sub/Linker.md',
        { parent_task: '[[G/H/Deep]]' },
        ['TaskChute/Task/G/H/Deep.md', 'TaskChute/Task/Sub/Linker.md'],
        ['Other/G/H'],
      )).toBeNull();
    });
  });

  describe('resolveProjectPathWithUnreadable & hasEffectiveObsidianGoal (Round 3 #2)', () => {
    const staleProjectFm = { hasBlock: true, frontmatter: { goal: '[[TaskChute/Goals/G]]' } };
    const realProjectFm = { hasBlock: true, frontmatter: { status: 'in-progress' } };
    const readProjectObsidian = async (path: string) => {
      if (path === 'TaskChute/Projects/Stale.md') return staleProjectFm;
      if (path === 'Secret/Real.md') return realProjectFm;
      return null;
    };

    it('holds project fallback when project_path sits inside an unreadable dir, falls back only when absence is certain, and preserves direct own goal', async () => {
      const baseFiles = ['TaskChute/Goals/G.md', 'TaskChute/Projects/Stale.md', 'TaskChute/Task/Memo.md'];
      const memoFm = {
        project_path: 'Secret/Real.md',
        project: '[[TaskChute/Projects/Stale]]',
      };

      // 1. Secret readable & Real.md exists -> uses Real.md (no goal) -> false
      expect(resolveProjectPathWithUnreadable(
        'TaskChute/Task/Memo.md', memoFm, [...baseFiles, 'Secret/Real.md'], [],
      )).toBe('Secret/Real.md');
      await expect(hasEffectiveObsidianGoal({
        taskPath: 'TaskChute/Task/Memo.md',
        frontmatter: memoFm,
        goalsFolder: 'TaskChute/Goals',
        vaultFiles: [...baseFiles, 'Secret/Real.md'],
        unreadableDirs: [],
        readProjectObsidian,
      })).resolves.toBe(false);

      // 2. Secret unreadable -> Real.md missing from vaultFiles, MUST NOT fall back to Stale.md -> null / false
      expect(resolveProjectPathWithUnreadable(
        'TaskChute/Task/Memo.md', memoFm, baseFiles, ['Secret'],
      )).toBeNull();
      await expect(hasEffectiveObsidianGoal({
        taskPath: 'TaskChute/Task/Memo.md',
        frontmatter: memoFm,
        goalsFolder: 'TaskChute/Goals',
        vaultFiles: baseFiles,
        unreadableDirs: ['Secret'],
        readProjectObsidian,
      })).resolves.toBe(false);

      // 3. Secret readable & Real.md deleted -> absence is certain -> falls back to Stale.md -> true
      expect(resolveProjectPathWithUnreadable(
        'TaskChute/Task/Memo.md', memoFm, baseFiles, [],
      )).toBe('TaskChute/Projects/Stale.md');
      await expect(hasEffectiveObsidianGoal({
        taskPath: 'TaskChute/Task/Memo.md',
        frontmatter: memoFm,
        goalsFolder: 'TaskChute/Goals',
        vaultFiles: baseFiles,
        unreadableDirs: [],
        readProjectObsidian,
      })).resolves.toBe(true);

      // 4. Secret unreadable, but task itself has direct goal -> true
      await expect(hasEffectiveObsidianGoal({
        taskPath: 'TaskChute/Task/Memo.md',
        frontmatter: { ...memoFm, goal: '[[TaskChute/Goals/G]]' },
        goalsFolder: 'TaskChute/Goals',
        vaultFiles: baseFiles,
        unreadableDirs: ['Secret'],
        readProjectObsidian,
      })).resolves.toBe(true);
    });

    it.each([
      ['U+0020', ' '],
      ['U+00A0', '\u00a0'],
      ['U+202F', '\u202f'],
    ])('normalizes narrow spaces (%s) in project_path for both readable lookup and unreadable dir matching (Round 4 #2)', async (_label, space) => {
      const baseFiles = ['TaskChute/Goals/G.md', 'TaskChute/Projects/Stale.md', 'TaskChute/Task/Memo.md'];
      const fm = {
        project_path: `Secret${space}Dir/Real.md`,
        project: '[[TaskChute/Projects/Stale]]',
      };
      const readProj = async (path: string) => {
        if (path === 'TaskChute/Projects/Stale.md') return staleProjectFm;
        if (path === 'Secret Dir/Real.md') return realProjectFm;
        return null;
      };

      // Readable: finds Secret Dir/Real.md (no goal) -> false
      expect(resolveProjectPathWithUnreadable(
        'TaskChute/Task/Memo.md', fm, [...baseFiles, 'Secret Dir/Real.md'], [],
      )).toBe('Secret Dir/Real.md');
      await expect(hasEffectiveObsidianGoal({
        taskPath: 'TaskChute/Task/Memo.md',
        frontmatter: fm,
        goalsFolder: 'TaskChute/Goals',
        vaultFiles: [...baseFiles, 'Secret Dir/Real.md'],
        unreadableDirs: [],
        readProjectObsidian: readProj,
      })).resolves.toBe(false);

      // Unreadable Secret Dir: suppresses fallback to Stale.md -> null / false
      expect(resolveProjectPathWithUnreadable(
        'TaskChute/Task/Memo.md', fm, baseFiles, ['Secret Dir'],
      )).toBeNull();
      await expect(hasEffectiveObsidianGoal({
        taskPath: 'TaskChute/Task/Memo.md',
        frontmatter: fm,
        goalsFolder: 'TaskChute/Goals',
        vaultFiles: baseFiles,
        unreadableDirs: ['Secret Dir'],
        readProjectObsidian: readProj,
      })).resolves.toBe(false);
    });
  });

  describe('nestTaskHierarchy', () => {
    const node = (name: string, extra: Partial<TaskHierarchyNodeInput> = {}): TaskHierarchyNodeInput => ({
      filePath: `TaskChute/Task/${name}.md`,
      taskId: `tc-task-${name}`,
      title: name,
      order: null,
      isToday: false,
      parentTaskPath: null,
      ...extra,
    });

    it('sorts siblings by goal_order, then isToday, then Japanese locale title (matching GoalTreeModel.nestTasks)', () => {
      const parentPath = 'TaskChute/Task/Parent.md';
      const { nodes } = nestTaskHierarchy([
        node('Parent'),
        node('うえ', { parentTaskPath: parentPath, isToday: false }),
        node('あい', { parentTaskPath: parentPath, isToday: false }),
        node('今日B', { parentTaskPath: parentPath, isToday: true }),
        node('今日A', { parentTaskPath: parentPath, isToday: true }),
        node('順序2', { parentTaskPath: parentPath, order: 2, isToday: false }),
        node('順序1', { parentTaskPath: parentPath, order: 1, isToday: false }),
      ]);

      expect(nodes.get(parentPath)!.subtasks.map(t => t.title)).toEqual([
        '順序1',
        '順序2',
        '今日A',
        '今日B',
        'あい',
        'うえ',
      ]);
    });

    it('supports multi-level nesting and drops cycles and missing parents', () => {
      const { nodes, effectiveParent } = nestTaskHierarchy([
        node('Root'),
        node('Child', { parentTaskPath: 'TaskChute/Task/Root.md' }),
        node('Grandchild', { parentTaskPath: 'TaskChute/Task/Child.md' }),
        node('LoopA', { parentTaskPath: 'TaskChute/Task/LoopB.md' }),
        node('LoopB', { parentTaskPath: 'TaskChute/Task/LoopA.md' }),
        node('Orphan', { parentTaskPath: 'TaskChute/Task/Missing.md' }),
      ]);

      expect(effectiveParent.get('TaskChute/Task/Child.md')?.filePath).toBe('TaskChute/Task/Root.md');
      expect(effectiveParent.get('TaskChute/Task/Grandchild.md')?.filePath).toBe('TaskChute/Task/Child.md');
      expect(nodes.get('TaskChute/Task/Root.md')!.subtasks.map(t => t.title)).toEqual(['Child']);
      expect(nodes.get('TaskChute/Task/Child.md')!.subtasks.map(t => t.title)).toEqual(['Grandchild']);

      expect(effectiveParent.get('TaskChute/Task/LoopA.md')).toBeNull();
      expect(effectiveParent.get('TaskChute/Task/LoopB.md')).toBeNull();
      expect(nodes.get('TaskChute/Task/LoopA.md')!.subtasks).toEqual([]);
      expect(nodes.get('TaskChute/Task/LoopB.md')!.subtasks).toEqual([]);
      expect(effectiveParent.get('TaskChute/Task/Orphan.md')).toBeNull();
    });
  });

  describe('readTaskRelations: the day an undated subtask was made, as Obsidian\'s file.stat.ctime gives it', () => {
    const TASKS = 'TaskChute/Task';
    const dayStart = new Date(2026, 2, 6).getTime();
    const births: Record<string, number | Error> = {
      あ: 0,
      い: dayStart - 0.6,
      う: Object.assign(new Error('EIO'), { code: 'EIO' }),
      え: dayStart - 0.5,
    };
    const notes: Record<string, string> = {
      [`${TASKS}/Parent.md`]: '---\ntags: [task]\n---\n',
      ...Object.fromEntries(Object.keys(births).map(name => [`${TASKS}/${name}.md`, '---\ntags: [task]\nparent_task: "[[Parent]]"\n---\n'])),
    };
    const vault = {
      readFile: async (path: string) => notes[path],
      listMarkdownFiles: async () => Object.keys(notes),
      listMarkdownFilesPartial: async (dir: string) => ({ files: dir === '' ? Object.keys(notes) : [], unreadableDirs: [] }),
      birthtimeMs: async (path: string) => {
        const birth = births[path.slice(TASKS.length + 1, -'.md'.length)] ?? dayStart;
        if (birth instanceof Error) throw birth;
        return birth;
      },
    };

    it('puts a subtask made today (Math.round of its birth time) first, and one with birth time 0 or none after', async () => {
      const { subtasks } = await readTaskRelations({
        vault,
        pathService: { getTaskFolderPath: () => TASKS },
        targetFilePath: `${TASKS}/Parent.md`,
        dateKey: '2026-03-06',
      });

      expect(subtasks.map(t => t.title)).toEqual(['え', 'あ', 'い', 'う']);
    });
  });
});
