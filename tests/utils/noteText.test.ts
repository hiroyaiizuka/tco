import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import matter from 'gray-matter';
import { joinNote, setTopLevelKeys, splitNote } from '../../src/utils/noteText';

const TASK_FOLDER = resolve(__dirname, '../fixtures/vault/TaskChute/Task');

function edit(raw: string, updates: Array<[string, unknown]>): string {
  const note = splitNote(raw);
  return joinNote({ ...note, lines: setTopLevelKeys(note.lines, updates, note.eol) });
}

describe('splitNote / joinNote', () => {
  it.each(readdirSync(TASK_FOLDER))('gives back %s byte for byte, with the body gray-matter reads', file => {
    const raw = readFileSync(join(TASK_FOLDER, file), 'utf8');
    const note = splitNote(raw);

    expect(joinNote(note)).toBe(raw);
    expect(note.body).toBe(matter(raw).content);
  });

  it('keeps CRLF line ends, an empty frontmatter and a file ending at the closing line', () => {
    for (const raw of ['---\r\ntitle: a\r\n---\r\nbody\r\n', '---\n---\n', '---\nx: 1\n---', '\uFEFF---\nx: 1\n---\n']) {
      expect(joinNote(splitNote(raw))).toBe(raw);
    }
    expect(splitNote('---\r\ntitle: a\r\n---\r\nbody\r\n')).toMatchObject({ eol: '\r\n', body: 'body\r\n' });
    expect(splitNote('---\nx: 1\n---').body).toBe('');
  });

  it('puts a new body on its own line after a closing line that ended the file', () => {
    expect(joinNote({ ...splitNote('---\nx: 1\n---'), body: 'hello\n' })).toBe('---\nx: 1\n---\nhello\n');
    expect(joinNote({ ...splitNote('---\r\nx: 1\r\n---'), body: 'hello\r\n' })).toBe('---\r\nx: 1\r\n---\r\nhello\r\n');
  });

  it('refuses a note without a frontmatter block or its closing line', () => {
    expect(() => splitNote('# no frontmatter\n')).toThrow('does not start with a frontmatter block');
    expect(() => splitNote('---\ntitle: a\n')).toThrow('no closing');
  });
});

describe('setTopLevelKeys', () => {
  const RAW = [
    '---',
    'target_date: 2026-02-26',
    '開始時刻: 10:30',
    'tags:',
    '- task',
    '- work',
    '',
    '# a comment',
    '"quoted key": 1',
    'notes: |',
    '  line one',
    '',
    '  line two',
    'title: old',
    '---',
    '',
    '# Body',
    '',
  ].join('\n');

  it('replaces an entry in place and leaves every other line as written', () => {
    expect(edit(RAW, [['title', 'new: name']])).toBe(RAW.replace('title: old', 'title: \'new: name\''));
    expect(edit(RAW, [['quoted key', 2]])).toBe(RAW.replace('"quoted key": 1', 'quoted key: 2'));
    expect(edit('---\n"project":"Foo"\n---\n', [['project', 'Bar']])).toBe('---\nproject: Bar\n---\n');
  });

  it('removes a whole entry: a block sequence, a block scalar with blank lines, a Japanese key', () => {
    expect(edit(RAW, [['tags', undefined]])).toBe(RAW.replace('tags:\n- task\n- work\n', ''));
    expect(edit(RAW, [['notes', undefined]])).toBe(RAW.replace('notes: |\n  line one\n\n  line two\n', ''));
    expect(edit(RAW, [['開始時刻', undefined]])).toBe(RAW.replace('開始時刻: 10:30\n', ''));
  });

  it('adds a missing key after the last line, quoted the way tco add writes it, in the note\'s line ends', () => {
    expect(edit(RAW, [['scheduled_time', '09:05']])).toBe(RAW.replace('title: old\n', 'title: old\nscheduled_time: \'09:05\'\n'));
    expect(edit('---\r\ntitle: a\r\n---\r\n', [['estimatedMinutes', 30]])).toBe('---\r\ntitle: a\r\nestimatedMinutes: 30\r\n---\r\n');
    expect(edit('---\n---\n', [['project', '[[P]]']])).toBe('---\nproject: \'[[P]]\'\n---\n');
    expect(edit('---\n---\n', [['title', 'it\'s 😀 振り返り']])).toBe('---\ntitle: \'it\'\'s 😀 振り返り\'\n---\n');
    expect(edit('---\n---\n', [['title', '🎉\u0086x']])).toBe('---\ntitle: "\\U0001F389\\x86x"\n---\n');
  });

  it('does nothing when removing a key that is not there', () => {
    expect(edit(RAW, [['project_path', undefined]])).toBe(RAW);
  });

  it('keeps an indented comment after a value it rewrites, removes it with its key, and treats a block scalar\'s "#" lines as text', () => {
    const raw = '---\ntarget_date: 2026-02-26\n  # keep me\n\ntags:\n  - task\n---\n';
    expect(edit(raw, [['target_date', '2026-03-01']])).toBe(raw.replace('target_date: 2026-02-26\n', 'target_date: \'2026-03-01\'\n'));
    expect(edit(raw, [['target_date', undefined]])).toBe(raw.replace('target_date: 2026-02-26\n  # keep me\n', ''));
    // A quoted scalar closed on the key's line keeps its comments too (tco writes dates quoted); a value written
    // over several lines takes them with the old value, or they would fall inside it.
    const closed = '---\ntarget_date: \'2026-02-26\'\n  # keep me\ntags: [task]\n  # keep2\n---\n';
    expect(edit(closed, [['target_date', '2026-02-27'], ['tags', ['task', 'x']]]))
      .toBe('---\ntarget_date: \'2026-02-27\'\n  # keep me\ntags:\n  - task\n  - x\n---\n');
    // Removing a key after a block scalar does not hand its comment to that scalar's text.
    expect(edit('---\ndesc: |\n  text\ny: 2\n  # c\n---\n', [['y', undefined]])).toBe('---\ndesc: |\n  text\n---\n');
    expect(edit('---\nnotes: |\n  text\n  # also text\nx: 1\n---\n', [['notes', undefined]])).toBe('---\nx: 1\n---\n');
    expect(edit('---\nnotes:\n  - |\n    text\n    # also text\nx: 1\n---\n', [['notes', undefined]])).toBe('---\nx: 1\n---\n');
    expect(edit('---\nnote: "a\n  # b"\nx: 1\n---\n', [['note', 'c']])).toBe('---\nnote: c\nx: 1\n---\n');
    const commented = '---\ntarget_date: 2026-02-26 # see: |\n  # keep me\nx: 1\n---\n';
    expect(edit(commented, [['target_date', '2026-03-01']])).toBe(commented.replace('target_date: 2026-02-26 # see: |\n', 'target_date: \'2026-03-01\'\n'));
  });

  it('writes a map as an indented block, each string quoted as a top-level one (an emoji stays as typed)', () => {
    const link = { enabled: true, taskTitle: '朝の 😀 review', matchType: 'exact' };
    expect(edit('---\nx: 1\n---\n', [['obsidian_sync', link]])).toBe(
      '---\nx: 1\nobsidian_sync:\n  enabled: true\n  taskTitle: \'朝の 😀 review\'\n  matchType: exact\n---\n');
    expect(edit('---\r\nobsidian_sync: {enabled: false}\r\nx: 1\r\n---\r\n', [['obsidian_sync', { a: 'yes', b: ['c'] }]])).toBe(
      '---\r\nobsidian_sync:\r\n  a: \'yes\'\r\n  b:\r\n    - c\r\nx: 1\r\n---\r\n');
    expect(edit('---\nobsidian_sync:\n  enabled: true\n  # note\nx: 1\n---\n', [['obsidian_sync', undefined]])).toBe('---\nx: 1\n---\n');
    // A key that needs quotes keeps them on the emoji path.
    expect(edit('---\n---\n', [['meta', { '#tag': '😀' }]])).toBe('---\nmeta:\n  \'#tag\': \'😀\'\n---\n');
  });

  it('quotes a string YAML 1.2 (Obsidian) would read as a number, which js-yaml 3 leaves plain', () => {
    for (const value of ['0o17', '+.5', '01.5']) {
      expect(edit('---\n---\n', [['title', value]])).toBe(`---\ntitle: '${value}'\n---\n`);
    }
    expect(edit('---\n---\n', [['title', 'v0o17']])).toBe('---\ntitle: v0o17\n---\n');
  });
});
