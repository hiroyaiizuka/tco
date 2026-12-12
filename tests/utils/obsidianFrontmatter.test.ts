import { obsidianNormalizePath, processFrontMatter, readFrontMatter } from '../../src/utils/obsidianFrontmatter';
import { TcoError } from '../../src/utils/tcoError';

describe('processFrontMatter (Obsidian FileManager.processFrontMatter)', () => {
  it('writes the keys back in the order they were read, new keys last, removed keys gone', () => {
    const text = [
      '---',
      'title: Template title',
      'status: done',
      'owner: me',
      'tags:',
      '  - a',
      '  - b',
      'order: 3',
      '---',
      '# Body',
      '',
    ].join('\n');

    const result = processFrontMatter(text, fm => {
      delete fm.title;
      fm.status = 'todo';
      delete fm.order;
      fm.start = '2026-12-09';
    });

    expect(result).toBe([
      '---',
      'status: todo',
      'owner: me',
      'tags:',
      '  - a',
      '  - b',
      'start: 2026-12-09',
      '---',
      '# Body',
      '',
    ].join('\n'));
  });

  it('quotes what YAML would read as something else, with double quotes, and keeps dates as written strings', () => {
    const result = processFrontMatter('---\nstart: 2026-01-01\ncount: 1.0\nflag: yes\n---\n', fm => {
      fm.goal = '[[Goal - Ship]]';
      fm.text = 'true';
      fm.empty = null;
    });

    expect(result).toBe('---\nstart: 2026-01-01\ncount: 1\nflag: yes\ngoal: "[[Goal - Ship]]"\ntext: "true"\nempty:\n---\n');
  });

  it('adds a frontmatter block ahead of a note that has none', () => {
    expect(processFrontMatter('# Body\n', fm => {
      fm.status = 'todo';
    })).toBe('---\nstatus: todo\n---\n# Body\n');
    expect(processFrontMatter('', fm => {
      fm.status = 'todo';
    })).toBe('---\nstatus: todo\n---\n');
  });

  it('fills an empty block, and keeps the line ends around the block as they were', () => {
    expect(processFrontMatter('---\n---\nbody\n', fm => {
      fm.status = 'todo';
    })).toBe('---\nstatus: todo\n---\nbody\n');
    expect(processFrontMatter('---\r\nfoo: 1\r\n---\r\nBody\r\n', fm => {
      fm.status = 'todo';
    })).toBe('---\r\nfoo: 1\nstatus: todo\n---\r\nBody\r\n');
  });

  it('ends the block only at a --- that starts a line', () => {
    expect(processFrontMatter('---\na: x---\n---\nbody\n', fm => {
      fm.b = 1;
    })).toBe('---\na: x---\nb: 1\n---\nbody\n');
  });

  it('drops the block when no key is left', () => {
    expect(processFrontMatter('---\na: 1\n---\nbody\n', fm => {
      delete fm.a;
    })).toBe('body\n');
  });

  it('throws TcoError(io_error) on frontmatter YAML cannot read, as Obsidian does', () => {
    for (const bad of ['---\na: 1\na: 2\n---\n', '---\na: [1\n---\n']) {
      let thrown: unknown;
      try {
        processFrontMatter(bad, () => undefined);
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(TcoError);
      expect((thrown as TcoError).code).toBe('io_error');
      expect((thrown as TcoError).cause).toBeInstanceOf(Error);

      let readThrown: unknown;
      try {
        readFrontMatter(bad);
      } catch (err) {
        readThrown = err;
      }
      expect(readThrown).toBeInstanceOf(TcoError);
      expect((readThrown as TcoError).code).toBe('io_error');
    }
  });
});

describe('readFrontMatter', () => {
  it('reads the block as Obsidian does: YAML 1.2, dates stay strings, no block is empty', () => {
    expect(readFrontMatter('---\ngoal: "[[Goal - Ship]]"\nstart: 2026-12-09\n---\nbody')).toEqual({ goal: '[[Goal - Ship]]', start: '2026-12-09' });
    expect(readFrontMatter('# no block\n')).toEqual({});
    expect(readFrontMatter('---\n---\n')).toEqual({});
  });
});

describe('obsidianNormalizePath', () => {
  it('folds slashes, trims them at both ends, and makes the name NFC, as Obsidian\'s normalizePath does', () => {
    expect(obsidianNormalizePath('/TaskChute//Projects/')).toBe('TaskChute/Projects');
    expect(obsidianNormalizePath('TaskChute\\Projects\\Project - A.md')).toBe('TaskChute/Projects/Project - A.md');
    expect(obsidianNormalizePath('Te\u0301mplates/x.md')).toBe('T\u00E9mplates/x.md');
    expect(obsidianNormalizePath('a\u00A0b')).toBe('a b');
  });
});
