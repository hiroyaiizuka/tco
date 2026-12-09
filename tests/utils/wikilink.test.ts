import { countNoteNames, findVaultFile, readWikilinkPath, resolveLink, shortestLinktext } from '../../src/utils/wikilink';

describe('wikilink', () => {
  describe('shortestLinktext', () => {
    const fileToLinktext = (path: string, vaultFiles: readonly string[]) => shortestLinktext(path, countNoteNames(vaultFiles));

    it('is the note name alone when no other markdown note in the vault has it', () => {
      const files = ['TaskChute/Goals/Goal - 講座で見せる.md', 'TaskChute/Tasks/x.md', 'Goal - 講座で見せる.pdf'];
      expect(fileToLinktext('TaskChute/Goals/Goal - 講座で見せる.md', files)).toBe('Goal - 講座で見せる');
    });

    it('is the vault path without .md when another note has the same name, in any letter case', () => {
      const goal = 'TaskChute/Goals/Goal - Dup.md';
      expect(fileToLinktext(goal, [goal, 'Archive/Goal - Dup.md'])).toBe('TaskChute/Goals/Goal - Dup');
      expect(fileToLinktext(goal, [goal, 'Archive/goal - dup.md'])).toBe('TaskChute/Goals/Goal - Dup');
      expect(fileToLinktext(goal, [goal, 'Archive/Goal - Dup (2).md'])).toBe('Goal - Dup');
    });

    it('counts NFC and NFD spellings of a name as the same name and writes NFC', () => {
      const goal = 'Goals/ゴール.md'.normalize('NFD');
      expect(fileToLinktext(goal, [goal])).toBe('ゴール'.normalize('NFC'));
      expect(fileToLinktext(goal, [goal, 'Other/ゴール.md'.normalize('NFC')])).toBe('Goals/ゴール'.normalize('NFC'));
    });

    it('counts a note whose path differs from the goal\'s only in letter case as another note', () => {
      const goal = 'Goals/Goal - X.md';
      expect(fileToLinktext(goal, [goal, 'goals/Goal - X.md'])).toBe('Goals/Goal - X');
    });
  });

  describe('readWikilinkPath', () => {
    it('extracts linkpath from wikilinks, aliases, headings, and bare paths', () => {
      expect(readWikilinkPath('[[Goal - Parent]]')).toBe('Goal - Parent');
      expect(readWikilinkPath('[[Goals/Goal - Parent|Parent Alias]]')).toBe('Goals/Goal - Parent');
      expect(readWikilinkPath('[[Goals/Goal - Parent#Purpose]]')).toBe('Goals/Goal - Parent');
      expect(readWikilinkPath('[[Goals/Goal - Parent#Purpose|My Goal]]')).toBe('Goals/Goal - Parent');
      expect(readWikilinkPath('  [[ Goal - Parent ]]  ')).toBe('Goal - Parent');
      expect(readWikilinkPath('Goals/Goal - Parent.md')).toBe('Goals/Goal - Parent.md');
    });

    it('returns null for empty, blank, or non-string values', () => {
      expect(readWikilinkPath('')).toBeNull();
      expect(readWikilinkPath('   ')).toBeNull();
      expect(readWikilinkPath('[[]]')).toBeNull();
      expect(readWikilinkPath('[[   ]]')).toBeNull();
      expect(readWikilinkPath('[[#heading-only]]')).toBeNull();
      expect(readWikilinkPath('[[|alias-only]]')).toBeNull();
      expect(readWikilinkPath(null)).toBeNull();
      expect(readWikilinkPath(undefined)).toBeNull();
      expect(readWikilinkPath(123)).toBeNull();
      expect(readWikilinkPath(['[[Goal - Parent]]'])).toBeNull();
      expect(readWikilinkPath({ path: 'Goal - Parent' })).toBeNull();
    });
  });

  describe('resolveLink', () => {
    const vaultFiles = [
      'Top.md',
      'Goals/Goal - Alpha.md',
      'Goals/Goal - Beta.md',
      'Goals/Sub/Goal - Gamma.md',
      'Goals/Sub/Goal - Dup.md',
      'Goals/Other/Goal - Dup.md',
      'Archive/Deep/Goal - Dup.md',
      'Goals/Goal - v1.0.md',
      'Goals/plan.pdf',
      'Projects/Project - One.md',
      'Goals/ゴール.md',
    ];

    it('resolves exact vault-relative paths with or without .md', () => {
      expect(resolveLink('Goals/Goal - Alpha', 'TaskChute/Tasks/t1.md', vaultFiles)).toBe('Goals/Goal - Alpha.md');
      expect(resolveLink('Goals/Goal - Alpha.md', 'TaskChute/Tasks/t1.md', vaultFiles)).toBe('Goals/Goal - Alpha.md');
      expect(resolveLink('Top', 'Goals/Goal - Alpha.md', vaultFiles)).toBe('Top.md');
      expect(resolveLink('Goals/plan.pdf', 'TaskChute/Tasks/t1.md', vaultFiles)).toBe('Goals/plan.pdf');
    });

    it('resolves basenames with dots (like v1.0) to .md', () => {
      expect(resolveLink('Goal - v1.0', 'TaskChute/Tasks/t1.md', vaultFiles)).toBe('Goals/Goal - v1.0.md');
      expect(resolveLink('Goals/Goal - v1.0', 'TaskChute/Tasks/t1.md', vaultFiles)).toBe('Goals/Goal - v1.0.md');
    });

    it('resolves bare basenames and partial path suffixes', () => {
      expect(resolveLink('Goal - Alpha', 'TaskChute/Tasks/t1.md', vaultFiles)).toBe('Goals/Goal - Alpha.md');
      expect(resolveLink('Sub/Goal - Gamma', 'TaskChute/Tasks/t1.md', vaultFiles)).toBe('Goals/Sub/Goal - Gamma.md');
      expect(resolveLink('Project - One', 'TaskChute/Tasks/t1.md', vaultFiles)).toBe('Projects/Project - One.md');
    });

    it('prefers same-folder match before global suffix match', () => {
      expect(resolveLink('Goal - Dup', 'Goals/Sub/Goal - Gamma.md', vaultFiles)).toBe('Goals/Sub/Goal - Dup.md');
      expect(resolveLink('Goal - Dup', 'Goals/Other/Note.md', vaultFiles)).toBe('Goals/Other/Goal - Dup.md');
    });

    it('resolves explicit ./ and ../ relative links strictly relative to sourcePath', () => {
      expect(resolveLink('./Goal - Gamma', 'Goals/Sub/Goal - Dup.md', vaultFiles)).toBe('Goals/Sub/Goal - Gamma.md');
      expect(resolveLink('../Goal - Alpha', 'Goals/Sub/Goal - Gamma.md', vaultFiles)).toBe('Goals/Goal - Alpha.md');
      // Escaping vault root or missing relative target does not fall back globally
      expect(resolveLink('../../../../Top', 'Goals/Sub/Goal - Gamma.md', vaultFiles)).toBeNull();
      expect(resolveLink('./Goal - Alpha', 'Goals/Sub/Goal - Gamma.md', vaultFiles)).toBeNull();
    });

    it('matches case-insensitively while preferring exact case', () => {
      const files = ['Goals/goal - case.md', 'Goals/Goal - Case.md'];
      expect(resolveLink('Goal - Case', 'Tasks/t.md', files)).toBe('Goals/Goal - Case.md');
      expect(resolveLink('GOAL - ALPHA', 'Tasks/t.md', vaultFiles)).toBe('Goals/Goal - Alpha.md');
    });

    it('normalizes NFC/NFD Unicode when matching Japanese filenames', () => {
      const nfdVault = ['Goals/' + 'ゴール'.normalize('NFD') + '.md'];
      expect(resolveLink('ゴール'.normalize('NFC'), 'Tasks/t.md', nfdVault)).toBe(nfdVault[0]);
    });

    it('returns null when link is empty or does not match any file', () => {
      expect(resolveLink('', 'Tasks/t.md', vaultFiles)).toBeNull();
      expect(resolveLink('Goal - Missing', 'Tasks/t.md', vaultFiles)).toBeNull();
      expect(resolveLink('Goal - Alpha', 'Tasks/t.md', [])).toBeNull();
    });

    it('freezes the file list it indexed, so changing it later throws instead of resolving against the old list', () => {
      const files = ['Notes/A.md'];
      expect(resolveLink('A', 'Tasks/t.md', files)).toBe('Notes/A.md');
      expect(() => files.push('Notes/B.md')).toThrow(TypeError);
      expect(files).toEqual(['Notes/A.md']);
    });
  });

  describe('findVaultFile', () => {
    it('finds a file by its path with Unicode forms alike, but not another case or without .md (getAbstractFileByPath)', () => {
      const files = ['Projects/Project - A.md', 'ゴール/上.md'.normalize('NFD')];
      expect(findVaultFile('Projects/Project - A.md', files)).toBe('Projects/Project - A.md');
      expect(findVaultFile('/Projects//Project - A.md', files)).toBe('Projects/Project - A.md');
      expect(findVaultFile('ゴール/上.md', files)).toBe(files[1]);
      expect(findVaultFile('projects/project - a.md', files)).toBeNull();
      expect(findVaultFile('projects/project - a.md', files, { anyCase: true })).toBe('Projects/Project - A.md');
      expect(findVaultFile('Projects/Project - A', files)).toBeNull();
      expect(findVaultFile('', files)).toBeNull();
    });
  });
});
