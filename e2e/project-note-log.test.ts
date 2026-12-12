import { readFileSync, writeFileSync } from 'node:fs';
import { Sandbox } from './tco';

describe('E2E: project note log sync (LEV-479)', () => {
  let box: Sandbox;

  beforeEach(() => {
    box = new Sandbox();
  });

  afterEach(() => {
    box.dispose();
  });

  it('copies running, multiline, stop, and review comments to the project note in descending date order', () => {
    // 1. Create a project and pre-seed an older date block under ## ログ
    const addedProj = box.json<{ project: { path: string; linkValue: string } }>('project', 'add', '発表準備');
    expect(addedProj.status).toBe(0);
    const projectRel = addedProj.body.project.path;
    const projectAbs = box.path(projectRel);
    const initialNote = readFileSync(projectAbs, 'utf-8');
    writeFileSync(
      projectAbs,
      `${initialNote.trimEnd()}\n\n## ログ\n- [[2020-01-01]]\n    - 過去の準備\n        - ✓ 完了済み\n`,
      'utf-8',
    );

    // 2. Create task and link to project via edit --project
    const addedTask = box.json<{ taskId: string; date: string }>('add', 'スライド作成');
    expect(addedTask.status).toBe(0);
    const { taskId, date: today } = addedTask.body;

    const linked = box.json('edit', taskId, '--project', addedProj.body.project.linkValue);
    expect(linked.status).toBe(0);

    // 3. start -> comment (single & multiline) -> stop --comment -> review --comment -> review --comment ""
    expect(box.json('start', taskId).status).toBe(0);

    const c1 = box.json<{ comment: { at: number }; warnings?: unknown }>('comment', taskId, '構成を固めた');
    expect(c1.status).toBe(0);
    expect(c1.body.warnings).toBeUndefined();

    const c2 = box.json<{ comment: { at: number } }>('comment', taskId, '図解を追加\nフォントも統一');
    expect(c2.status).toBe(0);

    const stopped = box.json<{ warnings?: unknown }>('stop', taskId, '--comment', '初稿完成');
    expect(stopped.status).toBe(0);
    expect(stopped.body.warnings).toBeUndefined();

    const afterStop = readFileSync(projectAbs, 'utf-8');
    expect(afterStop).toMatch(new RegExp(
      `## ログ\\n- \\[\\[${today}\\]\\]\\n    - スライド作成\\n        - \\d{2}:\\d{2} 構成を固めた\\n        - \\d{2}:\\d{2} 図解を追加\\n            - フォントも統一\\n        - ✓ 初稿完成\\n\\n- \\[\\[2020-01-01\\]\\]\\n    - 過去の準備\\n        - ✓ 完了済み\\n$`,
    ));
    expect(afterStop.indexOf(`[[${today}]]`)).toBeLessThan(afterStop.indexOf('[[2020-01-01]]'));

    // review --comment replaces ✓ entry in place
    const reviewed = box.json('review', taskId, '--comment', 'レビュー反映まで完了');
    expect(reviewed.status).toBe(0);
    const afterReview = readFileSync(projectAbs, 'utf-8');
    expect(afterReview).toContain('        - ✓ レビュー反映まで完了\n');
    expect(afterReview).not.toContain('初稿完成');

    // review --comment "" removes the ✓ entry while keeping running comments and older date
    const cleared = box.json('review', taskId, '--comment', '');
    expect(cleared.status).toBe(0);
    const afterClear = readFileSync(projectAbs, 'utf-8');
    expect(afterClear).not.toContain('レビュー反映まで完了');
    expect(afterClear).toContain('構成を固めた');
    expect(afterClear).toContain('[[2020-01-01]]');
  });

  it('supports --dry-run, TCO_READONLY=1, and emits warnings when project note is missing', () => {
    const addedProj = box.json<{ project: { path: string; linkValue: string } }>('project', 'add', '安全確認');
    const projectAbs = box.path(addedProj.body.project.path);
    const beforeProj = readFileSync(projectAbs, 'utf-8');

    const addedTask = box.json<{ taskId: string }>('add', '確認タスク', '--project', addedProj.body.project.linkValue);
    const { taskId } = addedTask.body;
    expect(box.json('start', taskId).status).toBe(0);

    // --dry-run plans write to project note without modifying disk
    const dry = box.json<{ dryRun: boolean; plannedWrites: Array<{ op: string; path: string }> }>(
      'comment', taskId, 'ドライラン', '--dry-run',
    );
    expect(dry.status).toBe(0);
    expect(dry.body.dryRun).toBe(true);
    expect(dry.body.plannedWrites).toEqual(expect.arrayContaining([
      expect.objectContaining({ op: 'write', path: projectAbs }),
    ]));
    expect(readFileSync(projectAbs, 'utf-8')).toBe(beforeProj);

    // TCO_READONLY=1 refuses and writes nothing
    const ro = box.runWithEnv({ TCO_READONLY: '1' }, 'stop', taskId, '--comment', '拒否される', '--json');
    expect(ro.status).toBe(1);
    const roBody = JSON.parse(ro.stdout) as { error: string; plannedWrites: Array<{ op: string; path: string }> };
    expect(roBody.error).toBe('TCO_READONLY is set; refusing to write');
    expect(roBody.plannedWrites).toEqual(expect.arrayContaining([
      expect.objectContaining({ op: 'write', path: projectAbs }),
    ]));
    expect(readFileSync(projectAbs, 'utf-8')).toBe(beforeProj);

    // Missing project link -> succeeds with project-not-found warning
    const broken = box.json<{ taskId: string; filePath: string }>('add', 'リンク切れタスク', '--project', '[[存在しない]]');
    expect(box.json('start', broken.body.taskId).status).toBe(0);
    const warned = box.json<{ warnings: Array<{ code: string; path: string; message: string }> }>(
      'stop', broken.body.taskId, '--comment', '警告テスト',
    );
    expect(warned.status).toBe(0);
    expect(warned.body.warnings).toEqual([{
      code: 'project-not-found',
      path: broken.body.filePath,
      message: 'Project note for "存在しない" was not found; the comment was not copied to a project note.',
    }]);

    // Human output prints Warning: line
    const human = box.run('review', broken.body.taskId, '--comment', '人向け警告');
    expect(human.status).toBe(0);
    expect(human.stdout).toContain('Warning: Project note for "存在しない" was not found; the comment was not copied to a project note.');
  });
});
