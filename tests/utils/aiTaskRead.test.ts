import { extractPrompt, promptMarkersBroken, readAiTaskLink, readAiTaskView } from '../../src/utils/aiTaskRead';
import { PROMPT_END_MARKER as END, PROMPT_START_MARKER as START, aiTaskBody, storedPrompt } from '../../src/utils/aiTaskNote';

const note = (...lines: string[]): string => lines.join('\n');

describe('readAiTaskView', () => {
  it('is null for a human task, as the plugin reads ai_task only as the boolean true', () => {
    expect(readAiTaskView({}, '')).toBeNull();
    expect(readAiTaskView({ ai_task: 'true', ai_task_host: 'codex' }, '')).toBeNull();
    expect(readAiTaskView({ ai_task: 1 }, '')).toBeNull();
  });

  it.each([
    ['claude', 'claude'],
    ['codex', 'codex'],
    ['cursor', 'cursor'],
    ['antigravity', 'antigravity'],
    [' Codex ', 'codex'],
    ['  Antigravity  ', 'antigravity'],
    ['gemini', 'claude'],
    [42, 'claude'],
    [undefined, 'claude'],
  ])('reads ai_task_host %p as %p', (host, expected) => {
    expect(readAiTaskView({ ai_task: true, ai_task_host: host }, '')?.host).toBe(expected);
  });

  it.each([
    ['a shell-like string', '--model "o 3" --flag \'\'', ['--model', 'o 3', '--flag', '']],
    ['a list, verbatim, empty entries kept and non-strings dropped', ['--model', '', 3, 'x y', null], ['--model', '', 'x y']],
    ['nothing', undefined, []],
    ['an object', { a: 1 }, []],
  ])('reads ai_task_args as %s', (_case, args, expected) => {
    expect(readAiTaskView({ ai_task: true, ai_task_args: args }, '')?.args).toEqual(expected);
  });

  it.each([
    ['repo', 'repo'],
    ['  spaced  ', '  spaced  '],
    ['', null],
    ['   ', null],
    [7, null],
  ])('reads ai_task_cwd %p as %p', (cwd, expected) => {
    expect(readAiTaskView({ ai_task: true, ai_task_cwd: cwd }, '')?.cwd).toBe(expected);
  });

  it.each([
    ['[[TaskChute/Recipes/weekly]]', 'TaskChute/Recipes/weekly.md'],
    ['[[TaskChute/Recipes/weekly.md|Weekly]]', 'TaskChute/Recipes/weekly.md'],
    ['TaskChute/Recipes/plain', 'TaskChute/Recipes/plain.md'],
    ['  ', null],
    [['TaskChute/Recipes/a'], null],
  ])('reads recipe %p as the vault path %p', (recipe, expected) => {
    expect(readAiTaskView({ ai_task: true, recipe }, '')?.recipe).toBe(expected);
  });

  it('puts every field together', () => {
    const content = note('---', 'ai_task: true', '---', '', '# T', '', '## Prompt', '', START, 'Do it', END, '');
    expect(readAiTaskView({ ai_task: true, ai_task_host: 'cursor' }, content)).toEqual({
      host: 'cursor', args: [], cwd: null, recipe: null, prompt: 'Do it', promptMarkers: true, linked: null,
    });
  });
});

describe('readAiTaskLink', () => {
  it('reads an enabled and a disabled link, with the title trimmed', () => {
    expect(readAiTaskLink({ obsidian_sync: { enabled: true, taskTitle: '  Inbox zero ', matchType: 'exact' } }))
      .toEqual({ enabled: true, taskTitle: 'Inbox zero', matchType: 'exact' });
    expect(readAiTaskLink({ obsidian_sync: { enabled: false, taskTitle: 'Inbox', matchType: 'contains' } }))
      .toEqual({ enabled: false, taskTitle: 'Inbox', matchType: 'contains' });
  });

  it.each([
    ['missing', undefined],
    ['a string', 'Inbox'],
    ['a list', [{ enabled: true, taskTitle: 'x', matchType: 'exact' }]],
    ['enabled as a string', { enabled: 'true', taskTitle: 'x', matchType: 'exact' }],
    ['a blank title', { enabled: true, taskTitle: '  ', matchType: 'exact' }],
    ['an unknown matchType', { enabled: true, taskTitle: 'x', matchType: 'regex' }],
    ['no matchType', { enabled: true, taskTitle: 'x' }],
  ])('is null for obsidian_sync %s', (_case, value) => {
    expect(readAiTaskLink({ obsidian_sync: value })).toBeNull();
  });
});

describe('extractPrompt', () => {
  it('reads between the markers, keeping inner blank lines and indentation', () => {
    expect(extractPrompt(note('## Prompt', '', START, '  one', '', 'two  ', END, '', '## Notes', 'x')))
      .toEqual({ prompt: '  one\n\ntwo  ', markers: true });
  });

  it('without markers reads the whole section up to the next H1/H2, trimmed', () => {
    expect(extractPrompt(note('# T', '## prompt ##', '', 'do this', '### still in', '', '# Next', 'not this')))
      .toEqual({ prompt: 'do this\n### still in', markers: false });
  });

  it('takes one backslash off a hash-leading line, behind up to three spaces', () => {
    expect(extractPrompt(note('## Prompt', START, '\\# Goal', '   \\\\## Two', '    \\# code', END)).prompt)
      .toBe('# Goal\n   \\## Two\n    \\# code');
  });

  it('reads CRLF notes as LF', () => {
    expect(extractPrompt(['## Prompt', START, 'a', 'b', END, ''].join('\r\n'))).toEqual({ prompt: 'a\nb', markers: true });
  });

  it('is null with no Prompt section, a blank one, or blank markers', () => {
    expect(extractPrompt(note('# T', 'body'))).toEqual({ prompt: null, markers: false });
    expect(extractPrompt(note('## Prompt', '', '  ', '## Next'))).toEqual({ prompt: null, markers: false });
    expect(extractPrompt(note('## Prompt', START, ' ', END))).toEqual({ prompt: null, markers: true });
  });

  it('ignores markers outside the Prompt section, and an end marker before the start', () => {
    expect(extractPrompt(note(START, 'x', END, '## Prompt', 'inside'))).toEqual({ prompt: 'inside', markers: false });
    expect(extractPrompt(note('## Prompt', END, 'y', START))).toEqual({ prompt: `${END}\ny\n${START}`, markers: false });
  });

  it.each([
    'plain',
    '# Goal\r\nTidy "the" inbox\n',
    '   ## indented heading\n\\# already escaped\n    # code',
    '\n\nlead and trail\n\n',
    '   ',
  ])('reads back what tco add --ai writes: %p', prompt => {
    const content = note('---', 'ai_task: true', '---', aiTaskBody('Name', prompt));
    const stored = storedPrompt(prompt);
    expect(extractPrompt(content)).toEqual({ prompt: stored === '' ? null : stored, markers: true });
  });
});

describe('promptMarkersBroken', () => {
  it.each([
    ['a start and a later end', note('## Prompt', START, 'x', END), false],
    ['no markers', note('## Prompt', 'x'), false],
    ['a start only', note('## Prompt', START, 'x'), true],
    ['an end only', note('## Prompt', 'x', END), true],
    ['the end before the start', note('## Prompt', END, 'x', START), true],
    ['an end before and after the start', note(END, '## Prompt', START, 'x', END), false],
    ['markers with no Prompt heading', note('# T', START, END), false],
    ['a start marker with no heading and no end', note('# T', START), true],
  ])('%s: %p', (_case, content, broken) => {
    expect(promptMarkersBroken(content)).toBe(broken);
  });
});
