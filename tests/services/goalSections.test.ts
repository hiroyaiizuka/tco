import { PURPOSE_HEADINGS, SUCCESS_LINE_HEADINGS, extractSection } from '../../src/services/goalSections';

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
});
