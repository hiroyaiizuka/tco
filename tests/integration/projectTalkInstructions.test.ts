import fs from 'node:fs';
import { itWithPosixPermissions } from '../permissions';
import { talkHarness } from './talkHarness';
import { exampleArgs, exampleLines } from '../../e2e/talkExamples';
import { ProjectEditService } from '../../src/services/ProjectEditService';

const INSTRUCTIONS_ELSEWHERE_NOTE = '※ このプロジェクトの AI への指示（`ai_instructions` のリンク先）と、tco が指示を書き込むファイルが同じにならない（Markdown 以外のファイルを指している、古い形の指示ノートで新しい AI の部屋に移る、frontmatter の書き方がプラグインと違うなど）ため、AI への指示を書くコマンドは載せていません。指示を変える前に、どのファイルに書くかを私と確かめてください。';
const LINK_NOTE = '※ このプロジェクトの [[リンク]] がこのプロジェクトに戻らない（';

// The AI instructions file project talk names, and whether Plan A's project edit example writes that file.
describe('tco project talk: AI instructions (LEV-472)', () => {
  const { sandbox, runJson, writeNote, seedHierarchy } = talkHarness();

  describe('tco project talk', () => {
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

    it('runs its project edit example onto the AI instructions file the prompt names (R2-1)', async () => {
      await seedHierarchy();
      const agents = sandbox.path('TaskChute/AI/Projects/Project - 告知と集客/AGENTS.md');

      const res = await runJson('project', 'talk', '告知と集客（表示名）');
      expect(res.body.prompt).toContain(`このプロジェクトの AI への指示：${agents}`);
      expect(res.body.prompt).not.toContain(INSTRUCTIONS_ELSEWHERE_NOTE);
      const lines = exampleLines(res.body.prompt ?? '').filter(line => line.includes(' project edit '));
      expect(lines).toHaveLength(1);

      const edit = await runJson(...exampleArgs(lines[0]));
      expect(edit.exitCode).toBeUndefined();
      expect(edit.body.plannedWrites).toEqual([{ op: 'write', path: agents, bytes: expect.any(Number) }]);
    });

    it('asks project edit where it would write only in brainstorm, the one mode with its example', async () => {
      await seedHierarchy();
      const spy = jest.spyOn(ProjectEditService.prototype, 'instructionsTarget');
      try {
        await runJson('project', 'talk', '告知と集客（表示名）', '--mode', 'advance');
        expect(spy).not.toHaveBeenCalled();
        await runJson('project', 'talk', '告知と集客（表示名）', '--mode', 'brainstorm');
        expect(spy).toHaveBeenCalledTimes(1);
      } finally {
        spy.mockRestore();
      }
    });

    it('leaves out the project edit example, keeping the task one, when edit would write another file (R2-1)', async () => {
      await writeNote('TaskChute/Goals/Goal - G.md', '---\nstatus: todo\n---\n');
      // project edit resolves links against Markdown notes only: [[AI/rules.pdf]] reaches rules.pdf.md, [[AI/A.MD]] nothing (a new room).
      await writeNote('AI/rules.pdf', 'pdf');
      await writeNote('AI/rules.pdf.md', '別の文書\n');
      await writeNote('AI/A.MD', '大文字\n');
      await writeNote('AI/Other.md', '他の指示\n');
      await writeNote('TaskChute/Projects/Project - Pdf.md', '---\nai_instructions: "[[AI/rules.pdf]]"\n---\n');
      await writeNote('TaskChute/Projects/Project - Upper.md', '---\nai_instructions: "[[AI/A.MD]]"\n---\n');
      // The plugin reads YAML 1.2 (no merge keys) and finds no link; project edit's reader merges it in.
      await writeNote('TaskChute/Projects/Project - Merged.md', [
        '---',
        'base: &base',
        '  ai_instructions: "[[AI/Other]]"',
        '<<: *base',
        '---',
        '',
      ].join('\n'));
      // project edit moves an old instructions note into a new AI room, and refuses a link to a project note.
      await writeNote('AI/Legacy の指示.md', '---\ntaskchute_kind: project-instructions\n---\n古い指示\n');
      await writeNote('TaskChute/Projects/Project - Legacy.md', '---\nai_instructions: "[[AI/Legacy の指示]]"\n---\n');
      await writeNote('TaskChute/Projects/Project - Self.md', '---\nai_instructions: "[[Project - Self]]"\n---\n');

      const shown: Record<string, string | null> = {
        Pdf: 'AI/rules.pdf',
        Upper: 'AI/A.MD',
        Merged: null,
        Legacy: 'AI/Legacy の指示.md',
        Self: 'TaskChute/Projects/Project - Self.md',
      };
      for (const [name, file] of Object.entries(shown)) {
        const res = await runJson('project', 'talk', name);
        expect(res.exitCode).toBeUndefined();
        const prompt = res.body.prompt ?? '';
        if (file) expect(prompt).toContain(`このプロジェクトの AI への指示：${sandbox.path(file)}`);
        else expect(prompt).not.toContain('このプロジェクトの AI への指示：');
        expect(prompt).not.toContain('--instructions=');
        expect(prompt).toContain(INSTRUCTIONS_ELSEWHERE_NOTE);
        expect(prompt).toContain(`add --project='[[Project - ${name}]]' --date YYYY-MM-DD --dry-run --json -- '<タスク名>'`);
      }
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

    describe('a projects folder that is a symlink to another folder in the vault (R3-1)', () => {
      const ALPHA = '---\ngoal: "[[Goal - G]]"\nai_instructions: "[[RealProjects/Alpha]]"\n---\n## プロジェクトの本文\n残すべき記述です。\n';

      // The settings name LinkedProjects; the vault-wide walk sees the same notes as RealProjects.
      async function seedLinkedProjects(): Promise<void> {
        await sandbox.writeJson('.obsidian/plugins/taskchute-plus/data.json', {
          locationMode: 'vaultRoot',
          goalFeatureEnabled: true,
          goalsFolder: 'TaskChute/Goals',
          projectsFolder: 'LinkedProjects',
        });
        await writeNote('TaskChute/Goals/Goal - G.md', '---\nstatus: todo\n---\n');
        await writeNote('RealProjects/Alpha.md', ALPHA);
        await writeNote('RealProjects/Beta.md', '---\ngoal: "[[Goal - G]]"\nai_instructions: "[[RealProjects/Alpha]]"\n---\nBeta の本文\n');
        await writeNote('RealProjects/Gamma.md', '---\ngoal: "[[Goal - G]]"\nai_instructions: "[[TaskChute/AI/Projects/Gamma/AGENTS]]"\n---\n');
        await writeNote('TaskChute/AI/Projects/Gamma/AGENTS.md', '');
        fs.symlinkSync(sandbox.path('RealProjects'), sandbox.path('LinkedProjects'));
      }

      itWithPosixPermissions('leaves out the project edit example when the instructions are a project note under another spelling', async () => {
        await seedLinkedProjects();

        for (const name of ['Beta', 'Alpha']) {
          const res = await runJson('project', 'talk', name);
          expect(res.exitCode).toBeUndefined();
          expect(res.body.target?.path).toBe(`LinkedProjects/${name}.md`);
          const prompt = res.body.prompt ?? '';
          expect(prompt).toContain(`このプロジェクトの AI への指示：${sandbox.path('RealProjects/Alpha.md')}`);
          expect(prompt).not.toContain('--instructions=');
          expect(prompt).toContain(INSTRUCTIONS_ELSEWHERE_NOTE);
          // Not the task line either, for its own reason (P1-4): the walk lists the note twice, and [[name]] reaches
          // RealProjects, not the LinkedProjects note the settings list, as path-keyed task lookups compare them.
          expect(exampleLines(prompt).filter(line => line.includes(' add --project='))).toEqual([]);
          expect(prompt).toContain(LINK_NOTE);
        }
      });

      itWithPosixPermissions('refuses project edit --instructions there as for the same path, writing nothing', async () => {
        await seedLinkedProjects();
        const refusals = {
          Beta: 'ai_instructions in LinkedProjects/Beta.md links to another project note (RealProjects/Alpha.md); refusing to overwrite a project note. Nothing was written.',
          Alpha: 'ai_instructions in LinkedProjects/Alpha.md links to the project note itself; refusing to overwrite the project note. Nothing was written.',
        };

        for (const [name, error] of Object.entries(refusals)) {
          for (const dryRun of [['--dry-run'], []]) {
            const edit = await runJson('project', 'edit', `LinkedProjects/${name}.md`, '--instructions=説明', ...dryRun);
            expect(edit.exitCode).toBe(1);
            expect(edit.body).toEqual({ success: false, error, code: 'conflict' });
          }
        }
        expect(fs.readFileSync(sandbox.path('RealProjects/Alpha.md'), 'utf8')).toBe(ALPHA);
      });

      itWithPosixPermissions('keeps the example for an AGENTS.md room, which edits the file the prompt names', async () => {
        await seedLinkedProjects();
        const agents = sandbox.path('TaskChute/AI/Projects/Gamma/AGENTS.md');

        const res = await runJson('project', 'talk', 'Gamma');
        expect(res.body.prompt).toContain(`このプロジェクトの AI への指示：${agents}`);
        expect(res.body.prompt).not.toContain(INSTRUCTIONS_ELSEWHERE_NOTE);
        const lines = exampleLines(res.body.prompt ?? '').filter(line => line.includes(' project edit '));
        expect(lines).toHaveLength(1);

        const edit = await runJson(...exampleArgs(lines[0]));
        expect(edit.exitCode).toBeUndefined();
        expect(edit.body.plannedWrites).toEqual([{ op: 'write', path: agents, bytes: expect.any(Number) }]);
      });
    });
  });
});
