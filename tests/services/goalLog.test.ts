import {
  PURPOSE_HEADINGS,
  SUCCESS_LINE_HEADINGS,
  appendGoalLog,
  formatGoalLogLine,
  normalizeGoalLogText,
  replaceGoalSection,
} from '../../src/services/goalSections';
import { buildGoalLogTaskLink } from '../../src/services/GoalLogService';
import { GOAL_TEMPLATE_HEADINGS, goalNoteTemplate } from '../../src/services/goalConfig';

describe('normalizeGoalLogText & formatGoalLogLine', () => {
  it('trims whitespace and collapses internal newlines like plugin AiProposalApplier.logLines', () => {
    expect(normalizeGoalLogText('  対象は初心者に\n  絞る  ')).toBe('対象は初心者に 絞る');
    expect(normalizeGoalLogText('1行目\r\n2行目\r3行目')).toBe('1行目 2行目 3行目');
    expect(normalizeGoalLogText('tab\tok')).toBe('tab\tok');
  });

  it('rejects empty text, NUL bytes, and unsafe control characters', () => {
    expect(() => normalizeGoalLogText('')).toThrow('Log text must not be empty.');
    expect(() => normalizeGoalLogText('   \n\t  ')).toThrow('Log text must not be empty.');
    expect(() => normalizeGoalLogText('bad\0text')).toThrow('control characters');
    expect(() => normalizeGoalLogText('bell\x07text')).toThrow('control characters');
    expect(() => normalizeGoalLogText('esc\x1b[31m')).toThrow('control characters');
    expect(() => normalizeGoalLogText('del\x7f')).toThrow('control characters');
  });

  it('formats log lines with or without a full-width parenthesized task wikilink', () => {
    expect(formatGoalLogLine('2026-12-12', '初稿を作成した')).toBe('- 2026-12-12 初稿を作成した');
    expect(formatGoalLogLine('2026-12-12', '初稿を作成した', '[[スライドを作る]]'))
      .toBe('- 2026-12-12 初稿を作成した（[[スライドを作る]]）');
  });
});

describe('appendGoalLog (byte-for-byte parity with plugin AiProposalApplier.appendLog)', () => {
  it('appends under ## メモ on the standard template and appends a second entry cleanly', () => {
    const template = `---\nstatus: todo\n---\n${goalNoteTemplate()}`;
    const first = appendGoalLog(template, '- 2026-12-12 1回目');

    expect(first.addedNotesHeading).toBe(false);
    expect(first.content).toBe([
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
      '- 2026-12-12 1回目',
      '',
    ].join('\n'));

    const second = appendGoalLog(first.content, '- 2026-12-13 2回目');
    expect(second.addedNotesHeading).toBe(false);
    expect(second.content).toBe([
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
      '- 2026-12-12 1回目',
      '',
      '- 2026-12-13 2回目',
      '',
    ].join('\n'));
  });

  it('inserts ## メモ before logging when the note ends in ## 達成ライン, so later section edits keep the log intact', () => {
    const raw = [
      '---',
      'status: in-progress',
      '---',
      '## 目的',
      '',
      '講座で実演する',
      '',
      '## 達成ライン',
      '',
      '受講者 30 人が動かせる',
      '',
    ].join('\n');

    const logged = appendGoalLog(raw, '- 2026-12-12 構成を決めた');
    expect(logged.addedNotesHeading).toBe(true);
    expect(logged.content).toBe([
      '---',
      'status: in-progress',
      '---',
      '## 目的',
      '',
      '講座で実演する',
      '',
      '## 達成ライン',
      '',
      '受講者 30 人が動かせる',
      '',
      '## メモ',
      '',
      '- 2026-12-12 構成を決めた',
      '',
    ].join('\n'));

    // Rewriting ## 達成ライン afterwards must not wipe the appended log line.
    const rewritten = replaceGoalSection(
      logged.content,
      SUCCESS_LINE_HEADINGS,
      GOAL_TEMPLATE_HEADINGS.successLine,
      '受講者 50 人が動かせる',
    );
    expect(rewritten).toContain('## 達成ライン\n\n受講者 50 人が動かせる\n\n## メモ\n\n- 2026-12-12 構成を決めた\n');
  });

  it('inserts ## メモ when the note ends in ## 目的, and survives a later purpose edit', () => {
    const raw = '---\nstatus: todo\n---\n## 目的\n\n初版\n';
    const logged = appendGoalLog(raw, '- 2026-12-12 開始');

    expect(logged.addedNotesHeading).toBe(true);
    expect(logged.content).toBe('---\nstatus: todo\n---\n## 目的\n\n初版\n\n## メモ\n\n- 2026-12-12 開始\n');

    const rewritten = replaceGoalSection(logged.content, PURPOSE_HEADINGS, GOAL_TEMPLATE_HEADINGS.purpose, '改訂版');
    expect(rewritten).toBe('---\nstatus: todo\n---\n## 目的\n\n改訂版\n\n## メモ\n\n- 2026-12-12 開始\n');
  });

  it('inserts ## Notes for English Purpose / Success line endings', () => {
    const byPurpose = appendGoalLog('---\nstatus: todo\n---\n## Purpose\n\nShip fast\n', '- 2026-12-12 Started');
    expect(byPurpose.addedNotesHeading).toBe(true);
    expect(byPurpose.content).toBe('---\nstatus: todo\n---\n## Purpose\n\nShip fast\n\n## Notes\n\n- 2026-12-12 Started\n');

    const bySuccess = appendGoalLog('---\nstatus: todo\n---\n## Success line\n\n100 users\n', '- 2026-12-12 Halfway');
    expect(bySuccess.addedNotesHeading).toBe(true);
    expect(bySuccess.content).toBe('---\nstatus: todo\n---\n## Success line\n\n100 users\n\n## Notes\n\n- 2026-12-12 Halfway\n');
  });

  it('never adds a heading when the note has no body headings, ignoring frontmatter comments and fenced code blocks', () => {
    const frontmatterOnly = '---\n# purpose\n# 達成ライン\nstatus: todo\n---\n';
    const res1 = appendGoalLog(frontmatterOnly, '- 2026-12-12 進めた');
    expect(res1.addedNotesHeading).toBe(false);
    expect(res1.content).toBe('---\n# purpose\n# 達成ライン\nstatus: todo\n---\n\n- 2026-12-12 進めた\n');
    expect(res1.content).not.toContain('## ログ');
    expect(res1.content).not.toContain('## メモ');

    const fenced = '---\nstatus: todo\n---\n```md\n## 目的\n```\n';
    const res2 = appendGoalLog(fenced, '- 2026-12-12 進めた');
    expect(res2.addedNotesHeading).toBe(false);
    expect(res2.content).toBe('---\nstatus: todo\n---\n```md\n## 目的\n```\n\n- 2026-12-12 進めた\n');
  });

  it('preserves CRLF line endings, BOM, and frontmatter verbatim', () => {
    const raw = '\uFEFF---\r\n# keep\r\nstatus: todo\r\n---\r\n## 達成ライン\r\n\r\n完了\r\n';
    const res = appendGoalLog(raw, '- 2026-12-12 記録');

    expect(res.addedNotesHeading).toBe(true);
    expect(res.content).toBe('\uFEFF---\r\n# keep\r\nstatus: todo\r\n---\r\n## 達成ライン\r\n\r\n完了\r\n\r\n## メモ\r\n\r\n- 2026-12-12 記録\r\n');
  });
});

describe('buildGoalLogTaskLink', () => {
  const goalPath = 'TaskChute/Goals/Goal - Launch.md';

  it('uses [[noteName]] when unique and displayTitle matches filename', () => {
    const link = buildGoalLogTaskLink(
      'tc-task-1',
      'TaskChute/Task/スライドを作る.md',
      {},
      goalPath,
      [goalPath, 'TaskChute/Task/スライドを作る.md'],
    );
    expect(link).toEqual({
      taskId: 'tc-task-1',
      path: 'TaskChute/Task/スライドを作る.md',
      title: 'スライドを作る',
      wikilink: '[[スライドを作る]]',
    });
  });

  it('uses [[linktext|displayTitle]] when frontmatter.title differs or note name is duplicated', () => {
    const withTitle = buildGoalLogTaskLink(
      'tc-task-1',
      'TaskChute/Task/task-1.md',
      { title: 'スライドを作る' },
      goalPath,
      [goalPath, 'TaskChute/Task/task-1.md'],
    );
    expect(withTitle.wikilink).toBe('[[task-1|スライドを作る]]');

    const duplicated = buildGoalLogTaskLink(
      'tc-task-2',
      'TaskChute/Task/スライドを作る.md',
      {},
      goalPath,
      [goalPath, 'TaskChute/Task/スライドを作る.md', 'Archive/スライドを作る.md'],
    );
    expect(duplicated.wikilink).toBe('[[TaskChute/Task/スライドを作る|スライドを作る]]');
  });

  it('falls back to [[linktext]] when displayTitle contains ] or |', () => {
    const pipe = buildGoalLogTaskLink(
      'tc-task-1',
      'TaskChute/Task/task-1.md',
      { title: 'A | B' },
      goalPath,
      [goalPath, 'TaskChute/Task/task-1.md'],
    );
    expect(pipe.wikilink).toBe('[[task-1]]');

    const bracket = buildGoalLogTaskLink(
      'tc-task-2',
      'TaskChute/Task/task-2.md',
      { title: 'Draft [v1]' },
      goalPath,
      [goalPath, 'TaskChute/Task/task-2.md'],
    );
    expect(bracket.wikilink).toBe('[[task-2]]');
  });

  it('refuses an unlinkable task filename containing # with conflict', () => {
    expect(() => buildGoalLogTaskLink(
      'tc-task-bad',
      'TaskChute/Task/Bad#Task.md',
      {},
      goalPath,
      [goalPath, 'TaskChute/Task/Bad#Task.md'],
    )).toThrow('would not lead back to it');
  });
});
