import {
  isScheduledFor,
  nestTaskHierarchy,
  resolveParentTaskPathWithUnreadable,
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
  });

  describe('resolveParentTaskPathWithUnreadable (P2-6)', () => {
    it('keeps certain Tier 1 and Tier 2 matches while refusing uncertain Tier 3 guesses', () => {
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
});
