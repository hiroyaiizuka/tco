import {
  assertNoParentTaskCycle,
  inheritedParentProject,
  nestTaskHierarchy,
  parentTaskLink,
  parentTaskUpdates,
  parentTaskValue,
  readParentTaskPath,
  type ResolvedParentTask,
  type TaskHierarchyNodeInput,
} from '../../src/services/taskParent';

describe('taskParent', () => {
  describe('readParentTaskPath', () => {
    const vaultFiles = [
      'TaskChute/Task/Parent.md',
      'TaskChute/Task/Child.md',
      'TaskChute/Task/Sub/Nested.md',
      'Archive/Parent.md',
    ];

    it('resolves valid wikilinks and ignores missing, non-string, or self links', () => {
      expect(readParentTaskPath('TaskChute/Task/Child.md', { parent_task: '[[TaskChute/Task/Parent]]' }, vaultFiles))
        .toBe('TaskChute/Task/Parent.md');
      expect(readParentTaskPath('TaskChute/Task/Child.md', { parent_task: '[[Nested]]' }, vaultFiles))
        .toBe('TaskChute/Task/Sub/Nested.md');
      expect(readParentTaskPath('TaskChute/Task/Child.md', { parent_task: '[[Nested|alias]]' }, vaultFiles))
        .toBe('TaskChute/Task/Sub/Nested.md');
      expect(readParentTaskPath('TaskChute/Task/Child.md', { parent_task: '[[Gone]]' }, vaultFiles)).toBeNull();
      expect(readParentTaskPath('TaskChute/Task/Parent.md', { parent_task: '[[TaskChute/Task/Parent]]' }, vaultFiles))
        .toBeNull();
      expect(readParentTaskPath('TaskChute/Task/Child.md', { parent_task: 123 }, vaultFiles)).toBeNull();
      expect(readParentTaskPath('TaskChute/Task/Child.md', {}, vaultFiles)).toBeNull();
      expect(readParentTaskPath('TaskChute/Task/Child.md', undefined, vaultFiles)).toBeNull();
    });
  });

  describe('parentTaskLink & parentTaskValue', () => {
    it('uses the shortest bare basename when unique in the vault', () => {
      const vaultFiles = ['TaskChute/Task/Parent.md', 'TaskChute/Task/Child.md'];
      const val = parentTaskValue('TaskChute/Task/Parent.md', 'TaskChute/Task/Child.md', vaultFiles);
      expect(val.value).toBe('[[Parent]]');
      expect(val.lines).toEqual(['parent_task: "[[Parent]]"']);
    });

    it('uses the vault-relative path when another note shares the parent basename (including the new child itself)', () => {
      expect(parentTaskLink(
        'TaskChute/Task/Parent.md',
        'TaskChute/Task/Child.md',
        ['TaskChute/Task/Parent.md', 'TaskChute/Task/Child.md', 'Archive/parent.md'],
      )).toBe('[[TaskChute/Task/Parent]]');

      // New child not yet on disk shares parent's basename in another folder:
      expect(parentTaskLink(
        'TaskChute/Task/Sub/Same.md',
        'TaskChute/Task/Same.md',
        ['TaskChute/Task/Sub/Same.md'],
      )).toBe('[[TaskChute/Task/Sub/Same]]');
    });

    it('rejects self-link with conflict', () => {
      expect(() => parentTaskLink('TaskChute/Task/A.md', 'TaskChute/Task/A.md', ['TaskChute/Task/A.md']))
        .toThrow('A task cannot be its own parent.');
    });

    it.each([
      ['TaskChute/Task/C#.md', '#'],
      ['TaskChute/Task/A|B.md', '|'],
      ['TaskChute/Task/ Lead.md', 'leading space'],
      ['TaskChute/Task/Trail .md', 'trailing space'],
    ])('rejects unlinkable parent filename (%s) with conflict', parentPath => {
      const vaultFiles = [parentPath, 'TaskChute/Task/Child.md'];
      expect(() => parentTaskLink(parentPath, 'TaskChute/Task/Child.md', vaultFiles))
        .toThrow(/A link to .* would not lead back to it/);
    });
  });

  describe('parentTaskUpdates', () => {
    const vaultFiles = ['TaskChute/Task/Parent.md', 'TaskChute/Task/Other.md', 'TaskChute/Task/Child.md'];
    const parent: ResolvedParentTask = {
      taskId: 'tc-task-parent',
      title: 'Parent',
      filePath: 'TaskChute/Task/Parent.md',
      frontmatter: { taskId: 'tc-task-parent' },
    };

    it('is idempotent when obsidian frontmatter already resolves to the same parent', () => {
      expect(parentTaskUpdates(
        { parent, vaultFiles },
        'TaskChute/Task/Child.md',
        { parent_task: '[[TaskChute/Task/Parent]]' },
      )).toEqual([]);
    });

    it('removes parent_task on --no-parent even for broken or non-string values, and no-ops when absent', () => {
      expect(parentTaskUpdates({ parent: null }, 'TaskChute/Task/Child.md', { parent_task: '[[gone]]' }))
        .toEqual([['parent_task', undefined]]);
      expect(parentTaskUpdates({ parent: null }, 'TaskChute/Task/Child.md', { parent_task: 42 }))
        .toEqual([['parent_task', undefined]]);
      expect(parentTaskUpdates({ parent: null }, 'TaskChute/Task/Child.md', {}))
        .toEqual([]);
    });
  });

  describe('assertNoParentTaskCycle', () => {
    function makeVault(notes: Record<string, string>) {
      return {
        readFile: async (path: string) => {
          const content = notes[path];
          if (content === undefined) throw new Error(`Missing: ${path}`);
          return content;
        },
      };
    }

    it('rejects self-reference, 2-node cycles, and 3-node cycles', async () => {
      const notes = {
        'TaskChute/Task/A.md': '---\ntaskId: tc-task-a\n---\n',
        'TaskChute/Task/B.md': '---\ntaskId: tc-task-b\nparent_task: "[[A]]"\n---\n',
        'TaskChute/Task/C.md': '---\ntaskId: tc-task-c\nparent_task: "[[B]]"\n---\n',
      };
      const files = Object.keys(notes);
      const vault = makeVault(notes);

      await expect(assertNoParentTaskCycle(vault, 'TaskChute/Task/A.md', 'TaskChute/Task/A.md', files, files))
        .rejects.toThrow('A task cannot be its own parent.');
      await expect(assertNoParentTaskCycle(vault, 'TaskChute/Task/A.md', 'TaskChute/Task/B.md', files, files))
        .rejects.toThrow('A task cannot sit under itself or a subtask below it.');
      await expect(assertNoParentTaskCycle(vault, 'TaskChute/Task/A.md', 'TaskChute/Task/C.md', files, files))
        .rejects.toThrow('A task cannot sit under itself or a subtask below it.');
    });

    it('allows multi-level nesting (parent -> child -> grandchild) and terminates on unrelated existing loops', async () => {
      const notes = {
        'TaskChute/Task/Root.md': '---\ntaskId: tc-task-r\n---\n',
        'TaskChute/Task/Child.md': '---\ntaskId: tc-task-c\nparent_task: "[[Root]]"\n---\n',
        'TaskChute/Task/Grand.md': '---\ntaskId: tc-task-g\n---\n',
        'TaskChute/Task/Loop1.md': '---\ntaskId: tc-task-l1\nparent_task: "[[Loop2]]"\n---\n',
        'TaskChute/Task/Loop2.md': '---\ntaskId: tc-task-l2\nparent_task: "[[Loop1]]"\n---\n',
        'TaskChute/Task/Tail.md': '---\ntaskId: tc-task-t\nparent_task: "[[Loop1]]"\n---\n',
      };
      const files = Object.keys(notes);
      const vault = makeVault(notes);

      await expect(assertNoParentTaskCycle(vault, 'TaskChute/Task/Grand.md', 'TaskChute/Task/Child.md', files, files))
        .resolves.toBeUndefined();
      // Unrelated loop Loop1 <-> Loop2 does not hang or falsely reject Grand -> Tail
      await expect(assertNoParentTaskCycle(vault, 'TaskChute/Task/Grand.md', 'TaskChute/Task/Tail.md', files, files))
        .resolves.toBeUndefined();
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

  describe('inheritedParentProject', () => {
    it('keeps parent project string when it still resolves from child, or falls back to shortestLinktext', () => {
      const vaultFiles = ['TaskChute/Projects/Project - Alpha.md', 'TaskChute/Task/Parent.md'];
      const parent: ResolvedParentTask = {
        taskId: 'tc-task-p',
        title: 'Parent',
        filePath: 'TaskChute/Task/Parent.md',
        frontmatter: { project: '[[Project - Alpha]]' },
      };
      expect(inheritedParentProject(parent, 'TaskChute/Task/Child.md', vaultFiles))
        .toBe('[[Project - Alpha]]');

      // Child has the same basename as the project note -> must disambiguate to vault path
      expect(inheritedParentProject(parent, 'TaskChute/Task/Project - Alpha.md', vaultFiles))
        .toBe('[[TaskChute/Projects/Project - Alpha]]');

      // Parent only has project_path
      const withPathOnly: ResolvedParentTask = {
        ...parent,
        frontmatter: { project_path: 'TaskChute/Projects/Project - Alpha.md' },
      };
      expect(inheritedParentProject(withPathOnly, 'TaskChute/Task/Child.md', vaultFiles))
        .toBe('[[Project - Alpha]]');

      // Unresolved plain string project is copied as-is
      const plainProject: ResolvedParentTask = {
        ...parent,
        frontmatter: { project: 'ExternalProj' },
      };
      expect(inheritedParentProject(plainProject, 'TaskChute/Task/Child.md', vaultFiles))
        .toBe('ExternalProj');
    });
  });
});
