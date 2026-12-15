import { FrontmatterService, normalizeReminderTime } from '../../src/services/FrontmatterService';
import { VaultService } from '../../src/services/VaultService';
import { resolve } from 'path';

const FIXTURE_VAULT = resolve(__dirname, '../fixtures/vault');

describe('FrontmatterService', () => {
  let vault: VaultService;
  let fms: FrontmatterService;

  beforeEach(() => {
    vault = new VaultService(FIXTURE_VAULT);
    fms = new FrontmatterService(vault);
  });

  describe('parseFrontmatter', () => {
    it('should parse a markdown file with frontmatter', async () => {
      const result = await fms.parseFrontmatter('TaskChute/Task/daily-task.md');
      expect(result.data.target_date).toBe('2026-02-26');
      expect(result.data.taskId).toBe('tc-task-daily-001');
      expect(result.data.scheduled_time).toBe('09:00');
    });

    it('should parse routine task frontmatter', async () => {
      const result = await fms.parseFrontmatter('TaskChute/Task/routine-task.md');
      expect(result.data.isRoutine).toBe(true);
      expect(result.data.routine_type).toBe('daily');
      expect(result.data.routine_interval).toBe(1);
    });
  });

  describe('parseString', () => {
    it('should normalize sexagesimal values', () => {
      // 09:55 in YAML is parsed as 595 (9*60+55) by js-yaml
      const raw = `---
scheduled_time: 595
reminder_time: 535
---
# Test`;

      const result = fms.parseString(raw);
      expect(result.data.scheduled_time).toBe('09:55');
      expect(result.data.reminder_time).toBe('08:55');
    });

    it('should keep valid time strings as-is', () => {
      const raw = `---
scheduled_time: "14:30"
---
# Test`;

      const result = fms.parseString(raw);
      expect(result.data.scheduled_time).toBe('14:30');
    });
  });

  describe('normalizeReminderTime', () => {
    it('should normalize HH:mm string', () => {
      expect(normalizeReminderTime('09:55')).toBe('09:55');
      expect(normalizeReminderTime('9:55')).toBe('09:55');
      expect(normalizeReminderTime('14:30')).toBe('14:30');
    });

    it('should convert number (sexagesimal) to HH:mm', () => {
      expect(normalizeReminderTime(595)).toBe('09:55');
      expect(normalizeReminderTime(0)).toBe('00:00');
      expect(normalizeReminderTime(870)).toBe('14:30');
    });

    it('should return undefined for invalid values', () => {
      expect(normalizeReminderTime('invalid')).toBeUndefined();
      expect(normalizeReminderTime(1440)).toBeUndefined();
      expect(normalizeReminderTime(-1)).toBeUndefined();
      expect(normalizeReminderTime(null)).toBeUndefined();
      expect(normalizeReminderTime('25:00')).toBeUndefined();
    });
  });

  describe('updateFrontmatter does not leak into later parses', () => {
    it('a second note with the same text still reads its own values', async () => {
      const { mkdtemp, cp, rm } = await import('node:fs/promises');
      const { tmpdir } = await import('node:os');
      const { join } = await import('node:path');
      const dir = await mkdtemp(join(tmpdir(), 'tco-fm-'));
      try {
        await cp(FIXTURE_VAULT, dir, { recursive: true });
        const copyVault = new VaultService(dir);
        const service = new FrontmatterService(copyVault);
        const raw = await copyVault.readFile('TaskChute/Task/daily-task.md');
        await copyVault.writeFile('TaskChute/Task/twin.md', raw);

        await service.updateFrontmatter('TaskChute/Task/daily-task.md', { target_date: '2030-01-01' });

        const twin = await service.parseFrontmatter('TaskChute/Task/twin.md');
        expect(twin.data.target_date).toBe('2026-02-26');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  });
});

describe('FrontmatterService writes', () => {
  const PATH = 'TaskChute/Task/note.md';

  function setUp(raw?: string) {
    const files = new Map<string, string>(raw === undefined ? [] : [[PATH, raw]]);
    const vault = {
      readFile: jest.fn(async (path: string) => files.get(path)!),
      writeFile: jest.fn(async (path: string, content: string) => {
        files.set(path, content);
      }),
      createFile: jest.fn(async (path: string, content: string) => {
        if (files.has(path)) return false;
        files.set(path, content);
        return true;
      }),
    };
    return { fms: new FrontmatterService(vault as never), vault, read: () => files.get(PATH)! };
  }

  // As the plugin (Obsidian's processFrontMatter) and a person leave a note.
  const PLUGIN_NOTE = [
    '---',
    'taskId: tc-task-1',
    '# a comment',
    'target_date: 2026-02-26',
    'routine_start: "2026-01-05"',
    'created: 2026-02-26T09:00:00+09:00',
    '開始時刻: 10:30',
    'tags:',
    '  - task',
    '',
    'title: Shown',
    '---',
    'body #task',
    '',
  ].join('\n');

  it('updateFrontmatter rewrites only the keys it is given and leaves every other byte as written', async () => {
    const { fms, read } = setUp(PLUGIN_NOTE);

    await fms.updateFrontmatter(PATH, { target_date: '2026-03-01' });

    expect(read()).toBe(PLUGIN_NOTE.replace('target_date: 2026-02-26\n', 'target_date: \'2026-03-01\'\n'));
  });

  it('writes strings, numbers, booleans and arrays as the gray-matter stringify before it did', async () => {
    const { fms, read } = setUp('---\ntaskId: tc-task-1\n---\n');

    await fms.updateFrontmatter(PATH, {
      reminder_time: '09:15',
      routine_start: '2026-03-02',
      routine_type: 'weekly',
      routine_week: 'last',
      routine_interval: 2,
      isRoutine: true,
      routine_weekdays: [1, 3],
      routine_weeks: [1, 'last'],
    });

    expect(read()).toBe([
      '---',
      'taskId: tc-task-1',
      'reminder_time: \'09:15\'',
      'routine_start: \'2026-03-02\'',
      'routine_type: weekly',
      'routine_week: last',
      'routine_interval: 2',
      'isRoutine: true',
      'routine_weekdays:',
      '  - 1',
      '  - 3',
      'routine_weeks:',
      '  - 1',
      '  - last',
      '---',
      '',
    ].join('\n'));
  });

  it('removes a key with undefined, a block sequence with its items, and writes nothing when nothing changes', async () => {
    const { fms, vault, read } = setUp(PLUGIN_NOTE);

    await fms.updateFrontmatter(PATH, { tags: undefined, 開始時刻: undefined });
    expect(read()).toBe(PLUGIN_NOTE.replace('開始時刻: 10:30\n', '').replace('tags:\n  - task\n', ''));

    vault.writeFile.mockClear();
    // Already holding the value as written (an unquoted date, a quoted one), or already absent.
    await fms.updateFrontmatter(PATH, { target_date: '2026-02-26', routine_start: '2026-01-05', reminder_time: undefined });
    expect(vault.writeFile).not.toHaveBeenCalled();
  });

  it('keeps CRLF line ends, and a sequence it writes takes them too', async () => {
    const { fms, read } = setUp('---\r\ntaskId: tc-task-1\r\n---\r\nbody\r\n');

    await fms.updateFrontmatter(PATH, { weekdays: [0, 6] });

    expect(read()).toBe('---\r\ntaskId: tc-task-1\r\nweekdays:\r\n  - 0\r\n  - 6\r\n---\r\nbody\r\n');
  });

  it('puts a frontmatter block in front of a note that has none, and leaves it alone when there is nothing to add', async () => {
    const { fms, vault, read } = setUp('# plain\n');

    await fms.updateFrontmatter(PATH, { reminder_time: undefined });
    expect(vault.writeFile).not.toHaveBeenCalled();

    await fms.updateFrontmatter(PATH, { target_date: '2026-03-01' });
    expect(read()).toBe('---\ntarget_date: \'2026-03-01\'\n---\n# plain\n');
  });

  it('hands back an undo that restores the note byte for byte, and refuses to touch a note changed since', async () => {
    const { fms, vault, read } = setUp(PLUGIN_NOTE);

    const change = await fms.updateFrontmatter(PATH, { target_date: '2026-03-01' });
    await change.undo();
    expect(read()).toBe(PLUGIN_NOTE);

    const again = await fms.updateFrontmatter(PATH, { target_date: '2026-03-01' });
    await vault.writeFile(PATH, 'changed by someone else');
    await expect(again.undo()).rejects.toThrow('the note changed');
    expect(read()).toBe('changed by someone else');
  });

  it('reads a title the plugin keeps as text (a time, a date) as the string written', () => {
    const fms = new FrontmatterService({} as never);
    expect(fms.parseString('---\ntitle: 10:30\n---\n').data.title).toBe('10:30');
    expect(fms.parseString('---\ntitle: 2026-02-26\n---\n').data.title).toBe('2026-02-26');
    expect(fms.parseString('---\ntitle: 42\n---\n').data.title).toBe(42);
  });

  it('refuses, without writing, a key it cannot reach on its own line', async () => {
    const raw = '---\nbase: &b\n  target_date: 2026-02-26\n<<: *b\n---\n';
    const { fms, vault } = setUp(raw);

    await expect(fms.updateFrontmatter(PATH, { target_date: undefined })).rejects.toThrow('nothing was written');
    expect(vault.writeFile).not.toHaveBeenCalled();
  });

  it('createFile writes the frontmatter as tco add always has, and ends the body with a newline', async () => {
    const { fms, read } = setUp();

    await fms.createFile(PATH, {
      target_date: '2026-02-26', taskId: 'tc-task-1', tags: ['task'], scheduled_time: '09:00', estimatedMinutes: 30, project: 'P',
    }, '\n# Name');

    expect(read()).toBe([
      '---',
      'target_date: \'2026-02-26\'',
      'taskId: tc-task-1',
      'tags:',
      '  - task',
      'scheduled_time: \'09:00\'',
      'estimatedMinutes: 30',
      'project: P',
      '---',
      '',
      '# Name',
      '',
    ].join('\n'));
    await expect(fms.createFile(PATH, { taskId: 'tc-task-2' }, 'other')).rejects.toThrow('already exists');
    expect(read()).toContain('taskId: tc-task-1');
  });

  it('createFile puts verbatimLines after the keys as given, and refuses a key in both', async () => {
    const { fms, vault, read } = setUp();

    await expect(fms.createFile(PATH, { taskId: 'tc-task-1', recipe: 'x' }, 'body', ['recipe: "[[y]]"'])).rejects.toThrow('recipe would be written twice');
    expect(vault.createFile).not.toHaveBeenCalled();

    await fms.createFile(PATH, { taskId: 'tc-task-1' }, 'body', ['ai_task: true', 'ai_task_cwd: "a b"']);
    expect(read()).toBe('---\ntaskId: tc-task-1\nai_task: true\nai_task_cwd: "a b"\n---\nbody\n');
  });
});
