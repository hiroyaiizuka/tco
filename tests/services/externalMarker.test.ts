import {
  markerFromOptions, markerFrontmatterLines, markerOfFrontmatter, tasksWithMarkerOnDay, MAX_SOURCE_ID_LENGTH, MAX_SOURCE_LENGTH,
} from '../../src/services/externalMarker';
import { FrontmatterService } from '../../src/services/FrontmatterService';
import { VaultService } from '../../src/services/VaultService';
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
});

describe('the marker in the frontmatter', () => {
  const frontmatter = new FrontmatterService(new VaultService('/nonexistent-vault-for-parse-only'));

  /** A note as createFile writes it: the marker lines last. */
  function noteWith(lines: string[]): string {
    return ['---', 'target_date: 2026-12-14', 'taskId: tc-task-x', ...lines, '---', '', '# x', ''].join('\n');
  }

  it.each(AWKWARD_IDS)('writes %j so that it reads back as the same string, in both readers', id => {
    const lines = markerFrontmatterLines({ source: 'gcal', id });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe('external_source: gcal');
    const raw = noteWith(lines);
    const { data } = frontmatter.parseString(raw);
    expect(frontmatter.externalMarkerOf(raw, data)).toEqual({ source: 'gcal', id });
    expect(markerOfFrontmatter(frontmatter.noteFromText(raw).frontmatter)).toEqual({ source: 'gcal', id });
  });

  it.each(AWKWARD_IDS)('reads %j back as the same string after Obsidian rewrites the block, dropping quotes YAML 1.2 does not need', id => {
    const raw = noteWith(markerFrontmatterLines({ source: 'gcal', id }));
    // What the plugin's ScheduledTimeModal does to a note.
    const rewritten = processFrontMatter(raw, fm => {
      fm.scheduled_time = '11:00';
    });

    expect(rewritten).toContain('scheduled_time: 11:00');
    expect(frontmatter.externalMarkerOf(rewritten, frontmatter.parseString(rewritten).data)).toEqual({ source: 'gcal', id });
  });

  it('reads hand-written values as Obsidian does: a date or HH:mm stays a string, a number or boolean is no marker', () => {
    const marker = (line: string) => {
      const raw = noteWith(['external_source: gcal', line]);
      return frontmatter.externalMarkerOf(raw, frontmatter.parseString(raw).data);
    };
    expect(marker('external_id: 2026-12-14')).toEqual({ source: 'gcal', id: '2026-12-14' });
    expect(marker('external_id: 12:30')).toEqual({ source: 'gcal', id: '12:30' });
    expect(marker('external_id: abc')).toEqual({ source: 'gcal', id: 'abc' });
    expect(marker('external_id: 123_456')).toEqual({ source: 'gcal', id: '123_456' });
    expect(marker('external_id: 12345')).toBeNull();
    expect(marker('external_id: 0o17')).toBeNull();
    expect(marker('external_id: false')).toBeNull();
    expect(marker('external_id:')).toBeNull();
    expect(marker('external_id: [a]')).toBeNull();
  });

  it('reads a block Obsidian cannot read as written, so tco still finds the task it lists', () => {
    // A comment right after a quoted value: js-yaml 3 reads it, YAML 1.2 refuses it.
    const raw = noteWith(['external_source: gcal', 'external_id: 2026-12-14', 'note: "x"#c']);
    const { data } = frontmatter.parseString(raw);

    expect(frontmatter.externalMarkerOf(raw, data)).toEqual({ source: 'gcal', id: '2026-12-14' });
  });

  it('is no marker, without throwing, when neither Obsidian nor the as-written reading reads the block', () => {
    // The same key twice once a date stays a string; gray-matter reads the first as a Date, so tco lists the task.
    const raw = noteWith(['external_source: gcal', 'external_id: abc', '2026-12-14: a', '\'2026-12-14\': b']);
    const { data } = frontmatter.parseString(raw);

    expect(data.external_id).toBe('abc');
    expect(frontmatter.externalMarkerOf(raw, data)).toBeNull();
  });

  it('is no marker with one of the two keys', () => {
    const raw = noteWith(['external_source: gcal']);
    expect(frontmatter.externalMarkerOf(raw, frontmatter.parseString(raw).data)).toBeNull();
    expect(markerOfFrontmatter({ external_id: 'abc' })).toBeNull();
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
