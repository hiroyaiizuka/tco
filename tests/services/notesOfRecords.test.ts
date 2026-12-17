import { notesOfRecords, type TaskRecord } from '../../src/services/notesOfRecords';
import type { TaskData } from '../../src/types';

const note = (filePath: string, taskId?: string): TaskData => ({
  filePath, taskId, name: filePath.split('/').pop()!.replace(/\.md$/, ''), frontmatter: {},
});

describe('notesOfRecords', () => {
  const cases: Array<[what: string, record: TaskRecord, notes: TaskData[], of: string | undefined]> = [
    ['the note at its path', { taskPath: 'a.md', taskId: 'a' }, [note('b.md', 'b'), note('a.md', 'a')], 'a.md'],
    [
      'the note at its path, not an earlier one of another task',
      { taskPath: 'weekly2.md', taskId: 'b' }, [note('weekly.md', 'a'), note('weekly2.md', 'b')], 'weekly2.md',
    ],
    [
      'the note at its path, not a note of the same name in another folder',
      { taskPath: 'zzz/会議.md', taskId: 'z' }, [note('aaa/会議.md', 'a'), note('zzz/会議.md', 'z')], 'zzz/会議.md',
    ],
    [
      'the note at its path, not a copy that kept the taskId',
      { taskPath: 'original.md', taskId: 'x' }, [note('copy.md', 'x'), note('original.md', 'x')], 'original.md',
    ],
    ['the note at its path when the record has no taskId', { taskPath: 'a.md' }, [note('a.md', 'a')], 'a.md'],
    ['the note at its path when the note has no taskId', { taskPath: 'a.md', taskId: 'a' }, [note('a.md')], 'a.md'],
    ['no note when only one with another taskId is at its path', { taskPath: 'a.md', taskId: 'gone' }, [note('a.md', 'a')], undefined],
    ['the renamed note', { taskPath: 'old.md', taskId: 'a' }, [note('b.md', 'b'), note('new.md', 'a')], 'new.md'],
    [
      'the renamed note, not a new one at its old path',
      { taskPath: 'memo.md', taskId: '1' }, [note('memo.md', '2'), note('memo-old.md', '1')], 'memo-old.md',
    ],
    [
      'the renamed note, not a new one without a taskId at its old path',
      { taskPath: 'memo.md', taskId: '1' }, [note('memo.md'), note('memo-old.md', '1')], 'memo-old.md',
    ],
    ['no note by name alone, which may be another task', { taskPath: 'a/memo.md' }, [note('b/memo.md')], undefined],
    ['no note for a record that names none', {}, [note('a.md')], undefined],
  ];

  it.each(cases)('gives a record %s', (_what, record, notes, of) => {
    expect(notesOfRecords([record], notes).map(found => found?.filePath)).toEqual([of]);
  });

  it('gives each record one note, in the order of the records', () => {
    const notes = [note('a.md', 'a'), note('b.md', 'b')];
    const records = [{ taskPath: 'b.md' }, { taskPath: 'gone.md', taskId: 'gone' }, { taskPath: 'a.md' }, { taskPath: 'b.md' }];

    expect(notesOfRecords(records, notes).map(found => found?.filePath)).toEqual(['b.md', undefined, 'a.md', 'b.md']);
  });
});
