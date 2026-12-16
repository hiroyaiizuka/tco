import { rename, unlink } from 'node:fs/promises';
import { runCli } from '../../src/cli';
import { VaultService, type VaultFileSnapshot } from '../../src/services/VaultService';
import { commentCommand } from '../../src/commands/comment';
import { stopCommand } from '../../src/commands/stop';
import { reviewCommand } from '../../src/commands/review';
import { ExecutionSandbox, LOG, at, posixRelative } from './execution-sandbox';

const DAY = '2026-02-26';
const NEXT_DAY = '2026-02-27';
const TASK_ID = 'tc-task-proj-001';
const TASK_PATH = 'TaskChute/Task/登壇発表.md';
const PROJECT_PATH = 'TaskChute/Projects/Project - 登壇発表.md';

describe('project note log sync (LEV-479)', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(async () => {
    delete process.env.TCO_READONLY;
    await box.tearDown();
  });

  async function seedProject(content = '---\nstatus: in-progress\n---\n# 登壇発表\n\n準備メモ。\n'): Promise<void> {
    await box.write(PROJECT_PATH, content);
  }

  async function seedTask(extraFrontmatter: string[] = ['project: "[[Project - 登壇発表]]"']): Promise<void> {
    await box.write(TASK_PATH, [
      '---',
      `taskId: "${TASK_ID}"`,
      `target_date: "${DAY}"`,
      'scheduled_time: "09:00"',
      ...extraFrontmatter,
      'tags:',
      '  - task',
      '---',
      '',
      '# 登壇発表',
      '',
    ].join('\n'));
  }

  it('copies running comments (single & multiline) and stop/review execution comments to the project note', async () => {
    await seedProject();
    await seedTask();

    await box.start(TASK_ID, at(DAY, '09:00:00'));

    // Single-line running comment creates ## ログ section
    const c1 = await box.comment(TASK_ID, '資料の骨子ができた', at(DAY, '09:10:00'));
    expect(c1.exitCode).toBeUndefined();
    expect(c1.body).not.toHaveProperty('warnings');
    expect(await box.readText(PROJECT_PATH)).toBe([
      '---',
      'status: in-progress',
      '---',
      '# 登壇発表',
      '',
      '準備メモ。',
      '',
      '## ログ',
      `- [[${DAY}]]`,
      '    - 登壇発表',
      '        - 09:10 資料の骨子ができた',
      '',
    ].join('\n'));

    // Same-minute identical running comment is idempotent on the project note (nothing written)
    const writeSpy = jest.spyOn(VaultService.prototype, 'writeFileIfUnchanged');
    await box.comment(TASK_ID, '資料の骨子ができた', at(DAY, '09:10:30'));
    expect(writeSpy.mock.calls.filter(([file]) => file === PROJECT_PATH)).toHaveLength(0);
    writeSpy.mockRestore();

    // Multiline running comment uses 4-space child bullets
    await box.comment(TASK_ID, 'デモ確認\nスライド3枚目を修正', at(DAY, '09:20:00'));
    // Day comment never touches the project note
    const beforeDayComment = await box.readText(PROJECT_PATH);
    await box.dayComment('今日は集中できた', at(DAY, '09:25:00'));
    expect(await box.readText(PROJECT_PATH)).toBe(beforeDayComment);

    // stop --comment appends ✓ entry after running comments
    const stopped = await box.stop(TASK_ID, at(DAY, '09:30:00'), undefined, {
      comment: '無事やり切れた\n次は時間を5分短くする',
      focus: '4',
      energy: '5',
    });
    expect(stopped.exitCode).toBeUndefined();
    expect(stopped.body).not.toHaveProperty('warnings');
    expect(await box.readText(PROJECT_PATH)).toBe([
      '---',
      'status: in-progress',
      '---',
      '# 登壇発表',
      '',
      '準備メモ。',
      '',
      '## ログ',
      `- [[${DAY}]]`,
      '    - 登壇発表',
      '        - 09:10 資料の骨子ができた',
      '        - 09:20 デモ確認',
      '            - スライド3枚目を修正',
      '        - ✓ 無事やり切れた',
      '            - 次は時間を5分短くする',
      '',
    ].join('\n'));

    // review --focus only does not touch the project note
    const writeSpyFocus = jest.spyOn(VaultService.prototype, 'writeFileIfUnchanged');
    const focusOnly = await box.review(TASK_ID, at(DAY, '10:00:00'), { focus: '5' });
    expect(focusOnly.exitCode).toBeUndefined();
    expect(writeSpyFocus.mock.calls.filter(([file]) => file === PROJECT_PATH)).toHaveLength(0);
    writeSpyFocus.mockRestore();

    // review --comment updates the execution comment in place
    const reviewed = await box.review(TASK_ID, at(DAY, '10:05:00'), { comment: '質疑応答も盛り上がった' });
    expect(reviewed.exitCode).toBeUndefined();
    expect(reviewed.body).not.toHaveProperty('warnings');
    expect(await box.readText(PROJECT_PATH)).toBe([
      '---',
      'status: in-progress',
      '---',
      '# 登壇発表',
      '',
      '準備メモ。',
      '',
      '## ログ',
      `- [[${DAY}]]`,
      '    - 登壇発表',
      '        - 09:10 資料の骨子ができた',
      '        - 09:20 デモ確認',
      '            - スライド3枚目を修正',
      '        - ✓ 質疑応答も盛り上がった',
      '',
    ].join('\n'));

    // review --comment with identical text does not rewrite the project note
    const writeSpySame = jest.spyOn(VaultService.prototype, 'writeFileIfUnchanged');
    await box.review(TASK_ID, at(DAY, '10:06:00'), { comment: '質疑応答も盛り上がった' });
    expect(writeSpySame.mock.calls.filter(([file]) => file === PROJECT_PATH)).toHaveLength(0);
    writeSpySame.mockRestore();

    // review --comment "" removes only the execution comment, keeping running comments
    const cleared = await box.review(TASK_ID, at(DAY, '10:10:00'), { comment: '' });
    expect(cleared.exitCode).toBeUndefined();
    expect(await box.readText(PROJECT_PATH)).toBe([
      '---',
      'status: in-progress',
      '---',
      '# 登壇発表',
      '',
      '準備メモ。',
      '',
      '## ログ',
      `- [[${DAY}]]`,
      '    - 登壇発表',
      '        - 09:10 資料の骨子ができた',
      '        - 09:20 デモ確認',
      '            - スライド3枚目を修正',
      '',
    ].join('\n'));
  });

  it('clears the last execution comment cleanly and does not create an empty log section when absent', async () => {
    await seedProject();
    await seedTask();
    await box.start(TASK_ID, at(DAY, '09:00:00'));
    await box.stop(TASK_ID, at(DAY, '09:30:00'), undefined, { comment: 'いったんメモ' });
    expect(await box.readText(PROJECT_PATH)).toContain('        - ✓ いったんメモ');

    await box.review(TASK_ID, at(DAY, '09:40:00'), { comment: '' });
    expect(await box.readText(PROJECT_PATH)).toBe([
      '---',
      'status: in-progress',
      '---',
      '# 登壇発表',
      '',
      '準備メモ。',
      '',
      '## ログ',
      '',
    ].join('\n'));

    // When the project note has no ## ログ heading, clearing a comment does not create one
    const noLogContent = '---\nstatus: in-progress\n---\n# 登壇発表\n';
    await seedProject(noLogContent);
    await box.writeJson(`${LOG}/2026-02-tasks.json`, {
      taskExecutions: {
        [DAY]: [{
          taskTitle: '登壇発表',
          taskPath: TASK_PATH,
          taskId: TASK_ID,
          instanceId: 'snap-1',
          startTime: '11:00:00',
          stopTime: '11:30:00',
          executionComment: '削除対象',
        }],
      },
      dailySummary: {},
      meta: {},
    });
    const writeSpy = jest.spyOn(VaultService.prototype, 'writeFileIfUnchanged');
    await box.review(TASK_ID, at(DAY, '12:00:00'), { comment: '', instance: 'snap-1' });
    expect(writeSpy.mock.calls.filter(([file]) => file === PROJECT_PATH)).toHaveLength(0);
    expect(await box.readText(PROJECT_PATH)).toBe(noLogContent);
    writeSpy.mockRestore();
  });

  it('logs a cross-midnight execution under the start date block', async () => {
    await seedProject('---\nstatus: in-progress\n---\n# 登壇発表\n\n## ログ\n- [[2026-02-20]]\n    - 過去タスク\n        - ✓ 完了\n');
    await seedTask();
    await box.start(TASK_ID, at(DAY, '23:50:00'));

    // Running comment after midnight still goes under the start day (DAY)
    await box.comment(TASK_ID, '深夜作業中', at(NEXT_DAY, '00:05:00'), DAY);
    await box.stop(TASK_ID, at(NEXT_DAY, '00:15:00'), DAY, { comment: '深夜に完了' });

    const note = await box.readText(PROJECT_PATH);
    expect(note).toBe([
      '---',
      'status: in-progress',
      '---',
      '# 登壇発表',
      '',
      '## ログ',
      `- [[${DAY}]]`,
      '    - 登壇発表',
      '        - 00:05 深夜作業中',
      '        - ✓ 深夜に完了',
      '',
      '- [[2026-02-20]]',
      '    - 過去タスク',
      '        - ✓ 完了',
      '',
    ].join('\n'));
  });

  it.each([
    ['[[Project - 登壇発表]]', ['project: "[[Project - 登壇発表]]"']],
    ['[[TaskChute/Projects/Project - 登壇発表]]', ['project: "[[TaskChute/Projects/Project - 登壇発表]]"']],
    ['bare project name', ['project: "Project - 登壇発表"']],
    ['explicit project_path over project', ['project_path: "TaskChute/Projects/Project - 登壇発表.md"', 'project: "[[Missing]]"']],
  ])('resolves project link via %s and uses frontmatter title when present', async (_label, frontmatter) => {
    await seedProject();
    await seedTask(['title: "  表示名タイトル  "', ...frontmatter]);

    await box.start(TASK_ID, at(DAY, '09:00:00'));
    await box.stop(TASK_ID, at(DAY, '09:15:00'), undefined, { comment: '解決できた' });

    const note = await box.readText(PROJECT_PATH);
    expect(note).toContain('    - 表示名タイトル\n        - ✓ 解決できた\n');
  });

  it('falls back to findTaskByTaskId when the task note moved after start, and treats deleted notes as unlinked', async () => {
    await seedProject();
    await seedTask();
    await box.start(TASK_ID, at(DAY, '09:00:00'));

    // Move task note before stop
    const movedPath = 'TaskChute/Task/登壇発表-改名後.md';
    await rename(box.path(TASK_PATH), box.path(movedPath));

    const stopped = await box.stop(TASK_ID, at(DAY, '09:20:00'), undefined, { comment: '移動後に完了' });
    expect(stopped.exitCode).toBeUndefined();
    expect(stopped.body).not.toHaveProperty('warnings');
    expect(await box.readText(PROJECT_PATH)).toContain('    - 登壇発表-改名後\n        - ✓ 移動後に完了\n');

    // Review also finds the moved note by taskId
    const reviewed = await box.review(TASK_ID, at(DAY, '09:30:00'), { comment: '移動後に更新' });
    expect(reviewed.exitCode).toBeUndefined();
    expect(await box.readText(PROJECT_PATH)).toContain('    - 登壇発表-改名後\n        - ✓ 移動後に更新\n');
    expect(await box.readText(PROJECT_PATH)).not.toContain('移動後に完了');

    // Delete task note completely -> review still succeeds, no warning, project note unchanged
    const beforeDeleteReview = await box.readText(PROJECT_PATH);
    await unlink(box.path(movedPath));
    const afterDelete = await box.review(TASK_ID, at(DAY, '09:35:00'), { comment: '削除後メモ' });
    expect(afterDelete.exitCode).toBeUndefined();
    expect(afterDelete.body).not.toHaveProperty('warnings');
    expect(await box.readText(PROJECT_PATH)).toBe(beforeDeleteReview);
  });

  it('does nothing for tasks without a project (including empty or non-string frontmatter)', async () => {
    await seedProject();
    await seedTask(['project: ""']);
    const initial = await box.readText(PROJECT_PATH);

    await box.start(TASK_ID, at(DAY, '09:00:00'));
    const c = await box.comment(TASK_ID, 'メモ', at(DAY, '09:10:00'));
    const s = await box.stop(TASK_ID, at(DAY, '09:20:00'), undefined, { comment: '終わり' });
    const r = await box.review(TASK_ID, at(DAY, '09:30:00'), { comment: '更新' });

    for (const run of [c, s, r]) {
      expect(run.exitCode).toBeUndefined();
      expect(run.body).not.toHaveProperty('warnings');
    }
    expect(await box.readText(PROJECT_PATH)).toBe(initial);
  });

  it('warns without failing when the linked project note is missing or is a legacy project-instructions note', async () => {
    // 1. Missing project note
    await seedTask(['project: "[[存在しないプロジェクト]]"']);
    await box.start(TASK_ID, at(DAY, '09:00:00'));

    const c = await box.comment(TASK_ID, '途中メモ', at(DAY, '09:10:00'));
    expect(c.exitCode).toBeUndefined();
    expect(c.body.warnings).toEqual([{
      code: 'project-not-found',
      path: TASK_PATH,
      message: 'Project note for "存在しないプロジェクト" was not found; the comment was not copied to a project note.',
    }]);

    // Human output also prints Warning: line
    const commentText = await box.text(services =>
      commentCommand(services, TASK_ID, ['人向け警告確認'], { json: false }, at(DAY, '09:12:00')));
    expect(commentText.stdout).toContain('Warning: Project note for "存在しないプロジェクト" was not found; the comment was not copied to a project note.');

    const stopText = await box.text(services =>
      stopCommand(services, TASK_ID, { json: false, comment: '終了メモ' }, at(DAY, '09:20:00')));
    expect(stopText.stdout).toContain('Warning: Project note for "存在しないプロジェクト" was not found; the comment was not copied to a project note.');

    // review --focus only emits NO warning even though project link is broken
    const focusOnly = await box.review(TASK_ID, at(DAY, '09:25:00'), { focus: '4' });
    expect(focusOnly.exitCode).toBeUndefined();
    expect(focusOnly.body).not.toHaveProperty('warnings');

    const reviewText = await box.text(services =>
      reviewCommand(services, TASK_ID, { json: false, comment: '見直しメモ' }, at(DAY, '09:30:00')));
    expect(reviewText.stdout).toContain('Warning: Project note for "存在しないプロジェクト" was not found; the comment was not copied to a project note.');

    // 2. Legacy project-instructions note must NOT be modified
    const instructionsPath = 'TaskChute/Projects/Project - 登壇発表 の指示.md';
    const instructionsContent = '---\ntaskchute_kind: project-instructions\n---\n\n指示本文\n';
    await box.write(instructionsPath, instructionsContent);
    await seedTask(['project: "[[Project - 登壇発表 の指示]]"']);

    const reviewedLegacy = await box.review(TASK_ID, at(DAY, '09:35:00'), { comment: '指示ノートには書かない' });
    expect(reviewedLegacy.exitCode).toBeUndefined();
    expect(reviewedLegacy.body.warnings).toEqual([{
      code: 'project-not-found',
      path: TASK_PATH,
      message: 'Project note for "Project - 登壇発表 の指示" was not found; the comment was not copied to a project note.',
    }]);
    expect(await box.readText(instructionsPath)).toBe(instructionsContent);
  });

  it('includes the project note in --dry-run plannedWrites and refuses under TCO_READONLY=1', async () => {
    await seedProject();
    await seedTask();
    const initialProject = await box.readText(PROJECT_PATH);

    const runCliJson = async (args: string[]): Promise<{ exitCode: number | undefined; body: Record<string, unknown> }> => {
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
    };

    const plannedPaths = (body: Record<string, unknown>): string[] =>
      (body.plannedWrites as Array<{ op: string; path: string }>).map(w => `${w.op} ${posixRelative(box.workDir, w.path)}`);

    // Start for real on today
    const added = await runCliJson(['add', 'ドライランタスク', '--project', '[[Project - 登壇発表]]']);
    const id = added.body.taskId as string;
    await runCliJson(['start', id]);

    // 1. comment --dry-run
    const dryComment = await runCliJson(['comment', id, 'ドライランメモ', '--dry-run']);
    expect(dryComment.exitCode).toBeUndefined();
    expect(dryComment.body.dryRun).toBe(true);
    expect(plannedPaths(dryComment.body)).toContain(`write vault/${PROJECT_PATH}`);
    expect(await box.readText(PROJECT_PATH)).toBe(initialProject);

    // 2. comment under TCO_READONLY=1
    process.env.TCO_READONLY = '1';
    const readonlyComment = await runCliJson(['comment', id, '読み取り専用']);
    delete process.env.TCO_READONLY;
    expect(readonlyComment.exitCode).toBe(1);
    expect(readonlyComment.body.error).toBe('TCO_READONLY is set; refusing to write');
    expect(plannedPaths(readonlyComment.body)).toContain(`write vault/${PROJECT_PATH}`);
    expect(await box.readText(PROJECT_PATH)).toBe(initialProject);

    // 3. stop --comment --dry-run
    const dryStop = await runCliJson(['stop', id, '--comment', 'ドライラン完了', '--dry-run']);
    expect(dryStop.exitCode).toBeUndefined();
    expect(dryStop.body.dryRun).toBe(true);
    expect(plannedPaths(dryStop.body)).toContain(`write vault/${PROJECT_PATH}`);
    expect(await box.readText(PROJECT_PATH)).toBe(initialProject);

    // Stop for real without comment, then test review --comment --dry-run and TCO_READONLY=1
    await runCliJson(['stop', id]);
    expect(await box.readText(PROJECT_PATH)).toBe(initialProject);

    const dryReview = await runCliJson(['review', id, '--comment', 'ドライラン振り返り', '--dry-run']);
    expect(dryReview.exitCode).toBeUndefined();
    expect(dryReview.body.dryRun).toBe(true);
    expect(plannedPaths(dryReview.body)).toContain(`write vault/${PROJECT_PATH}`);
    expect(await box.readText(PROJECT_PATH)).toBe(initialProject);

    process.env.TCO_READONLY = '1';
    const readonlyReview = await runCliJson(['review', id, '--comment', '読み取り専用振り返り']);
    delete process.env.TCO_READONLY;
    expect(readonlyReview.exitCode).toBe(1);
    expect(readonlyReview.body.error).toBe('TCO_READONLY is set; refusing to write');
    expect(plannedPaths(readonlyReview.body)).toContain(`write vault/${PROJECT_PATH}`);
    expect(await box.readText(PROJECT_PATH)).toBe(initialProject);
  });

  it('preserves existing AI task warning alongside project-not-found warnings on stop', async () => {
    await seedTask(['ai_task: true', 'project: "[[MissingAIProject]]"']);
    await box.start(TASK_ID, at(DAY, '09:00:00'), undefined, undefined, true);

    const stopped = await box.stop(TASK_ID, at(DAY, '09:15:00'), undefined, { comment: 'AIメモ' });
    expect(stopped.exitCode).toBeUndefined();
    expect(typeof stopped.body.warning).toBe('string');
    expect(stopped.body.warnings).toEqual([{
      code: 'project-not-found',
      path: TASK_PATH,
      message: 'Project note for "MissingAIProject" was not found; the comment was not copied to a project note.',
    }]);
  });

  it('keeps the running timer when writing the project note fails on stop so retrying stop succeeds', async () => {
    await seedProject();
    await seedTask();
    await box.start(TASK_ID, at(DAY, '09:00:00'));

    const realWriteFile = VaultService.prototype.writeFileIfUnchanged;
    let failedOnce = false;
    const writeSpy = jest.spyOn(VaultService.prototype, 'writeFileIfUnchanged').mockImplementation(async function (
      this: VaultService,
      vaultRelativePath: string,
      content: string,
      expected: VaultFileSnapshot | null,
    ) {
      if (!failedOnce && vaultRelativePath === PROJECT_PATH) {
        failedOnce = true;
        throw Object.assign(new Error(`EACCES: permission denied, '${vaultRelativePath}'`), { code: 'EACCES' });
      }
      return realWriteFile.call(this, vaultRelativePath, content, expected);
    });

    const failed = await box.stop(TASK_ID, at(DAY, '09:30:00'), undefined, { comment: '再試行で書かれるコメント' });
    writeSpy.mockRestore();

    expect(failed.exitCode).toBe(1);
    expect(String(failed.body.error)).toContain('EACCES');
    const runningAfterFailure = await box.readJson<Array<{ taskId?: string }>>(`${LOG}/running-task.json`);
    expect(runningAfterFailure).toHaveLength(1);
    expect(runningAfterFailure[0].taskId).toBe(TASK_ID);

    const retried = await box.stop(TASK_ID, at(DAY, '09:30:00'), undefined, { comment: '再試行で書かれるコメント' });
    expect(retried.exitCode).toBeUndefined();
    expect(retried.body).toMatchObject({ success: true, executionComment: '再試行で書かれるコメント' });
    expect(await box.readJson<unknown[]>(`${LOG}/running-task.json`)).toEqual([]);
    expect(await box.readText(PROJECT_PATH)).toContain('        - ✓ 再試行で書かれるコメント\n');
  });
});
