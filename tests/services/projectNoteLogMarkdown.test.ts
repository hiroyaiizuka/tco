import {
  addRunningLogEntry,
  ensureLogSection,
  findLogSection,
  formatExecutionCommentLines,
  formatRunningCommentLines,
  formatTimeHHMM,
  removeRunningLogEntry,
  setExecutionCommentEntry,
  splitLogSection,
  updateRunningLogEntry,
  upsertLogEntry,
} from '../../src/services/projectNoteLogMarkdown';

function localAt(hour: number, minute: number): number {
  return new Date(2026, 1, 26, hour, minute, 0).getTime();
}

describe('projectNoteLogMarkdown', () => {
  describe('findLogSection & ensureLogSection & splitLogSection', () => {
    it.each([
      ['# ログ', '# タイトル\n\n# ログ\n- [[2026-02-26]]\n'],
      ['## ログ', '# タイトル\n\n## ログ\n'],
      ['## Log', '# Title\n\n## Log\n'],
      ['## log', '# Title\n\n## log\n'],
      ['## LOG', '# Title\n\n## LOG\n'],
    ])('finds %s heading', (heading, content) => {
      const found = findLogSection(content);
      expect(found.exists).toBe(true);
      expect(content.slice(0, found.position).trimEnd().endsWith(heading)).toBe(true);
    });

    it('ignores H3 headings and returns exists: false when missing', () => {
      expect(findLogSection('# Title\n\n### ログ\n')).toEqual({ exists: false, position: -1 });
      expect(findLogSection('# Title\n\nメモだけ\n')).toEqual({ exists: false, position: -1 });
    });

    it('ensureLogSection appends heading at end when missing and leaves existing heading alone', () => {
      const added = ensureLogSection('# タイトル\n\n本文です。   \n\n', '## ログ');
      expect(added.exists).toBe(false);
      expect(added.content).toBe('# タイトル\n\n本文です。\n\n## ログ\n');
      expect(added.position).toBe(added.content.length);

      const existing = '# タイトル\n\n## Log\n- [[2026-02-26]]\n';
      const kept = ensureLogSection(existing, '## ログ');
      expect(kept.exists).toBe(true);
      expect(kept.content).toBe(existing);
    });

    it('splitLogSection separates body from a following heading', () => {
      const note = '# タイトル\n\n## ログ\n- [[2026-02-26]]\n    - タスク\n\n## メモ\n続き\n';
      const { position } = findLogSection(note);
      const split = splitLogSection(note, position);
      expect(split.before).toBe('# タイトル\n\n## ログ');
      expect(split.body).toBe('\n- [[2026-02-26]]\n    - タスク\n\n');
      expect(split.after).toBe('## メモ\n続き\n');

      const noAfter = '# タイトル\n\n## ログ\n- [[2026-02-26]]\n';
      const splitNoAfter = splitLogSection(noAfter, findLogSection(noAfter).position);
      expect(splitNoAfter.after).toBe('');
      expect(splitNoAfter.body).toBe('\n- [[2026-02-26]]\n');
    });
  });

  describe('formatExecutionCommentLines & formatRunningCommentLines', () => {
    it('formats local HH:MM zero-padded and indents multiline comments as 4-space child bullets', () => {
      expect(formatTimeHHMM(localAt(9, 5))).toBe('09:05');
      expect(formatRunningCommentLines(localAt(9, 5), '1行目  \r\n\n  \r\n2行目\n3行目  ')).toEqual([
        '        - 09:05 1行目',
        '            - 2行目',
        '            - 3行目',
      ]);
      expect(formatRunningCommentLines(localAt(9, 5), '   \n\n  ')).toEqual([]);
    });

    it('formats execution comments with ✓ mark and drops blank lines', () => {
      expect(formatExecutionCommentLines('完了した\n\n次はテスト追加  ')).toEqual([
        '        - ✓ 完了した',
        '            - 次はテスト追加',
      ]);
      expect(formatExecutionCommentLines('')).toEqual([]);
      expect(formatExecutionCommentLines('  \n\t ')).toEqual([]);
    });
  });

  describe('upsertLogEntry', () => {
    it('inserts date blocks in descending order, keeps preamble and following-section blank line', () => {
      const body1 = upsertLogEntry(
        '\n概要メモ\n\n- [[2026-02-20]]\n    - 古いタスク\n        - ✓ 完了\n\n',
        '2026-02-26',
        '新しいタスク',
        formatExecutionCommentLines('できた'),
        { hasAfter: true },
      );
      expect(body1).toBe([
        '',
        '概要メモ',
        '',
        '- [[2026-02-26]]',
        '    - 新しいタスク',
        '        - ✓ できた',
        '',
        '- [[2026-02-20]]',
        '    - 古いタスク',
        '        - ✓ 完了',
        '',
        '',
      ].join('\n'));

      const body2 = upsertLogEntry(
        body1,
        '2026-02-23',
        '中間のタスク',
        formatExecutionCommentLines('中間'),
        { hasAfter: true },
      );
      expect(body2.indexOf('2026-02-26')).toBeLessThan(body2.indexOf('2026-02-23'));
      expect(body2.indexOf('2026-02-23')).toBeLessThan(body2.indexOf('2026-02-20'));
    });

    it('matches task titles with normalized whitespace and appends a new task under the same date', () => {
      const initial = '\n- [[2026-02-26]]\n    - タスク   A\n        - 09:00 メモ\n';
      const appended = upsertLogEntry(initial, '2026-02-26', 'タスク A', formatExecutionCommentLines('終わり'));
      expect(appended).toBe([
        '',
        '- [[2026-02-26]]',
        '    - タスク A',
        '        - 09:00 メモ',
        '        - ✓ 終わり',
        '',
      ].join('\n'));

      const withSecondTask = upsertLogEntry(appended, '2026-02-26', 'タスク B', formatExecutionCommentLines('別タスク'));
      expect(withSecondTask).toBe([
        '',
        '- [[2026-02-26]]',
        '    - タスク A',
        '        - 09:00 メモ',
        '        - ✓ 終わり',
        '    - タスク B',
        '        - ✓ 別タスク',
        '',
      ].join('\n'));
    });
  });

  describe('addRunningLogEntry', () => {
    it('adds running comments without duplicates and matches tab-indented lines', () => {
      const lines = formatRunningCommentLines(localAt(10, 15), '半分完了');
      const first = addRunningLogEntry('\n', '2026-02-26', '登壇発表', lines);
      expect(first.changed).toBe(true);
      expect(first.body).toBe('\n- [[2026-02-26]]\n    - 登壇発表\n        - 10:15 半分完了\n');

      const dup = addRunningLogEntry(first.body, '2026-02-26', '登壇発表', lines);
      expect(dup).toEqual({ body: first.body, changed: false });

      const tabIndented = '\n- [[2026-02-26]]\n\t- 登壇発表\n\t\t- 10:15 半分完了\n';
      const dupTab = addRunningLogEntry(tabIndented, '2026-02-26', '登壇発表', lines);
      expect(dupTab).toEqual({ body: tabIndented, changed: false });

      expect(addRunningLogEntry(first.body, '2026-02-26', '登壇発表', [])).toEqual({ body: first.body, changed: false });
    });
  });

  describe('updateRunningLogEntry & removeRunningLogEntry', () => {
    it('replaces an entry in place, preserves handwritten notes across blank lines, and handles missing previous', () => {
      const initial = [
        '',
        '- [[2026-02-26]]',
        '    - 登壇発表',
        '        - 10:00 最初のメモ',
        '',
        '        - 手書きの補足メモ',
        '        - 10:10 次のメモ',
        '',
      ].join('\n');
      const prev = formatRunningCommentLines(localAt(10, 0), '最初のメモ');
      const next = formatRunningCommentLines(localAt(10, 0), '書き換えたメモ\n補足行');

      const updated = updateRunningLogEntry(initial, '2026-02-26', '登壇発表', prev, next);
      expect(updated.changed).toBe(true);
      expect(updated.body).toBe([
        '',
        '- [[2026-02-26]]',
        '    - 登壇発表',
        '        - 10:00 書き換えたメモ',
        '            - 補足行',
        '',
        '        - 手書きの補足メモ',
        '        - 10:10 次のメモ',
        '',
      ].join('\n'));

      // Identical previous/next -> no-op
      expect(updateRunningLogEntry(updated.body, '2026-02-26', '登壇発表', next, next)).toEqual({
        body: updated.body,
        changed: false,
      });

      // Previous not found -> falls back to adding without duplication
      const missingPrev = formatRunningCommentLines(localAt(9, 0), '存在しない');
      const appended = updateRunningLogEntry(
        updated.body,
        '2026-02-26',
        '登壇発表',
        missingPrev,
        formatRunningCommentLines(localAt(10, 20), '追加分'),
      );
      expect(appended.changed).toBe(true);
      expect(appended.body).toContain('        - 10:20 追加分');

      // Empty next -> delegates to removal, keeping handwritten bullet across blank line
      const removedViaUpdate = updateRunningLogEntry(appended.body, '2026-02-26', '登壇発表', next, []);
      expect(removedViaUpdate.changed).toBe(true);
      expect(removedViaUpdate.body).not.toContain('書き換えたメモ');
      expect(removedViaUpdate.body).toContain('        - 手書きの補足メモ');

      // Non-bullet handwritten note attached directly under an entry is never overwritten
      const attachedMemo = [
        '',
        '- [[2026-02-26]]',
        '    - 登壇発表',
        '        - 10:00 最初のメモ',
        '',
        '        手書きの自由メモ',
        '',
      ].join('\n');
      const keptAttached = removeRunningLogEntry(attachedMemo, '2026-02-26', '登壇発表', prev);
      expect(keptAttached).toEqual({ body: attachedMemo, changed: false });
    });

    it('removes empty task line and empty date block when the last comment is deleted, preserving after spacing', () => {
      const onlyOne = '\n- [[2026-02-26]]\n    - 登壇発表\n        - 10:00 一時メモ\n\n';
      const target = formatRunningCommentLines(localAt(10, 0), '一時メモ');
      const removed = removeRunningLogEntry(onlyOne, '2026-02-26', '登壇発表', target, { hasAfter: true });
      expect(removed.changed).toBe(true);
      expect(removed.body).toBe('\n\n');

      const removedNoAfter = removeRunningLogEntry(
        '\n- [[2026-02-26]]\n    - 登壇発表\n        - 10:00 一時メモ\n',
        '2026-02-26',
        '登壇発表',
        target,
        { hasAfter: false },
      );
      expect(removedNoAfter).toEqual({ body: '\n', changed: true });

      // Other task in same date survives while empty task is dropped
      const twoTasks = [
        '',
        '- [[2026-02-26]]',
        '    - 消すタスク',
        '        - 10:00 一時メモ',
        '    - 残るタスク',
        '        - 10:05 残すメモ',
        '',
      ].join('\n');
      const partial = removeRunningLogEntry(twoTasks, '2026-02-26', '消すタスク', target);
      expect(partial.changed).toBe(true);
      expect(partial.body).toBe([
        '',
        '- [[2026-02-26]]',
        '    - 残るタスク',
        '        - 10:05 残すメモ',
        '',
      ].join('\n'));

      // Missing date / entry / empty target -> unchanged
      expect(removeRunningLogEntry(twoTasks, '2026-02-25', '消すタスク', target)).toEqual({ body: twoTasks, changed: false });
      expect(removeRunningLogEntry(twoTasks, '2026-02-26', '消すタスク', [])).toEqual({ body: twoTasks, changed: false });
    });
  });

  describe('setExecutionCommentEntry', () => {
    it('adds, replaces in place, migrates legacy 1-line unmarked comment, and keeps unrelated unmarked notes', () => {
      const withRunning = [
        '',
        '- [[2026-02-26]]',
        '    - 登壇発表',
        '        - 10:00 進行中',
        '        - 手書きメモ',
        '        - 旧コメント',
        '',
      ].join('\n');

      // Replace legacy 1-line unmarked comment in place with ✓ mark, keeping unrelated unmarked line
      const migrated = setExecutionCommentEntry(withRunning, '2026-02-26', '登壇発表', '旧コメント', '更新コメント\n次の行動');
      expect(migrated.changed).toBe(true);
      expect(migrated.body).toBe([
        '',
        '- [[2026-02-26]]',
        '    - 登壇発表',
        '        - 10:00 進行中',
        '        - 手書きメモ',
        '        - ✓ 更新コメント',
        '            - 次の行動',
        '',
      ].join('\n'));

      // Same text -> unchanged
      const same = setExecutionCommentEntry(migrated.body, '2026-02-26', '登壇発表', '更新コメント\n次の行動', '更新コメント\n次の行動');
      expect(same).toEqual({ body: migrated.body, changed: false });

      // Replace ✓ multiline entry with single-line entry in place
      const updated = setExecutionCommentEntry(migrated.body, '2026-02-26', '登壇発表', '更新コメント\n次の行動', '簡潔な感想');
      expect(updated.changed).toBe(true);
      expect(updated.body).toBe([
        '',
        '- [[2026-02-26]]',
        '    - 登壇発表',
        '        - 10:00 進行中',
        '        - 手書きメモ',
        '        - ✓ 簡潔な感想',
        '',
      ].join('\n'));

      // Empty text removes only the execution comment, keeping running comment and handwritten note
      const cleared = setExecutionCommentEntry(updated.body, '2026-02-26', '登壇発表', '簡潔な感想', '');
      expect(cleared.changed).toBe(true);
      expect(cleared.body).toBe([
        '',
        '- [[2026-02-26]]',
        '    - 登壇発表',
        '        - 10:00 進行中',
        '        - 手書きメモ',
        '',
      ].join('\n'));
    });

    it('says when the note does not have the comment it is given again, whichever task of that day has it', () => {
      const again = (body: string) => setExecutionCommentEntry(body, '2026-02-26', '登壇発表', '感想\n続き', '感想\n続き');
      const day = (date: string, title: string, ...lines: string[]) => ['', `- [[${date}]]`, `    - ${title}`, ...lines, ''].join('\n');
      const entry = ['        - ✓ 感想', '            - 続き'];

      for (const body of [day('2026-02-26', '登壇発表', ...entry), day('2026-02-26', '前の題', ...entry), day('2026-02-26', '登壇発表', '\t\t- ✓ 感想', '\t\t\t- 続き')]) {
        expect(again(body)).toEqual({ body, changed: false });
      }
      for (const body of ['\n', day('2026-02-25', '登壇発表', ...entry), day('2026-02-26', '登壇発表', entry[0]), day('2026-02-26', '登壇発表', '        - 10:00 感想', entry[1])]) {
        expect(again(body)).toEqual({ body, changed: false, absent: true });
      }
      for (const body of [
        day('2026-02-26', '登壇発表', ...entry, '            - 後から足した行'),
        ['', '- [[2026-02-26]]', '  - 登壇発表', '    - ✓ 感想', '      - 続き', ''].join('\n'),
        ['', '- [[2026-02-26]]', '  - 登壇発表', '    - 10:00 途中', '', '    - ✓ 感想', '      - 続き', '      - 後から足した行', '    - ほかのタスク', '        - ✓ 別の感想', ''].join('\n'),
      ]) {
        expect(again(body)).toEqual({ body, changed: false });
      }
      const mixed = ['', '- [[2026-02-26]]', '  - ほかのタスク', '    - ✓ 別の感想', '    - 登壇発表', ...entry, ''].join('\n');
      expect(again(mixed)).toEqual({ body: mixed, changed: false });
      const titled = day('2026-02-26', '旧コメント', '        - 10:00 途中');
      expect(setExecutionCommentEntry(titled, '2026-02-26', '旧コメント', '旧コメント', '旧コメント')).toEqual({ body: titled, changed: false, absent: true });
      const unmarked = day('2026-02-26', '登壇発表', '        - 旧コメント');
      expect(setExecutionCommentEntry(unmarked, '2026-02-26', '登壇発表', '旧コメント', '旧コメント')).toEqual({ body: unmarked, changed: false });
    });

    it.each([
      ['a line below another comment', 'done', ['    - 登壇発表', '        - ✓ 別の感想', '            - done']],
      ['a line below a comment of the run', 'done', ['    - 登壇発表', '        - 10:00 途中', '            - done']],
      ['a line below another comment, two spaces a step', 'done', ['  - 登壇発表', '    - ✓ 別の感想', '      - done']],
      ['the title of a task, above a paragraph without indent', 'Other', ['    - 登壇発表', '        - 10:00 途中', '    - Other', '', '字下げの無い段落']],
      ['a comment and the title of the next task', '感想\nDeploy', ['    - 登壇発表', '        - ✓ 感想', '    - Deploy']],
      ['a comment and the one after it', '感想\nDeploy', ['    - 登壇発表', '        - ✓ 感想', '        - Deploy']],
      ['the title of a task, below such a paragraph', 'Other', ['    - 登壇発表', '', '字下げの無い段落', '    - Other']],
    ])('does not take %s for the comment', (_what, comment, lines) => {
      const again = (...more: string[]) => {
        const body = ['', '- [[2026-02-26]]', ...lines, ...more, ''].join('\n');
        const { body: after, ...result } = setExecutionCommentEntry(body, '2026-02-26', '登壇発表', comment, comment);
        expect(after).toBe(body);
        return result;
      };

      expect(again()).toEqual({ changed: false, absent: true });
      expect(again('    - 後のタスク', `        - ✓ ${comment.replace('\n', '\n            - ')}`)).toEqual({ changed: false });
    });

    it('cleans up empty task and date block when execution comment was the only entry, and no-ops when already empty', () => {
      const added = setExecutionCommentEntry('\n', '2026-02-26', '単体タスク', undefined, '終わった');
      expect(added).toEqual({
        body: '\n- [[2026-02-26]]\n    - 単体タスク\n        - ✓ 終わった\n',
        changed: true,
      });

      const cleared = setExecutionCommentEntry(added.body, '2026-02-26', '単体タスク', '終わった', '');
      expect(cleared).toEqual({ body: '\n', changed: true });

      const clearedAgain = setExecutionCommentEntry('\n', '2026-02-26', '単体タスク', undefined, '');
      expect(clearedAgain).toEqual({ body: '\n', changed: false });
    });
  });
});
