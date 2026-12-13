import {
  isOpenableTaskActionUrl,
  readObsidianTaskActions,
  readTaskActions,
  serializeTaskActions,
  taskActionsFrontmatterLines,
  taskActionsFrontmatterUpdates,
  validateTaskActionUrl,
  type TaskAction,
} from '../../src/utils/taskActions';
import { processFrontMatter } from '../../src/utils/obsidianFrontmatter';
import { parseTaskActionTokens, type TaskActionToken } from '../../src/services/taskActionInput';
import { TcoError, UsageError } from '../../src/utils/tcoError';

describe('readTaskActions (matches TaskActionsConfig.ts)', () => {
  it('reads open_url and run_ai_task in order', () => {
    expect(
      readTaskActions({
        task_actions: [
          { type: 'open_url', url: ' https://zoom.us/j/1 ' },
          { type: 'run_ai_task', taskId: 'tc-task-1' },
        ],
      }),
    ).toEqual([
      { type: 'open_url', url: 'https://zoom.us/j/1', openIn: 'obsidian' },
      { type: 'run_ai_task', taskId: 'tc-task-1' },
    ]);
  });

  it('treats an omitted or start trigger as start', () => {
    expect(
      readTaskActions({
        task_actions: [
          { type: 'open_url', url: 'https://a.example', trigger: 'start' },
          { type: 'open_url', url: 'https://b.example' },
        ],
      }),
    ).toHaveLength(2);
  });

  it('ignores unknown types, unknown triggers and malformed entries', () => {
    expect(
      readTaskActions({
        task_actions: [
          { type: 'open_note', path: 'a.md' },
          { type: 'open_url', url: 'https://a.example', trigger: 'complete' },
          { type: 'open_url', url: 'https://a.example', trigger: 3 },
          { type: 'open_url' },
          { type: 'open_url', url: '   ' },
          { type: 'run_ai_task', taskId: 42 },
          { type: 'run_ai_task', taskId: '   ' },
          'open_url',
          null,
          ['open_url'],
          { type: 'open_url', url: 'https://kept.example' },
        ],
      }),
    ).toEqual([{ type: 'open_url', url: 'https://kept.example', openIn: 'obsidian' }]);
  });

  it.each([undefined, null, {}, { task_actions: 'x' }, { task_actions: { type: 'open_url' } }])(
    'returns no actions for %p',
    frontmatter => {
      expect(readTaskActions(frontmatter as Record<string, unknown>)).toEqual([]);
    },
  );

  it('does not mutate its input', () => {
    const entries = [{ type: 'open_url', url: ' https://a.example ' }, { type: 'nope' }];
    const frontmatter = { task_actions: entries };
    const snapshot = JSON.stringify(frontmatter);
    readTaskActions(frontmatter);
    expect(JSON.stringify(frontmatter)).toBe(snapshot);
  });

  it('reads open_in browser, and anything else as obsidian default', () => {
    expect(
      readTaskActions({
        task_actions: [
          { type: 'open_url', url: 'https://a.example', open_in: 'browser' },
          { type: 'open_url', url: 'https://b.example', open_in: 'somewhere' },
          { type: 'open_url', url: 'https://c.example' },
        ],
      }).map(action => (action.type === 'open_url' ? action.openIn : null)),
    ).toEqual(['browser', 'obsidian', 'obsidian']);
  });
});

describe('serializeTaskActions and YAML formatting', () => {
  it('omits open_in for obsidian default and writes open_in only for browser', () => {
    expect(
      serializeTaskActions([
        { type: 'open_url', url: 'https://zoom.us/j/1', openIn: 'browser' },
        { type: 'open_url', url: 'https://a.example', openIn: 'obsidian' },
        { type: 'run_ai_task', taskId: 'tc-task-1' },
      ]),
    ).toEqual([
      { type: 'open_url', url: 'https://zoom.us/j/1', open_in: 'browser' },
      { type: 'open_url', url: 'https://a.example' },
      { type: 'run_ai_task', taskId: 'tc-task-1' },
    ]);
    expect(serializeTaskActions([])).toBeUndefined();
  });

  it('matches Obsidian processFrontMatter YAML output byte-for-byte', () => {
    const actions: TaskAction[] = [
      { type: 'open_url', url: 'https://zoom.us/j/1', openIn: 'browser' },
      { type: 'open_url', url: 'https://example.com/doc', openIn: 'obsidian' },
      { type: 'run_ai_task', taskId: 'tc-task-ai-1' },
    ];
    const fromObsidian = processFrontMatter('---\ntitle: Test\n---\n', fm => {
      fm.task_actions = serializeTaskActions(actions);
    });
    const fromTco = ['---', 'title: Test', ...taskActionsFrontmatterLines(actions), '---', ''].join('\n');
    expect(fromTco).toBe(fromObsidian);
  });
});

describe('isOpenableTaskActionUrl and validateTaskActionUrl', () => {
  it.each([
    'https://zoom.us/j/123',
    'zoommtg://zoom.us/join?confno=1',
    'shortcuts://run-shortcut?name=Focus',
    'obsidian://open?vault=v&file=a',
    'mailto:me@example.com',
    'tel:+81312345678',
    'msteams://teams.microsoft.com/l/meetup-join/x',
    'HTTPS://example.com',
    'things:///show?id=today',
    'file:///C:/Users/me/plan.xlsx',
    'C:\\Users\\me\\plan.xlsx',
    'C:/Users/me/plan.xlsx',
  ])('allows %s', url => {
    expect(isOpenableTaskActionUrl(url)).toBe(true);
    expect(validateTaskActionUrl(` ${url} `)).toBe(url);
  });

  it.each([
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    ' \tjavascript:alert(1)',
    'java\nscript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    '\\\\server\\share\\run.exe',
    'zoom.us/j/123',
    '',
  ])('refuses %p', url => {
    expect(isOpenableTaskActionUrl(url)).toBe(false);
    expect(() => validateTaskActionUrl(url)).toThrow(TcoError);
    try {
      validateTaskActionUrl(url);
    } catch (err) {
      expect((err as TcoError).code).toBe('invalid_argument');
    }
  });

  it('refuses control characters, C1 controls, and Unicode line breaks even in an otherwise valid URL', () => {
    for (const bad of [
      'https://example.com/\0bad',
      'https://example.com/\nbad',
      'https://example.com/\u0085bad',
      'https://example.com/\u0090bad',
      'https://example.com/\u2028bad',
      'https://example.com/\u2029bad',
    ]) {
      expect(() => validateTaskActionUrl(bad)).toThrow(TcoError);
      try {
        validateTaskActionUrl(bad);
      } catch (err) {
        expect((err as TcoError).code).toBe('invalid_argument');
      }
    }
  });
});

describe('readObsidianTaskActions and YAML 1.1 merge key handling', () => {
  it('returns [] for YAML 1.1 merge keys (<<: *base) that Obsidian YAML 1.2 does not expand, and forces rewrite in updates', () => {
    const raw = [
      '---',
      'taskId: tc-task-merge-1',
      'base: &base',
      '  type: open_url',
      '  url: https://zoom.us/j/1',
      'task_actions:',
      '  - <<: *base',
      '---',
      '',
    ].join('\n');
    const obsidian = readObsidianTaskActions(raw);
    expect(obsidian.actions).toEqual([]);

    const jsYamlExpanded = {
      task_actions: [{ type: 'open_url', url: 'https://zoom.us/j/1' }],
    };
    const requested: TaskAction[] = [{ type: 'open_url', url: 'https://zoom.us/j/1', openIn: 'obsidian' }];
    const updates = taskActionsFrontmatterUpdates(requested, jsYamlExpanded, obsidian.frontmatter);
    expect(updates).toHaveLength(1);
    expect(updates[0][0]).toBe('task_actions');
  });
});

describe('taskActionsFrontmatterUpdates (idempotency)', () => {
  const zoom: TaskAction = { type: 'open_url', url: 'https://zoom.us/j/1', openIn: 'browser' };

  it('returns [] when --no-action runs on a note without task_actions', () => {
    expect(taskActionsFrontmatterUpdates([], { title: 'x' })).toEqual([]);
  });

  it('removes task_actions when --no-action runs on empty or malformed task_actions', () => {
    expect(taskActionsFrontmatterUpdates([], { task_actions: [] })).toEqual([['task_actions', undefined]]);
    expect(taskActionsFrontmatterUpdates([], { task_actions: 'broken' })).toEqual([['task_actions', undefined]]);
    expect(taskActionsFrontmatterUpdates([], { task_actions: null })).toEqual([['task_actions', undefined]]);
  });

  it('returns [] when existing task_actions already matches requested actions exactly', () => {
    expect(taskActionsFrontmatterUpdates([zoom], {
      task_actions: [{ type: 'open_url', url: 'https://zoom.us/j/1', open_in: 'browser' }],
    })).toEqual([]);
  });

  it('rewrites when existing task_actions contains extra ignored/malformed entries', () => {
    const updates = taskActionsFrontmatterUpdates([zoom], {
      task_actions: [
        { type: 'open_url', url: 'https://zoom.us/j/1', open_in: 'browser' },
        { type: 'unknown' },
      ],
    });
    expect(updates).toHaveLength(1);
    expect(updates[0][0]).toBe('task_actions');
  });
});

describe('parseTaskActionTokens (order preservation and --open-in binding)', () => {
  it('binds --open-in after --action-url, preserves mixed order, and defaults unspecified URLs to obsidian', () => {
    const tokens: TaskActionToken[] = [
      { kind: 'url', value: 'https://zoom.us/j/1' },
      { kind: 'open-in', value: 'browser' },
      { kind: 'ai', value: 'tc-task-ai-1' },
      { kind: 'url', value: 'https://example.com/doc' },
      { kind: 'url', value: 'https://meet.google.com/abc' },
      { kind: 'open-in', value: 'obsidian' },
    ];
    expect(parseTaskActionTokens(tokens)).toEqual([
      { type: 'open_url', url: 'https://zoom.us/j/1', openIn: 'browser' },
      { type: 'run_ai_task', selector: 'tc-task-ai-1' },
      { type: 'open_url', url: 'https://example.com/doc', openIn: 'obsidian' },
      { type: 'open_url', url: 'https://meet.google.com/abc', openIn: 'obsidian' },
    ]);
  });

  it('applies a single leading --open-in as default for all --action-url options', () => {
    const tokens: TaskActionToken[] = [
      { kind: 'open-in', value: 'browser' },
      { kind: 'url', value: 'https://a.example' },
      { kind: 'ai', value: 'title:要約' },
      { kind: 'url', value: 'https://b.example' },
    ];
    expect(parseTaskActionTokens(tokens)).toEqual([
      { type: 'open_url', url: 'https://a.example', openIn: 'browser' },
      { type: 'run_ai_task', selector: 'title:要約' },
      { type: 'open_url', url: 'https://b.example', openIn: 'browser' },
    ]);
  });

  it.each<[string, TaskActionToken[], string]>([
    ['invalid --open-in value', [{ kind: 'url', value: 'https://a.example' }, { kind: 'open-in', value: 'safari' }], 'Invalid --open-in value'],
    ['--open-in without --action-url', [{ kind: 'open-in', value: 'browser' }], '--open-in requires --action-url'],
    ['--open-in with only --action-ai', [{ kind: 'ai', value: 'tc-task-1' }, { kind: 'open-in', value: 'browser' }], '--open-in requires --action-url'],
    ['leading --open-in combined with trailing --open-in', [
      { kind: 'open-in', value: 'browser' },
      { kind: 'url', value: 'https://a.example' },
      { kind: 'open-in', value: 'obsidian' },
    ], 'Cannot combine a leading --open-in'],
    ['two leading --open-in', [
      { kind: 'open-in', value: 'browser' },
      { kind: 'open-in', value: 'obsidian' },
      { kind: 'url', value: 'https://a.example' },
    ], 'Multiple --open-in options before --action-url'],
    ['two consecutive --open-in after one URL', [
      { kind: 'url', value: 'https://a.example' },
      { kind: 'open-in', value: 'browser' },
      { kind: 'open-in', value: 'obsidian' },
    ], 'Multiple --open-in options for the same --action-url'],
    ['--open-in immediately after --action-ai', [
      { kind: 'url', value: 'https://a.example' },
      { kind: 'ai', value: 'tc-task-1' },
      { kind: 'open-in', value: 'browser' },
    ], '--open-in cannot immediately follow --action-ai'],
    ['--open-in between --action-ai and first --action-url', [
      { kind: 'ai', value: 'tc-task-1' },
      { kind: 'open-in', value: 'browser' },
      { kind: 'url', value: 'https://a.example' },
    ], '--open-in cannot immediately follow --action-ai'],
  ])('refuses %s', (_label, tokens, expectedMessage) => {
    expect(() => parseTaskActionTokens(tokens)).toThrow(UsageError);
    expect(() => parseTaskActionTokens(tokens)).toThrow(expectedMessage);
  });
});
