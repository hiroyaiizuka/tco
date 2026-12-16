import { runCli } from '../../src/cli';
import { goalAddCommand } from '../../src/commands/goalAdd';
import { goalEditCommand } from '../../src/commands/goalEdit';
import { VaultService, type VaultFileSnapshot } from '../../src/services/VaultService';
import { ExecutionSandbox } from './execution-sandbox';

const SETTINGS = '.obsidian/plugins/taskchute-plus/data.json';
const GOALS = 'TaskChute/Goals';

describe('tco goal add / edit (LEV-470)', () => {
  const box = new ExecutionSandbox();

  beforeEach(async () => {
    await box.setUp();
  });

  afterEach(async () => {
    delete process.env.TCO_READONLY;
    await box.tearDown();
  });

  async function tco(...args: string[]): Promise<{ exitCode: number | undefined; body: Record<string, unknown> }> {
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);
    log.mockClear();
    exit.mockClear();
    await runCli(['node', 'tco', ...args, '--vault', box.vault, '--json']);
    const printed = log.mock.calls.at(-1)?.[0] as string | undefined;
    return {
      exitCode: (exit.mock.calls[0] as [number] | undefined)?.[0],
      body: printed ? JSON.parse(printed) as Record<string, unknown> : {},
    };
  }

  async function enableGoals(extra: Record<string, unknown> = {}): Promise<void> {
    await box.writeJson(SETTINGS, {
      locationMode: 'vaultRoot',
      goalFeatureEnabled: true,
      goalsFolder: GOALS,
      ...extra,
    });
  }

  describe('tco goal add', () => {
    it('creates a top-level goal matching plugin GoalRepository.create bytes and auto-creates goalsFolder', async () => {
      await enableGoals();
      expect(box.exists(GOALS)).toBe(false);

      const added = await tco('goal', 'add', '事業を伸ばす');

      expect(added.exitCode).toBeUndefined();
      expect(added.body).toEqual({
        success: true,
        action: 'goal-add',
        goal: {
          path: `${GOALS}/Goal - 事業を伸ばす.md`,
          name: '事業を伸ばす',
          parent: null,
          status: 'todo',
          due: null,
          order: null,
        },
        purpose: '',
        successLine: '',
        warnings: [],
      });
      expect(await box.readText(`${GOALS}/Goal - 事業を伸ばす.md`)).toBe(
        [
          '---',
          'status: todo',
          '---',
          '## 目的',
          '',
          '',
          '## 達成ライン',
          '',
          '',
          '## メモ',
          '',
          '',
        ].join('\n'),
      );
    });

    it('creates a child goal with parent_goal, unquoted due, and escaped purpose/success-line, idempotent with goal edit', async () => {
      await enableGoals();
      await tco('goal', 'add', 'TaskChute を広める');

      const added = await tco(
        'goal', 'add', '講座で見せる',
        '--parent', 'TaskChute を広める',
        '--due', '2026-12-31',
        '--purpose', '  講座で実演する\r\n# 見出し風\r\n---  ',
        '--success-line', '受講者 30 人が動かせる\n===',
      );

      expect(added.exitCode).toBeUndefined();
      expect(added.body).toEqual({
        success: true,
        action: 'goal-add',
        goal: {
          path: `${GOALS}/Goal - 講座で見せる.md`,
          name: '講座で見せる',
          parent: { path: `${GOALS}/Goal - TaskChute を広める.md`, name: 'TaskChute を広める' },
          status: 'todo',
          due: '2026-12-31',
          order: null,
        },
        purpose: '講座で実演する\n\\# 見出し風\n\\---',
        successLine: '受講者 30 人が動かせる\n\\===',
        warnings: [],
      });

      const createdText = await box.readText(`${GOALS}/Goal - 講座で見せる.md`);
      expect(createdText).toBe([
        '---',
        'parent_goal: "[[Goal - TaskChute を広める]]"',
        'status: todo',
        'due: 2026-12-31',
        '---',
        '## 目的',
        '',
        '講座で実演する',
        '\\# 見出し風',
        '\\---',
        '',
        '## 達成ライン',
        '',
        '受講者 30 人が動かせる',
        '\\===',
        '',
        '## メモ',
        '',
        '',
      ].join('\n'));

      // Immediately running goal edit with the same purpose/success-line is a no-op (changed: false).
      process.env.TCO_READONLY = '1';
      const noop = await tco(
        'goal', 'edit', '講座で見せる',
        '--parent', 'TaskChute を広める',
        '--due', '2026-12-31',
        '--purpose', '講座で実演する\n# 見出し風\n---',
        '--success-line', '受講者 30 人が動かせる\n===',
      );
      expect(noop.exitCode).toBeUndefined();
      expect(noop.body).toMatchObject({ success: true, changed: false, changedFields: [], rewrittenSiblings: [] });
      expect(await box.readText(`${GOALS}/Goal - 講座で見せる.md`)).toBe(createdText);
    });

    it('numbers duplicate names starting from 2, avoids double prefix, and sanitizes forbidden characters', async () => {
      await enableGoals();

      const first = await tco('goal', 'add', 'Launch');
      const second = await tco('goal', 'add', 'Goal - Launch');
      const third = await tco('goal', 'add', 'Ｇｏａｌ - Launch');
      expect([
        (first.body.goal as { path: string }).path,
        (second.body.goal as { path: string }).path,
        (third.body.goal as { path: string }).path,
      ]).toEqual([
        `${GOALS}/Goal - Launch.md`,
        `${GOALS}/Goal - Launch 2.md`,
        `${GOALS}/Goal - Launch 3.md`,
      ]);

      const sanitized = await tco('goal', 'add', 'A/B#C:D*E');
      expect((sanitized.body.goal as { path: string }).path).toBe(`${GOALS}/Goal - ABCDE.md`);

      // When prefix is empty and name sanitizes to empty, falls back to "Goal".
      await enableGoals({ goalTitlePrefix: '' });
      const fallback = await tco('goal', 'add', '///###');
      expect((fallback.body.goal as { path: string }).path).toBe(`${GOALS}/Goal.md`);
    });

    it('uses full path linktext when another note in the vault shares the parent basename', async () => {
      await enableGoals();
      await box.write(`${GOALS}/Goal - Shared.md`, '---\nstatus: todo\n---\n');
      await box.write('Archive/Goal - Shared.md', '---\nstatus: done\n---\n');

      const child = await tco('goal', 'add', 'Child', '--parent', 'Shared');
      expect(child.exitCode).toBeUndefined();
      expect(await box.readText(`${GOALS}/Goal - Child.md`)).toContain(
        `parent_goal: "[[${GOALS}/Goal - Shared]]"\n`,
      );
    });

    it('rolls back created goalsFolder when createFile fails midway', async () => {
      await enableGoals();
      const spy = jest.spyOn(VaultService.prototype, 'createFile').mockRejectedValueOnce(new Error('disk full'));

      const failed = await tco('goal', 'add', 'Rollback');
      spy.mockRestore();

      expect(failed.exitCode).toBe(1);
      expect(failed.body.error).toContain('disk full');
      expect(failed.body.error).toContain('Nothing this run made is left.');
      expect(box.exists(GOALS)).toBe(false);
    });

    it('refuses invalid inputs, disabled feature, unset folder, bad dates, and ambiguous/unlinkable parents without writing', async () => {
      // Feature off
      await box.writeJson(SETTINGS, { locationMode: 'vaultRoot', goalFeatureEnabled: false, goalsFolder: GOALS });
      const off = await tco('goal', 'add', 'Nope');
      expect(off.exitCode).toBe(1);
      expect(off.body.error).toBe('Goal feature is off (goalFeatureEnabled is not enabled in plugin settings).');

      // goalsFolder unset
      await box.writeJson(SETTINGS, { locationMode: 'vaultRoot', goalFeatureEnabled: true });
      const unset = await tco('goal', 'add', 'Nope');
      expect(unset.exitCode).toBe(1);
      expect(unset.body.error).toBe('Goals folder is not configured (goalsFolder is not set in .obsidian/plugins/taskchute-plus/data.json).');

      // goalsFolder outside vault
      await enableGoals({ goalsFolder: '../outside' });
      const outside = await tco('goal', 'add', 'Nope');
      expect(outside.exitCode).toBe(1);
      expect(outside.body.error).toContain('Path traversal detected');

      // Setup valid goals folder with twins and an unlinkable (#) goal
      await enableGoals();
      await box.write(`${GOALS}/A/Goal - Twin.md`, '---\nstatus: todo\n---\n');
      await box.write(`${GOALS}/B/Goal - Twin.md`, '---\nstatus: todo\n---\n');
      await box.write(`${GOALS}/Goal - Bad#Name.md`, '---\nstatus: todo\n---\n');
      const before = await box.files();

      expect((await tco('goal', 'add', '   ')).body).toEqual({ success: false, error: 'The goal name must not be empty.', code: 'invalid_argument' });
      expect((await tco('goal', 'add', 'Bad\0Name')).exitCode).toBe(1);
      expect((await tco('goal', 'add', 'Bad\nName')).exitCode).toBe(1);
      expect((await tco('goal', 'add', 'X', '--due', '2026-02-31')).exitCode).toBe(1);
      expect((await tco('goal', 'add', 'X', '--due', '2026/12/31')).exitCode).toBe(1);
      expect((await tco('goal', 'add', 'X', '--purpose', 'abc\0def')).exitCode).toBe(1);
      expect((await tco('goal', 'add', 'X', '--purpose', '---\nfoo')).exitCode).toBe(1);
      expect((await tco('goal', 'add', 'X', '--success-line', '---')).exitCode).toBe(1);

      const ambig = await tco('goal', 'add', 'X', '--parent', 'Twin');
      expect(ambig.exitCode).toBe(1);
      expect(ambig.body.candidates).toEqual([
        { path: `${GOALS}/A/Goal - Twin.md`, name: 'Twin' },
        { path: `${GOALS}/B/Goal - Twin.md`, name: 'Twin' },
      ]);

      const unlinkable = await tco('goal', 'add', 'X', '--parent', 'Bad#Name');
      expect(unlinkable.exitCode).toBe(1);
      expect(unlinkable.body.error).toContain('would not lead back to it');

      expect(await box.files()).toEqual(before);
    });
  });

  describe('tco goal edit', () => {
    it('edits parent, status, due, purpose, and success-line while preserving other frontmatter lines, comments, and notes', async () => {
      await enableGoals();
      await box.write(`${GOALS}/Goal - Parent.md`, '---\nstatus: in-progress\n---\n## 目的\n');
      const targetPath = `${GOALS}/Goal - Target.md`;
      await box.write(targetPath, [
        '---',
        '# keep this comment',
        'status: todo',
        'custom_owner: "me"',
        '---',
        '## 目的',
        '',
        '古い目的',
        '',
        '## 達成ライン',
        '',
        '古い達成ライン',
        '',
        '## メモ',
        '',
        '- 残すメモ',
        '',
      ].join('\n'));

      const edited = await tco(
        'goal', 'edit', 'Target',
        '--parent', 'Parent',
        '--status', 'in-progress',
        '--due', '2026-12-31',
        '--purpose', '新しい目的',
        '--success-line', '新しい達成ライン',
      );

      expect(edited.exitCode).toBeUndefined();
      expect(edited.body).toEqual({
        success: true,
        action: 'goal-edit',
        changed: true,
        changedFields: ['parent', 'status', 'due', 'purpose', 'successLine'],
        rewrittenSiblings: [],
        goal: {
          path: targetPath,
          name: 'Target',
          parent: { path: `${GOALS}/Goal - Parent.md`, name: 'Parent' },
          status: 'in-progress',
          due: '2026-12-31',
          order: null,
        },
        purpose: '新しい目的',
        successLine: '新しい達成ライン',
        warnings: [],
      });
      expect(await box.readText(targetPath)).toBe([
        '---',
        '# keep this comment',
        'status: in-progress',
        'custom_owner: "me"',
        'parent_goal: "[[Goal - Parent]]"',
        'due: 2026-12-31',
        '---',
        '## 目的',
        '',
        '新しい目的',
        '',
        '## 達成ライン',
        '',
        '新しい達成ライン',
        '',
        '## メモ',
        '',
        '- 残すメモ',
        '',
      ].join('\n'));

      // Second identical run writes nothing and succeeds under TCO_READONLY=1.
      const beforeNoop = await box.files();
      process.env.TCO_READONLY = '1';
      const noop = await tco(
        'goal', 'edit', 'Target',
        '--parent', 'Parent',
        '--status', 'in-progress',
        '--due', '2026-12-31',
        '--purpose', '新しい目的',
        '--success-line', '新しい達成ライン',
      );
      expect(noop.exitCode).toBeUndefined();
      expect(noop.body).toMatchObject({ success: true, changed: false, changedFields: [], rewrittenSiblings: [] });
      expect(await box.files()).toEqual(beforeNoop);
      delete process.env.TCO_READONLY;

      // Clear parent and due with --no-parent / --no-due.
      const cleared = await tco('goal', 'edit', 'Target', '--no-parent', '--no-due');
      expect(cleared.exitCode).toBeUndefined();
      expect(cleared.body).toMatchObject({
        changed: true,
        changedFields: ['parent', 'due'],
        goal: { parent: null, due: null },
      });
      const afterClear = await box.readText(targetPath);
      expect(afterClear).not.toContain('parent_goal:');
      expect(afterClear).not.toContain('due:');
      expect(afterClear).toContain('# keep this comment\nstatus: in-progress\ncustom_owner: "me"\n');
    });

    it('keeps existing parent_goal spelling when it already resolves to the requested parent', async () => {
      await enableGoals();
      await box.write(`${GOALS}/Goal - Parent.md`, '---\nstatus: todo\n---\n');
      const childPath = `${GOALS}/Goal - Child.md`;
      await box.write(childPath, `---\nparent_goal: "[[${GOALS}/Goal - Parent]]"\nstatus: todo\n---\n`);
      const before = await box.files();

      const same = await tco('goal', 'edit', 'Child', '--parent', 'Parent');
      expect(same.exitCode).toBeUndefined();
      expect(same.body).toMatchObject({ changed: false, changedFields: [] });
      expect(await box.files()).toEqual(before);
    });

    it('handles English headings, fenced code blocks, missing sections, and empty clears idempotently', async () => {
      await enableGoals();
      const engPath = `${GOALS}/Goal - English.md`;
      await box.write(engPath, [
        '---',
        'status: todo',
        '---',
        '```markdown',
        '## Purpose',
        'inside code fence',
        '```',
        '### Purpose',
        '',
        'Old English purpose',
        '',
        '## Success line',
        '',
        'Old line',
        '',
      ].join('\n'));

      const updated = await tco('goal', 'edit', 'English', '--purpose', 'New purpose', '--success-line', '');
      expect(updated.exitCode).toBeUndefined();
      expect(updated.body).toMatchObject({
        changed: true,
        changedFields: ['purpose', 'successLine'],
        successLine: '',
      });
      const expectedAfterEng = [
        '---',
        'status: todo',
        '---',
        '```markdown',
        '## Purpose',
        'inside code fence',
        '```',
        '### Purpose',
        '',
        'New purpose',
        '',
        '## Success line',
        '',
        '',
      ].join('\n');
      expect(await box.readText(engPath)).toBe(expectedAfterEng);

      // Idempotent second run on trailing cleared section and English heading.
      const againEng = await tco('goal', 'edit', 'English', '--purpose', 'New purpose', '--success-line', '');
      expect(againEng.body).toMatchObject({ changed: false, changedFields: [] });
      expect(await box.readText(engPath)).toBe(expectedAfterEng);

      // Missing sections: empty does nothing; non-empty appends; 2nd run is idempotent.
      const barePath = `${GOALS}/Goal - Bare.md`;
      await box.write(barePath, '---\nstatus: todo\n---\nMemo line\n');
      const clearMissing = await tco('goal', 'edit', 'Bare', '--purpose', '', '--success-line', '');
      expect(clearMissing.body).toMatchObject({ changed: false, changedFields: [] });
      expect(await box.readText(barePath)).toBe('---\nstatus: todo\n---\nMemo line\n');

      const appended = await tco('goal', 'edit', 'Bare', '--purpose', 'Appended purpose');
      expect(appended.body).toMatchObject({ changed: true, changedFields: ['purpose'], purpose: 'Appended purpose' });
      const afterAppend = await box.readText(barePath);
      expect(afterAppend).toBe('---\nstatus: todo\n---\nMemo line\n\n## 目的\n\nAppended purpose\n');

      const appendedAgain = await tco('goal', 'edit', 'Bare', '--purpose', 'Appended purpose');
      expect(appendedAgain.body).toMatchObject({ changed: false, changedFields: [] });
      expect(await box.readText(barePath)).toBe(afterAppend);
    });

    it('reorders siblings with --order like GoalRepository.move without touching unchanged siblings, including parent moves', async () => {
      await enableGoals();
      const aPath = `${GOALS}/Goal - A.md`;
      const bPath = `${GOALS}/Goal - B.md`;
      const cPath = `${GOALS}/Goal - C.md`;
      const pPath = `${GOALS}/Goal - P.md`;
      await box.write(aPath, '---\nstatus: todo\norder: 1\n---\n');
      await box.write(bPath, '---\nstatus: todo\norder: 2\n---\n');
      await box.write(cPath, '---\nstatus: todo\norder: 3\n---\n');
      await box.write(pPath, '---\nstatus: todo\norder: 4\n---\n');

      // Move C to position 2 among root siblings: A stays order: 1 (untouched!), C -> 2, B -> 3, P stays 4 (untouched!).
      const writeSpy = jest.spyOn(VaultService.prototype, 'writeFileIfUnchanged');
      const moved = await tco('goal', 'edit', 'C', '--order', '2');
      const writtenPaths = writeSpy.mock.calls.map(call => call[0]);
      writeSpy.mockRestore();

      expect(moved.exitCode).toBeUndefined();
      expect(moved.body).toMatchObject({
        changed: true,
        changedFields: ['order'],
        rewrittenSiblings: [bPath],
        goal: { path: cPath, order: 2 },
      });
      expect(writtenPaths).toEqual([cPath, bPath]);
      expect(await box.readText(aPath)).toBe('---\nstatus: todo\norder: 1\n---\n');
      expect(await box.readText(cPath)).toBe('---\nstatus: todo\norder: 2\n---\n');
      expect(await box.readText(bPath)).toBe('---\nstatus: todo\norder: 3\n---\n');
      expect(await box.readText(pPath)).toBe('---\nstatus: todo\norder: 4\n---\n');

      // Second identical run writes nothing.
      const noop = await tco('goal', 'edit', 'C', '--order', '2');
      expect(noop.body).toMatchObject({ changed: false, changedFields: [], rewrittenSiblings: [] });

      // Move B under P at order 1, then move C under P at order 1 (shifts B -> 2).
      const moveB = await tco('goal', 'edit', 'B', '--parent', 'P', '--order', '1');
      expect(moveB.body).toMatchObject({
        changed: true,
        changedFields: ['parent', 'order'],
        rewrittenSiblings: [],
        goal: { parent: { path: pPath, name: 'P' }, order: 1 },
      });

      const moveC = await tco('goal', 'edit', 'C', '--parent', 'P', '--order', '1');
      expect(moveC.body).toMatchObject({
        changed: true,
        changedFields: ['parent', 'order'],
        rewrittenSiblings: [bPath],
        goal: { parent: { path: pPath, name: 'P' }, order: 1 },
      });
      expect(await box.readText(bPath)).toContain('order: 2\n');
    });

    it('rejects cyclic parents (self, child, grandchild) without modifying any files', async () => {
      await enableGoals();
      await box.write(`${GOALS}/Goal - Root.md`, '---\nstatus: todo\n---\n');
      await box.write(`${GOALS}/Goal - Child.md`, '---\nparent_goal: "[[Goal - Root]]"\nstatus: todo\n---\n');
      await box.write(`${GOALS}/Goal - Grandchild.md`, '---\nparent_goal: "[[Goal - Child]]"\nstatus: todo\n---\n');
      const before = await box.files();

      for (const badParent of ['Root', 'Child', 'Grandchild']) {
        const res = await tco('goal', 'edit', 'Root', '--parent', badParent);
        expect(res.exitCode).toBe(1);
        expect(res.body).toEqual({
          success: false,
          error: 'A goal cannot sit under itself or a goal below it.',
          code: 'conflict',
        });
      }
      expect(await box.files()).toEqual(before);
    });

    it('rolls back target and previously updated siblings if a later sibling write fails', async () => {
      await enableGoals();
      const aPath = `${GOALS}/Goal - A.md`;
      const bPath = `${GOALS}/Goal - B.md`;
      const cPath = `${GOALS}/Goal - C.md`;
      const origA = '---\nstatus: todo\norder: 1\n---\n';
      const origB = '---\nstatus: todo\norder: 2\n---\n';
      const origC = '---\nstatus: todo\norder: 3\n---\n';
      await box.write(aPath, origA);
      await box.write(bPath, origB);
      await box.write(cPath, origC);

      const realWrite = VaultService.prototype.writeFileIfUnchanged;
      const spy = jest.spyOn(VaultService.prototype, 'writeFileIfUnchanged').mockImplementation(async function (this: VaultService, p: string, content: string, expected: VaultFileSnapshot | null) {
        if (p === bPath && content.includes('order: 3')) throw new Error('sibling write failed');
        return realWrite.call(this, p, content, expected);
      });

      const failed = await tco('goal', 'edit', 'C', '--order', '1');
      spy.mockRestore();

      expect(failed.exitCode).toBe(1);
      expect(failed.body.error).toContain('sibling write failed');
      expect(failed.body.error).toContain('All previously updated goal notes were restored.');
      expect(await box.readText(aPath)).toBe(origA);
      expect(await box.readText(bPath)).toBe(origB);
      expect(await box.readText(cPath)).toBe(origC);
    });

    it('rejects conflicting/missing/invalid options and returns candidates for ambiguous goals without writing', async () => {
      await enableGoals();
      await box.write(`${GOALS}/A/Goal - Twin.md`, '---\nstatus: todo\n---\n');
      await box.write(`${GOALS}/B/Goal - Twin.md`, '---\nstatus: todo\n---\n');
      await box.write(`${GOALS}/Goal - One.md`, '---\nstatus: todo\n---\n');
      const before = await box.files();

      expect((await tco('goal', 'edit', 'One')).exitCode).toBe(1);
      expect((await tco('goal', 'edit', 'One', '--parent', 'Twin', '--no-parent')).body.error).toBe(
        '--parent and --no-parent cannot be used together.',
      );
      expect((await tco('goal', 'edit', 'One', '--due', '2026-12-31', '--no-due')).body.error).toBe(
        '--due and --no-due cannot be used together.',
      );
      expect((await tco('goal', 'edit', 'One', '--status', 'completed')).exitCode).toBe(1);
      expect((await tco('goal', 'edit', 'One', '--due', '2026-02-31')).exitCode).toBe(1);
      expect((await tco('goal', 'edit', 'One', '--order', '0')).exitCode).toBe(1);
      expect((await tco('goal', 'edit', 'One', '--order', '-2')).exitCode).toBe(1);
      expect((await tco('goal', 'edit', 'One', '--order', '1.5')).exitCode).toBe(1);
      expect((await tco('goal', 'edit', 'One', '--order', 'abc')).exitCode).toBe(1);
      expect((await tco('goal', 'edit', 'One', '--purpose', 'bad\0text')).exitCode).toBe(1);
      expect((await tco('goal', 'edit', 'One', '--purpose', '---')).exitCode).toBe(1);

      const ambig = await tco('goal', 'edit', 'Twin', '--status', 'done');
      expect(ambig.exitCode).toBe(1);
      expect(ambig.body.candidates).toEqual([
        { path: `${GOALS}/A/Goal - Twin.md`, name: 'Twin' },
        { path: `${GOALS}/B/Goal - Twin.md`, name: 'Twin' },
      ]);

      expect(await box.files()).toEqual(before);
    });

    it('prints readable human output for goal add and goal edit', async () => {
      await enableGoals();

      const added = await box.text(services => goalAddCommand(services, 'Readable', {
        json: false,
        due: '2026-12-31',
        purpose: 'Ship it',
      }));
      expect(added.stdout).toContain('Created goal "Readable"');
      expect(added.stdout).toContain('due          2026-12-31');
      expect(added.stdout).toContain('purpose      Ship it');

      const edited = await box.text(services => goalEditCommand(services, 'Readable', {
        json: false,
        status: 'in-progress',
      }));
      expect(edited.stdout).toContain('Edited goal "Readable"');
      expect(edited.stdout).toContain('changed      status');

      const unchanged = await box.text(services => goalEditCommand(services, 'Readable', {
        json: false,
        status: 'in-progress',
      }));
      expect(unchanged.stdout).toBe(`No changes to goal "Readable" (${GOALS}/Goal - Readable.md)`);
    });
  });
});
