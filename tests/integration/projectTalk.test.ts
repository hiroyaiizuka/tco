import fs from 'node:fs';
import { itWithPosixPermissions } from '../permissions';
import { type TalkJsonBody, talkHarness } from './talkHarness';
import { exampleLines } from '../../e2e/talkExamples';
import { VaultService } from '../../src/services/VaultService';

/** The whole task list the prompt gives, in order (empty when it gives none). */
function listedTasks(prompt: string | undefined): string[] {
  const list = (prompt ?? '').split('このプロジェクトにある今のタスク：\n')[1];
  return list === undefined ? [] : list.split('\n\n')[0].split('\n').map(line => line.replace(/^ {2}- /, ''));
}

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
      expect(advance.body.prompt).not.toContain('--instructions=');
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

    it('leaves out a task whose project_path names another existing file of any kind, as the plugin does (R2-2)', async () => {
      await writeNote('TaskChute/Goals/Goal - G2.md', '---\nstatus: todo\n---\n');
      await writeNote('TaskChute/Projects/Project - P.md', '---\nstatus: todo\ngoal: "[[Goal - G2]]"\n---\n');
      await writeNote('AI/A.MD', '大文字\n');
      await writeNote('AI/rules.pdf', 'pdf');
      for (const name of ['A', 'B']) {
        await writeNote(`TaskChute/Task/${name}.md`, `---\ntaskId: tc-task-${name}\nproject: "[[Project - P]]"\n---\n`);
      }
      // project_path wins over project when it names a file in the vault, whatever its extension.
      await writeNote('TaskChute/Task/F.md', '---\ntaskId: tc-task-F\ngoal: "[[Goal - G2]]"\nproject_path: AI/A.MD\nproject: "[[Project - P]]"\n---\n');
      await writeNote('TaskChute/Task/F2.md', '---\ntaskId: tc-task-F2\nproject_path: AI/rules.pdf\nproject: "[[Project - P]]"\n---\n');
      // Nothing there (or only in another case): back to project, as before.
      await writeNote('TaskChute/Task/F3.md', '---\ntaskId: tc-task-F3\nproject_path: AI/none.pdf\nproject: "[[Project - P]]"\n---\n');
      await writeNote('TaskChute/Task/F4.md', '---\ntaskId: tc-task-F4\nproject_path: ai/a.md\nproject: "[[Project - P]]"\n---\n');

      for (const mode of ['brainstorm', 'advance']) {
        const res = await runJson('project', 'talk', 'P', '--mode', mode);
        expect(res.exitCode).toBeUndefined();
        expect(res.body.warnings).toEqual([]);
        expect(listedTasks(res.body.prompt)).toEqual(['A', 'B', 'F3', 'F4']);
      }
    });

    it('reads a miscased projects folder setting in the vault\'s spelling, so a project_path in that case falls back to project, as on a case-insensitive disk', async () => {
      await sandbox.writeJson('.obsidian/plugins/taskchute-plus/data.json', {
        locationMode: 'vaultRoot',
        goalFeatureEnabled: true,
        goalsFolder: 'TaskChute/Goals',
        projectsFolder: 'taskchute/projects',
      });
      await writeNote('TaskChute/Projects/Project - Q.md', '---\nstatus: todo\n---\n');
      await writeNote('TaskChute/Projects/x.pdf', 'pdf');
      await writeNote('TaskChute/Task/A.md', '---\ntaskId: tc-task-A\nproject: "[[Project - Q]]"\n---\n');
      // Obsidian finds a file by its path only in the vault's own spelling, so this one goes back to project.
      await writeNote('TaskChute/Task/M.md', '---\ntaskId: tc-task-M\nproject_path: taskchute/projects/x.pdf\nproject: "[[Project - Q]]"\n---\n');
      await writeNote('TaskChute/Task/R.md', '---\ntaskId: tc-task-R\nproject_path: TaskChute/Projects/x.pdf\nproject: "[[Project - Q]]"\n---\n');
      const resolve = VaultService.prototype.resolve;
      const spy = jest.spyOn(VaultService.prototype, 'resolve').mockImplementation(function (this: VaultService, path: string) {
        return resolve.call(this, path.replace(/^taskchute\/projects(?=\/|$)/, 'TaskChute/Projects'));
      });
      try {
        const res = await runJson('project', 'talk', 'Q', '--mode', 'advance');
        expect(res.exitCode).toBeUndefined();
        expect(res.body.target?.path).toBe('TaskChute/Projects/Project - Q.md');
        expect(listedTasks(res.body.prompt)).toEqual(['A', 'M']);
      } finally {
        spy.mockRestore();
      }
    });

    it('links tasks by note name, and by path only when another note has the same name', async () => {
      await writeNote('TaskChute/Goals/Goal - G.md', '---\nstatus: todo\n---\n');
      await writeNote('TaskChute/Projects/Project - 一意.md', '---\nstatus: todo\n---\n');
      await writeNote('TaskChute/Projects/Project - 重名.md', '---\nstatus: todo\n---\n');
      await writeNote('Other/Project - 重名.md', 'note\n');

      const lines: string[] = [];
      for (const query of ['一意', 'TaskChute/Projects/Project - 重名.md']) {
        const res = await runJson('project', 'talk', query, '--mode', 'advance');
        lines.push(...exampleLines(res.body.prompt ?? '').filter(line => line.includes(' add --project=')).map(line => line.slice(line.indexOf(' add '))));
      }
      expect(lines).toEqual([
        ' add --project=\'[[Project - 一意]]\' --date YYYY-MM-DD --dry-run --json -- \'<タスク名>\'',
        ' add --project=\'[[TaskChute/Projects/Project - 重名]]\' --date YYYY-MM-DD --dry-run --json -- \'<タスク名>\'',
      ]);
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
  });
});
