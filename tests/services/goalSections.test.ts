import {
  PURPOSE_HEADINGS,
  SUCCESS_LINE_HEADINGS,
  escapeGoalSectionText,
  extractSection,
  replaceGoalSection,
  validateGoalSectionInput,
} from '../../src/services/goalSections';

describe('extractSection (plugin GoalPath.extractSection)', () => {
  it('reads a section at any heading depth, up to the next heading of the same or a higher level', () => {
    const note = [
      '---',
      'status: todo',
      '---',
      '# Goal',
      '### 目的',
      '売上を伸ばす',
      '#### 補足',
      '既存顧客から',
      '### 達成ライン',
      '月 100 件',
      '## メモ',
      'なし',
    ].join('\n');

    expect(extractSection(note, PURPOSE_HEADINGS)).toBe('売上を伸ばす\n#### 補足\n既存顧客から');
    expect(extractSection(note, SUCCESS_LINE_HEADINGS)).toBe('月 100 件');
  });

  it('matches English heading names case-insensitively, with closing hashes and CRLF line ends', () => {
    const note = '## Purpose ##\r\nShip it\r\n\r\n## Success Line\r\nUsers sign up\r\n# Notes\r\nx';

    expect(extractSection(note, PURPOSE_HEADINGS)).toBe('Ship it');
    expect(extractSection(note, SUCCESS_LINE_HEADINGS)).toBe('Users sign up');
  });

  it('returns an empty string when the section is missing or empty, and reads only the first match', () => {
    expect(extractSection('# Title\nbody', PURPOSE_HEADINGS)).toBe('');
    expect(extractSection('## 目的\n## 達成ライン\nx', PURPOSE_HEADINGS)).toBe('');
    expect(extractSection('## 目的\nfirst\n## 目的\nsecond', PURPOSE_HEADINGS)).toBe('first');
    expect(extractSection('目的\n#目的\nnot a heading', PURPOSE_HEADINGS)).toBe('');
  });

  it('takes a heading inside fenced code as text: it neither starts a section nor ends one', () => {
    const note = [
      '```md', '## 目的', '例の目的', '```',
      '## 目的', '本当の目的', '~~~sh', '# コメント', '```', '## 達成ライン', '~~~', '続き',
      '## 達成ライン', '100 人',
    ].join('\n');

    expect(extractSection(note, PURPOSE_HEADINGS)).toBe('本当の目的\n~~~sh\n# コメント\n```\n## 達成ライン\n~~~\n続き');
    expect(extractSection(note, SUCCESS_LINE_HEADINGS)).toBe('100 人');
    expect(extractSection('## 目的\nx\n```\n## 達成ライン\ny', SUCCESS_LINE_HEADINGS)).toBe('');
  });
});

describe('replaceGoalSection & escapeGoalSectionText (plugin AiProposalApplier)', () => {
  it('escapes ATX and setext heading lines and rejects NUL bytes or leading ---', () => {
    expect(escapeGoalSectionText('# Title\n   ## Sub\n---\n===\nnormal')).toBe('\\# Title\n   \\## Sub\n\\---\n\\===\nnormal');
    expect(validateGoalSectionInput('--purpose', '  hello\r\nworld  ')).toBe('hello\nworld');
    expect(() => validateGoalSectionInput('--purpose', 'a\0b')).toThrow('null bytes');
    expect(() => validateGoalSectionInput('--purpose', '---\nfoo')).toThrow('cannot start with "---"');
  });

  it('ignores headings inside frontmatter comments and fenced code blocks (backticks and tildes), preserving BOM and CRLF', () => {
    const raw = [
      '\uFEFF---',
      '# 目的',
      'status: todo',
      '---',
      '~~~md',
      '## 目的',
      'inside tilde fence',
      '~~~',
      '## 目的',
      '',
      '旧',
      '',
      '## 達成ライン',
      '',
      '旧ライン',
      '',
    ].join('\r\n');

    const once = replaceGoalSection(raw, PURPOSE_HEADINGS, '目的', '新');
    expect(once).toBe([
      '\uFEFF---',
      '# 目的',
      'status: todo',
      '---',
      '~~~md',
      '## 目的',
      'inside tilde fence',
      '~~~',
      '## 目的',
      '',
      '新',
      '',
      '## 達成ライン',
      '',
      '旧ライン',
      '',
    ].join('\r\n'));

    // Second run with the same value is byte-for-byte identical.
    expect(replaceGoalSection(once, PURPOSE_HEADINGS, '目的', '新')).toBe(once);
  });
});
