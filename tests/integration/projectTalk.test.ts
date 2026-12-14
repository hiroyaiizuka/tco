import fs from 'node:fs';
import { itWithPosixPermissions } from '../permissions';
import { type TalkJsonBody, talkHarness } from './talkHarness';

describe('tco project talk (LEV-472)', () => {
  const { sandbox, runJson, writeNote, seedHierarchy } = talkHarness();

  describe('tco project talk', () => {
    it('includes empty AGENTS.md path, goal path, basename in prompt, display name in target, and existing tasks (subtasks too) in vault-path order, not goal_order', async () => {
      await seedHierarchy();

      const brainstorm = await runJson('project', 'talk', '告知と集客（表示名）');
      expect(brainstorm.exitCode).toBeUndefined();
      expect(brainstorm.body.mode).toBe('brainstorm');
      expect(brainstorm.body.target).toEqual({
        kind: 'project',
        path: 'TaskChute/Projects/Project - 告知と集客.md',
        name: '告知と集客（表示名）',
      });
      expect(brainstorm.body.warnings).toEqual([]);
      expect(brainstorm.body.prompt).toContain('取り組むゴールは下のいちばん最後のものです。');
      expect(brainstorm.body.prompt).toContain('TaskChute のプロジェクト「Project - 告知と集客」について壁打ちしてください。');
      expect(brainstorm.body.prompt).toContain(`このプロジェクトの AI への指示：${sandbox.path('TaskChute/AI/Projects/Project - 告知と集客/AGENTS.md')}`);
      expect(brainstorm.body.prompt).toContain('ゴール：Goal - 集客する（道筋は上にあります）');
      expect(brainstorm.body.prompt).toContain([
        'このプロジェクトにある今のタスク：',
        '  - LP 見出し',
        '  - メール作成',
        '  - サブタスク表示名',
      ].join('\n'));

      const advance = await runJson('project', 'talk', 'Project - 告知と集客', '--mode', 'advance');
      expect(advance.exitCode).toBeUndefined();
      expect(advance.body.mode).toBe('advance');
      expect(advance.body.prompt).toContain('TaskChute のプロジェクト「Project - 告知と集客」を進めてください。');
      expect(advance.body.prompt).not.toContain('tco project edit');
    });

    it('lists existing tasks by vault path compared by code point, whatever the locale or UTF-16 order', async () => {
      await writeNote('TaskChute/Projects/Project - 順序.md', '---\nstatus: todo\n---\n');
      // Z before a by code point, after it by locale; U+FF21 before U+1F600 by code point, after it by UTF-16 code unit (0xFF21 > 0xD83D).
      for (const name of ['😀', 'Ａ', 'a', 'Z', 'あ']) {
        await writeNote(`TaskChute/Task/${name}.md`, `---\ntaskId: tc-task-${name.codePointAt(0)}\nproject: "[[Project - 順序]]"\ngoal_order: 1\n---\n`);
      }

      const res = await runJson('project', 'talk', '順序', '--mode', 'advance');
      expect(res.exitCode).toBeUndefined();
      expect(res.body.prompt).toContain([
        'このプロジェクトにある今のタスク：',
        '  - Z',
        '  - a',
        '  - あ',
        '  - Ａ',
        '  - 😀',
        '',
      ].join('\n'));
    });

    it('gives no task command for a project whose name has #, so no task links to the wrong project (P1-4)', async () => {
      await writeNote('TaskChute/Projects/Project - C.md', '---\nstatus: todo\n---\n');
      await writeNote('TaskChute/Projects/Project - C#.md', '---\nstatus: todo\n---\n');

      const advance = await runJson('project', 'talk', 'Project - C#', '--mode', 'advance');
      expect(advance.exitCode).toBeUndefined();
      expect(advance.body.target?.path).toBe('TaskChute/Projects/Project - C#.md');
      expect(advance.body.prompt).toContain('※ このプロジェクトの [[リンク]] がこのプロジェクトに戻らない（名前にリンクで使えない文字がある、同じ名前のノートがあるなど）ため');
      expect(advance.body.prompt).not.toContain('--project');
      expect(advance.body.prompt).not.toContain('```sh');

      const brainstorm = await runJson('project', 'talk', 'Project - C#');
      expect(brainstorm.body.prompt).not.toContain('--project');
      expect(brainstorm.body.prompt).toContain(`tco --vault '${sandbox.vault}' project edit 'TaskChute/Projects/Project - C#.md' --instructions=`);
    });

    itWithPosixPermissions('gives no goal path when the project\'s goal cannot be read, and keeps the goal line (P2-6)', async () => {
      await seedHierarchy();
      const unreadable = sandbox.path('TaskChute/Goals/Goal - 事業を育てる.md');
      fs.chmodSync(unreadable, 0o000);
      try {
        const res = await runJson('project', 'talk', 'Project - 告知と集客', '--mode', 'advance');
        expect(res.exitCode).toBeUndefined();
        expect(res.body.prompt?.startsWith('ノートから写した名前や文')).toBe(true);
        expect(res.body.prompt).toContain('ゴール：Goal - 集客する（道筋は上にあります）');
        expect(res.body.warnings?.map(w => [w.code, w.path])).toEqual([
          ['invalid-frontmatter', 'TaskChute/Goals/Goal - 事業を育てる.md'],
        ]);
      } finally {
        fs.chmodSync(unreadable, 0o644);
      }
    });

    it('names the project as project show does when a YAML merge key gives it a title (P2-7)', async () => {
      await writeNote('TaskChute/Projects/M.md', '---\nbase: &base\n  title: 表示\n<<: *base\n---\n');

      const shown = await runJson('project', 'show', '表示');
      const talk = await runJson('project', 'talk', '表示');
      expect(shown.exitCode).toBeUndefined();
      expect(talk.exitCode).toBeUndefined();
      expect(talk.body.target).toEqual({ kind: 'project', path: 'TaskChute/Projects/M.md', name: '表示' });

      await writeNote('TaskChute/Projects/N.md', '---\ntitle: 表示\n---\n');
      const shownBoth = await runJson('project', 'show', '表示');
      const talkBoth = await runJson('project', 'talk', '表示');
      expect(shownBoth.body.code).toBe('ambiguous');
      expect(talkBoth.exitCode).toBe(1);
      expect(talkBoth.body.code).toBe('ambiguous');
      expect(talkBoth.body.candidates).toEqual((shownBoth.body as TalkJsonBody).candidates);
    });

    it('refuses, as project edit does, a note a YAML merge key makes an instructions note (P2-7)', async () => {
      await writeNote('TaskChute/Projects/指示扱い.md', '---\nbase: &base\n  taskchute_kind: project-instructions\n<<: *base\n---\n');

      const edit = await runJson('project', 'edit', 'TaskChute/Projects/指示扱い.md', '--instructions', 'test', '--dry-run');
      const talk = await runJson('project', 'talk', 'TaskChute/Projects/指示扱い.md');
      expect(edit.body.code).toBe('not_found');
      expect(talk.exitCode).toBe(1);
      expect(talk.body.code).toBe('not_found');
    });

    it('resolves ai_instructions to a file of any kind, as ProjectInstructionsStore.findNote does (P2-9)', async () => {
      await writeNote('TaskChute/Goals/Goal - G.md', '---\nstatus: todo\n---\n');
      await writeNote('AI/rules.pdf', '%PDF-1.4\n');
      await writeNote('TaskChute/Projects/Project - Doc.md', '---\nai_instructions: "[[AI/rules.pdf]]"\n---\n');

      const res = await runJson('project', 'talk', 'Doc');
      expect(res.exitCode).toBeUndefined();
      expect(res.body.warnings).toEqual([]);
      expect(res.body.prompt).toContain(`このプロジェクトの AI への指示：${sandbox.path('AI/rules.pdf')}`);
    });

    it('resolves ai_instructions to a file with an upper-case .MD extension (P2-9)', async () => {
      await writeNote('TaskChute/Goals/Goal - G.md', '---\nstatus: todo\n---\n');
      await writeNote('AI/Projects/Doc/AGENTS.MD', '');
      await writeNote('TaskChute/Projects/Project - Doc.md', '---\nai_instructions: "[[AI/Projects/Doc/AGENTS.MD]]"\n---\n');

      const res = await runJson('project', 'talk', 'Doc');
      expect(res.exitCode).toBeUndefined();
      expect(res.body.warnings).toEqual([]);
      expect(res.body.prompt).toContain(`このプロジェクトの AI への指示：${sandbox.path('AI/Projects/Doc/AGENTS.MD')}`);
    });

    it('keeps no instructions line and warns for a broken ai_instructions link (P2-9)', async () => {
      await writeNote('TaskChute/Goals/Goal - G.md', '---\nstatus: todo\n---\n');
      await writeNote('TaskChute/Projects/Project - 切れ.md', '---\nai_instructions: "[[AI/none]]"\n---\n');

      const res = await runJson('project', 'talk', '切れ');
      expect(res.exitCode).toBeUndefined();
      expect(res.body.prompt).not.toContain('このプロジェクトの AI への指示：');
      expect(res.body.warnings?.map(w => w.code)).toEqual(['instructions-not-found']);
    });

    it('succeeds when goal feature is off or project has no goal, omitting goal path and goal line', async () => {
      await sandbox.writeJson('.obsidian/plugins/taskchute-plus/data.json', {
        locationMode: 'vaultRoot',
        goalFeatureEnabled: false,
      });
      await writeNote('TaskChute/Projects/Project - 単独.md', '---\nstatus: todo\ngoal: "[[Goal - 講座を出す]]"\n---\n');
      await writeNote('TaskChute/Task/単独タスク.md', '---\ntaskId: tc-task-solo\nproject: "[[Project - 単独]]"\ntags:\n  - task\n---\n');

      const res = await runJson('project', 'talk', '単独', '--mode', 'advance');
      expect(res.exitCode).toBeUndefined();
      expect(res.body.success).toBe(true);
      expect(res.body.warnings).toEqual([]);
      expect(res.body.prompt).not.toContain('# ゴールの道筋');
      expect(res.body.prompt).not.toContain('ゴール：');
      expect(res.body.prompt).toContain('  - 単独タスク');
    });

    it('rejects invalid --mode, empty query, missing project, and ambiguous projects', async () => {
      await writeNote('TaskChute/Projects/Project - 重複.md', '---\nstatus: todo\n---\n');
      await writeNote('TaskChute/Projects/Sub/Project - 重複.md', '---\nstatus: todo\n---\n');

      expect((await runJson('project', 'talk', '重複', '--mode', 'nope')).body.code).toBe('invalid_argument');
      expect((await runJson('project', 'talk', '  ')).body.code).toBe('invalid_argument');
      expect((await runJson('project', 'talk', '不明')).body.code).toBe('not_found');

      const amb = await runJson('project', 'talk', '重複');
      expect(amb.exitCode).toBe(1);
      expect(amb.body.code).toBe('ambiguous');
      expect(amb.body.candidates).toHaveLength(2);
    });

    it('ignores YAML 1.1 merge keys and malformed --- delimiters in project and task notes', async () => {
      await seedHierarchy();
      await writeNote('TaskChute/Projects/Project - 偽リンク.md', [
        '---',
        'base: &base',
        '  goal: "[[Goal - 集客する]]"',
        '  ai_instructions: "[[TaskChute/AI/Projects/Project - 告知と集客/AGENTS]]"',
        '<<: *base',
        'status: todo',
        '---',
      ].join('\n'));
      await writeNote('TaskChute/Task/偽マージタスク.md', [
        '---',
        'base: &base',
        '  project: "[[Project - 偽リンク]]"',
        '<<: *base',
        'taskId: tc-task-fake-1',
        '---',
      ].join('\n'));
      await writeNote('TaskChute/Task/偽区切りタスク.md', '---\nproject: "[[Project - 偽リンク]]"\ntaskId: tc-task-fake-2\n--- \n');

      const res = await runJson('project', 'talk', '偽リンク');
      expect(res.exitCode).toBeUndefined();
      expect(res.body.prompt).not.toContain('# ゴールの道筋');
      expect(res.body.prompt).not.toContain('このプロジェクトの AI への指示：');
      expect(res.body.prompt).not.toContain('このプロジェクトにある今のタスク：');
    });

    itWithPosixPermissions('resolves projects and tasks inside symlinked folders', async () => {
      await writeNote('ExternalProjects/Project - Sym.md', '---\nstatus: todo\n---\n');
      await writeNote('ExternalTasks/SymTask.md', '---\ntaskId: tc-task-sym\nproject: "[[Project - Sym]]"\ntags:\n  - task\n---\n');
      await sandbox.writeJson('.obsidian/plugins/taskchute-plus/data.json', {
        locationMode: 'vaultRoot',
        goalFeatureEnabled: false,
        projectsFolder: 'LinkedProjects',
      });
      fs.symlinkSync(sandbox.path('ExternalProjects'), sandbox.path('LinkedProjects'));
      fs.rmSync(sandbox.path('TaskChute/Task'), { recursive: true, force: true });
      fs.symlinkSync(sandbox.path('ExternalTasks'), sandbox.path('TaskChute/Task'));

      const res = await runJson('project', 'talk', 'Sym');
      expect(res.exitCode).toBeUndefined();
      expect(res.body.prompt).toContain('  - SymTask');
    });

    itWithPosixPermissions('resolves ai_instructions to a non-Markdown file inside a symlinked AI rooms folder (P2-9)', async () => {
      await writeNote('TaskChute/Goals/Goal - G.md', '---\nstatus: todo\n---\n');
      await writeNote('ExternalRooms/Doc/AGENTS.MD', '');
      await writeNote('TaskChute/Projects/Project - Doc.md', '---\nai_instructions: "[[TaskChute/AI/Projects/Doc/AGENTS.MD]]"\n---\n');
      fs.mkdirSync(sandbox.path('TaskChute/AI'), { recursive: true });
      fs.symlinkSync(sandbox.path('ExternalRooms'), sandbox.path('TaskChute/AI/Projects'));

      const res = await runJson('project', 'talk', 'Doc');
      expect(res.exitCode).toBeUndefined();
      expect(res.body.warnings).toEqual([]);
      expect(res.body.prompt).toContain(`このプロジェクトの AI への指示：${sandbox.path('TaskChute/AI/Projects/Doc/AGENTS.MD')}`);
    });

    itWithPosixPermissions('resolves ai_instructions to a non-Markdown file linked through a symlinked task folder', async () => {
      await writeNote('TaskChute/Goals/Goal - G.md', '---\nstatus: todo\n---\n');
      await writeNote('ExternalTasks/spec.pdf', 'pdf');
      await writeNote('TaskChute/Projects/Project - Spec.md', '---\nai_instructions: "[[TaskChute/Task/spec.pdf]]"\n---\n');
      fs.rmSync(sandbox.path('TaskChute/Task'), { recursive: true, force: true });
      fs.symlinkSync(sandbox.path('ExternalTasks'), sandbox.path('TaskChute/Task'));

      const res = await runJson('project', 'talk', 'Spec');
      expect(res.exitCode).toBeUndefined();
      expect(res.body.warnings).toEqual([]);
      expect(res.body.prompt).toContain(`このプロジェクトの AI への指示：${sandbox.path('TaskChute/Task/spec.pdf')}`);
    });
  });
});
