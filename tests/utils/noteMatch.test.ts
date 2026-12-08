import { matchNotes } from '../../src/utils/noteMatch';

describe('matchNotes', () => {
  const notes = [
    { path: 'Goals/Goal - Launch.md', name: 'Launch' },
    { path: 'Goals/Sub/Goal - Launch.md', name: 'Launch' },
    { path: 'Goals/Hiring.md', name: 'Hiring' },
    { path: 'Goals/Goal - 採用.md', name: '採用' },
  ];

  it('matches by vault path, with or without .md, ignoring a leading slash and backslashes', () => {
    expect(matchNotes(notes, 'Goals/Goal - Launch.md')).toEqual([notes[0]]);
    expect(matchNotes(notes, 'Goals/Sub/Goal - Launch')).toEqual([notes[1]]);
    expect(matchNotes(notes, '/Goals/Hiring.md')).toEqual([notes[2]]);
    expect(matchNotes(notes, 'Goals\\Hiring')).toEqual([notes[2]]);
  });

  it('matches by note name and by display name, returning every candidate', () => {
    expect(matchNotes(notes, 'Hiring')).toEqual([notes[2]]);
    expect(matchNotes(notes, 'Goal - Launch')).toEqual([notes[0], notes[1]]);
    expect(matchNotes(notes, 'Launch')).toEqual([notes[0], notes[1]]);
  });

  it('compares in NFC and trims the query', () => {
    expect(matchNotes(notes, '  採用 ')).toEqual([notes[3]]);
    expect(matchNotes(notes, 'Goal - 採用'.normalize('NFD'))).toEqual([notes[3]]);
  });

  it('returns no candidates for an empty query or a partial name', () => {
    expect(matchNotes(notes, '   ')).toEqual([]);
    expect(matchNotes(notes, 'Laun')).toEqual([]);
    expect(matchNotes(notes, 'goal - launch')).toEqual([]);
  });
});
