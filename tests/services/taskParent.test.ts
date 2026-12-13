import {
  assertNewChildDoesNotBreakAncestorLinks,
  assertNoParentTaskCycle,
  assertObsidianEditTarget,
  inheritedParentProject,
  parentTaskLink,
  parentTaskUpdates,
  parentTaskValue,
  readParentTaskPath,
  type ResolvedParentTask,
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
      ['TaskChute/Task/A^B.md', '^'],
      ['TaskChute/Task/A[B].md', '[ and ]'],
      ['TaskChute/Task/X].md', ']'],
      ['TaskChute/Task/[Y.md', '['],
      ['TaskChute/Task/ Lead.md', 'leading space'],
      ['TaskChute/Task/Trail .md', 'trailing space'],
    ])('rejects unlinkable parent filename (%s: %s) with conflict', parentPath => {
      const vaultFiles = [parentPath, 'TaskChute/Task/Child.md'];
      expect(() => parentTaskLink(parentPath, 'TaskChute/Task/Child.md', vaultFiles))
        .toThrow(/A link to .* would not lead back to it/);
    });
  });

  describe('assertObsidianEditTarget', () => {
    it('accepts valid Obsidian YAML 1.2 taskId, rejects merge-key-only with not_found, and rejects bad delimiters with io_error', () => {
      expect(() => assertObsidianEditTarget('---\ntaskId: tc-task-1\n---\n', 'tc-task-1')).not.toThrow();
      expect(() => assertObsidianEditTarget(
        '---\nbase: &base\n  taskId: tc-task-fake\n<<: *base\n---\n',
        'tc-task-fake',
      )).toThrow('Task not found: tc-task-fake');
      expect(() => assertObsidianEditTarget('--- \ntaskId: tc-task-1\n---\n', 'tc-task-1'))
        .toThrow(/Obsidian could not read back the updated parent_task/);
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
    function makeVault(notes: Record<string, string | Error>) {
      return {
        readFile: async (path: string) => {
          const content = notes[path];
          if (content === undefined) throw new Error(`Missing: ${path}`);
          if (content instanceof Error) throw content;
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

    it('throws io_error when an intermediate ancestor cannot be read (P2-1)', async () => {
      const notes: Record<string, string | Error> = {
        'TaskChute/Task/C.md': '---\ntaskId: tc-task-c\n---\n',
        'TaskChute/Task/M.md': Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }),
        'TaskChute/Task/P.md': '---\ntaskId: tc-task-p\nparent_task: "[[M]]"\n---\n',
      };
      const files = Object.keys(notes);
      const vault = makeVault(notes);

      await expect(assertNoParentTaskCycle(vault, 'TaskChute/Task/C.md', 'TaskChute/Task/P.md', files, files))
        .rejects.toMatchObject({ code: 'io_error' });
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
        .resolves.toHaveLength(2);
      await expect(assertNoParentTaskCycle(vault, 'TaskChute/Task/Grand.md', 'TaskChute/Task/Tail.md', files, files))
        .resolves.toHaveLength(3);
    });
  });

  describe('assertNewChildDoesNotBreakAncestorLinks (P2-8 & Round 2 #1)', () => {
    it('rejects a new child filename that hijacks an ancestor project, direct goal, project goal, or parent_goal link', async () => {
      const notes: Record<string, string> = {
        'TaskChute/Projects/Launch.md': '---\nstatus: in-progress\ngoal: "[[G]]"\n---\n',
        'TaskChute/Goals/G.md': '---\nstatus: todo\nparent_goal: "[[TopGoal]]"\n---\n',
        'TaskChute/Goals/Nested/TopGoal.md': '---\nstatus: todo\n---\n',
        'TaskChute/Goals/Goal - Alpha.md': '---\nstatus: todo\n---\n',
        'TaskChute/Task/Parent.md': '---\ntaskId: tc-task-p\n---\n',
      };
      const vaultFiles = Object.keys(notes);
      const vault = {
        readFile: async (p: string) => {
          const content = notes[p];
          if (content === undefined) throw new Error(`Missing: ${p}`);
          return content;
        },
      };

      await expect(assertNewChildDoesNotBreakAncestorLinks(
        vault,
        [{ filePath: 'TaskChute/Task/Parent.md', frontmatter: { project: '[[Launch]]' } }],
        'TaskChute/Task/Launch.md',
        vaultFiles,
      )).rejects.toThrow(/would hijack the project link/);

      await expect(assertNewChildDoesNotBreakAncestorLinks(
        vault,
        [{ filePath: 'TaskChute/Task/Parent.md', frontmatter: { goal: '[[Goal - Alpha]]' } }],
        'TaskChute/Task/Goal - Alpha.md',
        vaultFiles,
      )).rejects.toThrow(/would hijack the goal link/);

      // Project's own goal link hijacked by shorter TaskChute/Task/G.md vs TaskChute/Goals/G.md
      await expect(assertNewChildDoesNotBreakAncestorLinks(
        vault,
        [{ filePath: 'TaskChute/Task/Parent.md', frontmatter: { project: '[[Launch]]' } }],
        'TaskChute/Task/G.md',
        vaultFiles,
      )).rejects.toThrow(/would hijack the goal link of project/);

      // Goal chain parent_goal link hijacked by shorter TaskChute/Task/TopGoal.md vs TaskChute/Goals/TopGoal.md
      await expect(assertNewChildDoesNotBreakAncestorLinks(
        vault,
        [{ filePath: 'TaskChute/Task/Parent.md', frontmatter: { project: '[[Launch]]' } }],
        'TaskChute/Task/TopGoal.md',
        vaultFiles,
      )).rejects.toThrow(/would hijack the parent_goal link of goal/);

      await expect(assertNewChildDoesNotBreakAncestorLinks(
        vault,
        [{ filePath: 'TaskChute/Task/Parent.md', frontmatter: { project: '[[Launch]]' } }],
        'TaskChute/Task/SafeChild.md',
        vaultFiles,
      )).resolves.toBeUndefined();
    });
  });

  describe('inheritedParentProject (P2-9)', () => {
    it('keeps parent project string when resolvable, disambiguates on collision, and preserves project_path for unlinkable filenames', () => {
      const vaultFiles = [
        'TaskChute/Projects/Project - Alpha.md',
        'TaskChute/Projects/C#.md',
        'TaskChute/Task/Parent.md',
      ];
      const parent: ResolvedParentTask = {
        taskId: 'tc-task-p',
        title: 'Parent',
        filePath: 'TaskChute/Task/Parent.md',
        frontmatter: { project: '[[Project - Alpha]]' },
      };
      expect(inheritedParentProject(parent, 'TaskChute/Task/Child.md', vaultFiles))
        .toEqual({ project: '[[Project - Alpha]]' });

      // Child has the same basename as the project note -> disambiguates to vault path
      expect(inheritedParentProject(parent, 'TaskChute/Task/Project - Alpha.md', vaultFiles))
        .toEqual({ project: '[[TaskChute/Projects/Project - Alpha]]' });

      // Parent only has project_path to a normal project
      const withPathOnly: ResolvedParentTask = {
        ...parent,
        frontmatter: { project_path: 'TaskChute/Projects/Project - Alpha.md' },
      };
      expect(inheritedParentProject(withPathOnly, 'TaskChute/Task/Child.md', vaultFiles))
        .toEqual({ project: '[[Project - Alpha]]' });

      // Parent has project_path to an unlinkable filename (C#.md), even with stale project string -> preserves projectPath!
      const withUnlinkableProject: ResolvedParentTask = {
        ...parent,
        frontmatter: { project: '[[StaleOther]]', project_path: 'TaskChute/Projects/C#.md' },
      };
      expect(inheritedParentProject(withUnlinkableProject, 'TaskChute/Task/Child.md', vaultFiles))
        .toEqual({ projectPath: 'TaskChute/Projects/C#.md' });

      // Unresolved plain string project is copied as-is
      const plainProject: ResolvedParentTask = {
        ...parent,
        frontmatter: { project: 'ExternalProj' },
      };
      expect(inheritedParentProject(plainProject, 'TaskChute/Task/Child.md', vaultFiles))
        .toEqual({ project: 'ExternalProj' });
    });

    it('rejects unresolved relative parent project when it would resolve to a note from child path (Round 3 #3)', () => {
      const vaultFiles = [
        'TaskChute/Projects/Launch.md',
        'TaskChute/Task/Sub/P.md',
      ];
      const parentInSub: ResolvedParentTask = {
        taskId: 'tc-task-sub-p',
        title: 'P',
        filePath: 'TaskChute/Task/Sub/P.md',
        frontmatter: { project: '[[../Projects/Launch]]' },
      };

      // Parent at TaskChute/Task/Sub/P.md does NOT resolve ../Projects/Launch,
      // but child at TaskChute/Task/Kid.md WOULD resolve it to TaskChute/Projects/Launch.md -> conflict
      expect(() => inheritedParentProject(parentInSub, 'TaskChute/Task/Kid.md', vaultFiles))
        .toThrow(/has an unresolved project.*that would resolve to TaskChute\/Projects\/Launch\.md/);

      // Unresolved relative link that stays unresolved at child too is still copied as-is
      const stillUnresolved: ResolvedParentTask = {
        ...parentInSub,
        frontmatter: { project: '[[../Projects/Nowhere]]' },
      };
      expect(inheritedParentProject(stillUnresolved, 'TaskChute/Task/Kid.md', vaultFiles))
        .toEqual({ project: '[[../Projects/Nowhere]]' });
    });

    it.each([
      ['U+0020', ' '],
      ['U+00A0', '\u00a0'],
      ['U+202F', '\u202f'],
    ])('normalizes explicit project_path narrow spaces (%s) consistently for inheritance and hijack detection (Round 4 #2)', async (_label, space) => {
      const notes: Record<string, string> = {
        'TaskChute/Goals/G.md': '---\nstatus: todo\n---\n',
        'TaskChute/Projects/Real Name.md': '---\nstatus: in-progress\ngoal: "[[G]]"\n---\n',
        'TaskChute/Projects/Stale.md': '---\nstatus: in-progress\n---\n',
        'TaskChute/Task/P.md': '---\ntaskId: tc-task-p\n---\n',
      };
      const vaultFiles = Object.keys(notes);
      const vault = { readFile: async (p: string) => notes[p] };
      const fm = {
        project_path: `TaskChute/Projects/Real${space}Name.md`,
        project: '[[TaskChute/Projects/Stale]]',
      };
      const parent: ResolvedParentTask = {
        taskId: 'tc-task-p',
        title: 'P',
        filePath: 'TaskChute/Task/P.md',
        frontmatter: fm,
      };

      expect(inheritedParentProject(parent, 'TaskChute/Task/Kid.md', vaultFiles))
        .toEqual({ project: '[[Real Name]]' });
      await expect(assertNewChildDoesNotBreakAncestorLinks(
        vault,
        [{ filePath: 'TaskChute/Task/P.md', frontmatter: fm }],
        'TaskChute/Task/G.md',
        vaultFiles,
      )).rejects.toThrow(/would hijack the goal link of project/);
    });
  });
});
