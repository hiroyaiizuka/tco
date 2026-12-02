import { displayTitle } from '../../src/utils/taskTitle';

describe('displayTitle (the plugin\'s resolveTaskDisplayTitle)', () => {
  it('is the trimmed frontmatter title, else the file name', () => {
    expect(displayTitle({ frontmatter: { title: '  表示名 ' }, name: 'file' })).toBe('表示名');
    expect(displayTitle({ frontmatter: {}, name: 'file' })).toBe('file');
    expect(displayTitle({ frontmatter: { title: '   ' }, name: 'file' })).toBe('file');
    expect(displayTitle({ frontmatter: { title: 42 }, name: 'file' })).toBe('file');
  });
});
