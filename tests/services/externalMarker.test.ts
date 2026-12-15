import {
  markerFromOptions, markerFrontmatterLines, markerOfFrontmatter, readExternalMarker, tasksWithMarkerOnDay, MAX_SOURCE_ID_LENGTH,
  MAX_SOURCE_LENGTH,
} from '../../src/services/externalMarker';
import type { TaskData } from '../../src/types';
import { processFrontMatter } from '../../src/utils/obsidianFrontmatter';
import { TcoError } from '../../src/utils/tcoError';

/** IDs whose plain YAML reading is not the string: each must come back as the same string. */
const AWKWARD_IDS = [
  'false', 'null', '12345', '0123', '1e5', '2026-12-14', '12:30', 'abc_20261214T010000Z', 'a@google.com', 'LEV-123',
  '3f2b8c1e-9a4d-4c7e-8b21-5d6f0a9e1c34', '#x', 'a: b', '~', 'yes', '-', '[x]', '{x}', '*x', '&x', '!x', '%x', '`x`',
  '"q"', '\'q\'', 'x #y', '会議の ID', '🗓️ x', '0x1F', '.inf', '123_456', '1_000', '0b101', '1:2:3',
];

function invalid(source: string | undefined, id: string | undefined): string {
  try {
    markerFromOptions(source, id);
  } catch (err) {
    expect(err).toBeInstanceOf(TcoError);
    expect((err as TcoError).code).toBe('invalid_argument');
    return (err as TcoError).message;
  }
  throw new Error(`accepted --source ${source} --source-id ${id}`);
}

describe('markerFromOptions', () => {
  it('is null without either option and the pair as given with both', () => {
    expect(markerFromOptions(undefined, undefined)).toBeNull();
    expect(markerFromOptions('gcal', 'Abc_1')).toEqual({ source: 'gcal', id: 'Abc_1' });
  });

  it('refuses one option without the other', () => {
    expect(invalid('gcal', undefined)).toContain('--source and --source-id go together');
    expect(invalid(undefined, 'abc')).toContain('--source and --source-id go together');
  });

  it.each(['GCal', 'g cal', '', '-gcal', 'gcal_x', 'ｇｃａｌ', ' gcal', 'gcal\n', 'a'.repeat(MAX_SOURCE_LENGTH + 1)])(
    'refuses the source %j', source => {
      expect(invalid(source, 'abc')).toContain('Invalid --source');
    });

  it('takes a source at the length limit and with digits and hyphens', () => {
    expect(markerFromOptions('a'.repeat(MAX_SOURCE_LENGTH), 'x')?.source).toHaveLength(MAX_SOURCE_LENGTH);
    expect(markerFromOptions('0-linear-2', 'x')?.source).toBe('0-linear-2');
  });

  it.each([
    ['', 'must not be empty'],
    ['   ', 'must not be empty'],
    ['　', 'must not be empty'],
    ['a\tb', 'control characters'],
    ['a\nb', 'control characters'],
    ['a\u0000b', 'control characters'],
    ['a\u007fb', 'control characters'],
    ['a\u0085b', 'control characters'],
    ['a b', 'control characters'],
    [' abc', 'must not start or end with a space'],
    ['abc ', 'must not start or end with a space'],
    ['abc　', 'must not start or end with a space'],
    ['\uFEFFabc', 'must not start or end with a space'],
    ['a'.repeat(MAX_SOURCE_ID_LENGTH + 1), 'too long'],
  ])('refuses the id %j', (id, message) => {
    expect(invalid('gcal', id)).toContain(message);
  });

  it('takes an id at the length limit, and keeps any other id byte for byte', () => {
    expect(markerFromOptions('gcal', 'x'.repeat(MAX_SOURCE_ID_LENGTH))?.id).toHaveLength(MAX_SOURCE_ID_LENGTH);
    for (const id of AWKWARD_IDS) expect(markerFromOptions('gcal', id)?.id).toBe(id);
  });

  it('counts the length in Unicode code points, not UTF-16 units', () => {
    expect(markerFromOptions('gcal', '😀'.repeat(MAX_SOURCE_ID_LENGTH))?.id).toBe('😀'.repeat(MAX_SOURCE_ID_LENGTH));
    expect(invalid('gcal', '😀'.repeat(MAX_SOURCE_ID_LENGTH + 1))).toContain('(1025 characters, counted as Unicode code points)');
  });
});

describe('readExternalMarker', () => {
  /** A note as createFile writes it: the marker lines last. */
  function noteWith(lines: string[], before: string[] = []): string {
    return ['---', 'target_date: 2026-12-14', 'taskId: tc-task-x', ...before, ...lines, '---', '', '# x', ''].join('\n');
  }

  const marker = (id: string) => ({ kind: 'marker', marker: { source: 'gcal', id }, keys: expect.any(Array) });

  it.each(AWKWARD_IDS)('reads %j back as the same string as tco writes it', id => {
    const lines = markerFrontmatterLines({ source: 'gcal', id });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe('external_source: gcal');
    expect(readExternalMarker(noteWith(lines))).toEqual(marker(id));
  });

  it.each(AWKWARD_IDS)('reads %j back as the same string after Obsidian rewrites the block, dropping quotes YAML 1.2 does not need', id => {
    const raw = noteWith(markerFrontmatterLines({ source: 'gcal', id }));
    // What the plugin's ScheduledTimeModal does to a note.
    const rewritten = processFrontMatter(raw, fm => {
      fm.scheduled_time = '11:00';
    });

    expect(rewritten).toContain('scheduled_time: 11:00');
    expect(readExternalMarker(rewritten)).toEqual(marker(id));
  });

  it('reads hand-written values as Obsidian does: a date or HH:mm stays a string, a number or boolean is no marker', () => {
    const read = (line: string) => readExternalMarker(noteWith(['external_source: gcal', line]));
    expect(read('external_id: 2026-12-14')).toEqual(marker('2026-12-14'));
    expect(read('external_id: 12:30')).toEqual(marker('12:30'));
    expect(read('external_id: 123_456')).toEqual(marker('123_456'));
    expect(read('external_id: 0b101')).toEqual(marker('0b101'));
    for (const line of ['external_id: 12345', 'external_id: 0o17', 'external_id: false', 'external_id:', 'external_id: [a]']) {
      expect(read(line)).toEqual({ kind: 'none' });
    }
  });

  it('reads the text after a BOM', () => {
    expect(readExternalMarker(`\uFEFF${noteWith(['external_source: gcal', 'external_id: 123_456'])}`)).toEqual(marker('123_456'));
    expect(readExternalMarker(`\uFEFF${noteWith(['external_source: gcal', 'external_id: 0o17'])}`)).toEqual({ kind: 'none' });
  });

  it('reads past a key line "---other: 1", which gray-matter takes for the end of the block, and gives every key read', () => {
    expect(readExternalMarker(noteWith(['external_source: gcal', 'external_id: abc'], ['---other: 1']))).toEqual({
      kind: 'marker',
      marker: { source: 'gcal', id: 'abc' },
      keys: ['target_date', 'taskId', '---other', 'external_source', 'external_id'],
    });
  });

  it('reads keys written with escapes, which hold no "external_" as written', () => {
    const escaped = noteWith(['"external\\x5fsource": gcal', '"\\x65xternal\\u005Fid": foo']);
    expect(escaped).not.toContain('external_');
    expect(readExternalMarker(escaped)).toEqual(marker('foo'));
  });

  it('cannot decide when Obsidian cannot read the block and a quoted key holds an escape', () => {
    expect(readExternalMarker(noteWith(['"external\\x5fid": abc', 'note: "x"#c']))).toEqual({ kind: 'undecidable' });
  });

  it.each([
    ['a comment right after a quoted value', 'note: "x"#c'],
    ['the same key twice once a date stays a string', '2026-12-14: a\n\'2026-12-14\': b'],
  ])('cannot decide with %s, which Obsidian cannot read, in a block with a marker key', (_case, line) => {
    for (const id of ['123_457', '0o16', 'abc']) {
      expect(readExternalMarker(noteWith(['external_source: gcal', `external_id: ${id}`, line]))).toEqual({ kind: 'undecidable' });
    }
    expect(readExternalMarker(noteWith(['external_id: abc', line]))).toEqual({ kind: 'undecidable' });
  });

  it.each([
    ['double quotes', '"external_id": "abc"'],
    ['single quotes', '\'external_source\': gcal'],
    ['a space before the colon', 'external_id : abc'],
  ])('cannot decide when the marker key Obsidian cannot read is written with %s', (_case, keyLine) => {
    expect(readExternalMarker(noteWith([keyLine, 'note: "x"#c']))).toEqual({ kind: 'undecidable' });
  });

  it.each([
    ['a flow mapping', '{external_source: gcal, external_id: abc, tags: [task'],
    ['explicit keys', '? external_source\n: gcal\n? external_id\n: abc\nnote: "x"#c'],
    ['a flow mapping with escaped keys', '{"external\\x5fsource": gcal, "external\\x5fid": abc, tags: [task'],
    ['a value holding "external_"', 'note: "x"#c\nother: external_id: abc'],
    ['explicit keys joined across lines', '? "exter\\\n  nal_source"\n: gcal\n? "exter\\\n  nal_id"\n: abc\nnote: "x"#c'],
  ])('cannot decide when Obsidian cannot read a block with %s, which may hold the marker', (_case, yaml) => {
    expect(readExternalMarker(`---\n${yaml}\n---\nbody\n`)).toEqual({ kind: 'undecidable' });
  });

  it('is no marker when Obsidian cannot read the block and it holds neither "external_" nor an escape that makes a character', () => {
    expect(readExternalMarker(noteWith(['note: "x"#c']))).toEqual({ kind: 'none' });
    expect(readExternalMarker(noteWith(['note: "x"#c', 'path: C:\\Users\\me']))).toEqual({ kind: 'none' });
    // Not an escape YAML knows (\U wants 8 hex digits), so Obsidian cannot read it, but it spells no key.
    expect(readExternalMarker(noteWith(['memo: "C:\\Users\\me"']))).toEqual({ kind: 'none' });
  });

  it('is no marker with one of the two keys, or without a block Obsidian recognizes', () => {
    expect(readExternalMarker(noteWith(['external_source: gcal']))).toEqual({ kind: 'none' });
    expect(markerOfFrontmatter({ external_id: 'abc' })).toBeNull();
    expect(readExternalMarker('external_source: gcal\nexternal_id: abc\n')).toEqual({ kind: 'none' });
  });

  it('cannot decide when tco\'s task reader read a marker key at the top level and Obsidian read neither', () => {
    const closingWithSpace = noteWith(['external_source: gcal', 'external_id: abc']).replace(/\n---\n/u, '\n--- \n');
    expect(readExternalMarker(closingWithSpace, ['target_date', 'taskId', 'external_source', 'external_id'])).toEqual({ kind: 'undecidable' });
    expect(readExternalMarker(noteWith(['title: x']), ['target_date', 'external_id'])).toEqual({ kind: 'undecidable' });
  });

  it('cannot decide when neither reader reads a frontmatter the note opens and a key may be anywhere in it', () => {
    const cutClosing = noteWith(['external_source: gcal', 'external_id: abc']).replace(/\n---\n/u, '\n--\n');
    expect(readExternalMarker(cutClosing, null)).toEqual({ kind: 'undecidable' });
    expect(readExternalMarker(`\uFEFF---\ntitle: x\n--\nexternal\\x5fsource: gcal\n`, null)).toEqual({ kind: 'undecidable' });
    expect(readExternalMarker(noteWith(['title: x']).replace(/\n---\n/u, '\n--\n'), null)).toEqual({ kind: 'none' });
    expect(readExternalMarker('# memo\nexternal_source: gcal\nexternal_id: abc\n--\n', null)).toEqual({ kind: 'none' });
  });

  it('takes no value from tco\'s task reader: a marker key both read is decided by Obsidian\'s reading alone', () => {
    const keys = ['target_date', 'taskId', 'external_source', 'external_id'];
    expect(readExternalMarker(noteWith(['external_source: gcal', 'external_id: 12345']), keys)).toEqual({ kind: 'none' });
    expect(readExternalMarker(noteWith(['external_source: gcal', 'external_id: abc']), keys)).toEqual(marker('abc'));
    expect(readExternalMarker(noteWith(['title: x']), ['target_date', 'title'])).toEqual({ kind: 'none' });
  });
});

describe('tasksWithMarkerOnDay', () => {
  const task = (filePath: string, source?: string, id?: string, day = 'mon'): TaskData => ({
    filePath, name: filePath, frontmatter: { day }, ...(source && id ? { externalMarker: { source, id } } : {}),
  });
  const onMonday = (t: TaskData): boolean => t.frontmatter.day === 'mon';

  it('finds only notes with exactly that source and id, on the day, first by vault path', () => {
    const tasks = [
      task('T/b.md', 'gcal', 'abc'),
      task('T/a (1).md', 'gcal', 'abc'),
      task('T/A.md', 'gcal', 'ABC'),
      task('T/c.md', 'linear', 'abc'),
      task('T/d.md', 'gcal', 'abc', 'tue'),
      task('T/e.md'),
      task('T/a.md', 'gcal', 'abc'),
    ];
    expect(tasksWithMarkerOnDay(tasks, { source: 'gcal', id: 'abc' }, onMonday).map(t => t.filePath))
      .toEqual(['T/a (1).md', 'T/a.md', 'T/b.md']);
  });

  it('finds nothing for the marker on another day', () => {
    const tasks = [task('T/a.md', 'gcal', 'abc', 'tue')];
    expect(tasksWithMarkerOnDay(tasks, { source: 'gcal', id: 'abc' }, onMonday)).toEqual([]);
  });

  it('asks the day test only for notes with the marker', () => {
    const isOnDay = jest.fn(() => true);
    tasksWithMarkerOnDay([task('T/a.md', 'gcal', 'x'), task('T/b.md')], { source: 'gcal', id: 'abc' }, isOnDay);
    expect(isOnDay).not.toHaveBeenCalled();
  });
});
