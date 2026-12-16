import { TaskEditService, type EditRequest } from '../../src/services/TaskEditService';

const TASK_ID = 'tc-task-edit-001';
const PATH = 'TaskChute/Task/edit.md';

// As the plugin writes a note (Obsidian's processFrontMatter): unquoted dates and times,
// keys tco add never writes, a legacy 開始時刻 and a project_path.
const PLUGIN_NOTE = [
  '---',
  'target_date: 2026-02-26',
  `taskId: ${TASK_ID}`,
  '開始時刻: 10:30',
  'tags:',
  '  - task',
  '  - 仕事',
  'routine_start: 2026-01-01',
  'reminder_time: 10:25',
  'project: "[[Old]]"',
  'project_path: Projects/Old.md',
  'aliases: [a, b]',
  '---',
  '',
  '# Edit me',
  'line 2',
  'line 3',
  'line 4',
  '',
].join('\n');

function setUp(raw: string) {
  const files = new Map([[PATH, raw]]);
  const vault = {
    writeFile: jest.fn(async (path: string, content: string) => {
      files.set(path, content);
    }),
    // Writes nothing over the same text, as the real one.
    writeFileIfUnchanged: async (path: string, content: string, read: { content: string }): Promise<void> => {
      if (content !== read.content) await vault.writeFile(path, content);
    },
  };
  const mutation = { findTaskByTaskId: jest.fn(async (id: string) => (id === TASK_ID ? { filePath: PATH, frontmatter: {}, read: { content: files.get(PATH)!, mtimeMs: 1, sha256: '' } } : null)) };
  const service = new TaskEditService(vault as never, mutation as never, { listAll: jest.fn(async () => []) } as never, {} as never);
  return { service, vault, read: () => files.get(PATH)! };
}

function frontmatterLines(raw: string): string[] {
  return raw.split('\n---\n')[0].split('\n').slice(1);
}

describe('TaskEditService.edit', () => {
  it('writes title, scheduled_time, estimatedMinutes and project, leaving every other line as written', async () => {
    const { service, read } = setUp(PLUGIN_NOTE);
    const request: EditRequest = { title: '新しい名前', scheduledTime: '09:05', estimatedMinutes: 25, project: 'New' };

    const result = await service.edit(TASK_ID, request);

    expect(read()).toBe([
      '---',
      'target_date: 2026-02-26',
      `taskId: ${TASK_ID}`,
      'tags:',
      '  - task',
      '  - 仕事',
      'routine_start: 2026-01-01',
      'reminder_time: 10:25',
      'project: New',
      'aliases: [a, b]',
      'title: 新しい名前',
      'scheduled_time: \'09:05\'',
      'estimatedMinutes: 25',
      '---',
      '',
      '# Edit me',
      'line 2',
      'line 3',
      'line 4',
      '',
    ].join('\n'));
    expect(result.changed).toEqual(['title', 'scheduled_time', '開始時刻', 'estimatedMinutes', 'project', 'project_path']);
    expect(result.before).toEqual({
      title: null, scheduledTime: '10:30', estimatedMinutes: null, project: '[[Old]]', goal: null, parentTask: null, actions: [], bodyLength: 32, bodyHead: ['# Edit me', 'line 2', 'line 3'], promptLength: 0,
    });
    expect(result.after).toEqual({ ...result.before, title: '新しい名前', scheduledTime: '09:05', estimatedMinutes: 25, project: 'New' });
  });

  it('clears scheduled_time with the legacy 開始時刻 but keeps reminder_time, as the plugin\'s ScheduledTimeModal', async () => {
    const { service, read } = setUp(PLUGIN_NOTE);

    const result = await service.edit(TASK_ID, { scheduledTime: null });

    expect(frontmatterLines(read())).toEqual(frontmatterLines(PLUGIN_NOTE).filter(line => line !== '開始時刻: 10:30'));
    expect(read()).toContain('reminder_time: 10:25');
    expect(result.changed).toEqual(['開始時刻']);
    expect(result.after.scheduledTime).toBeNull();
  });

  it('clears estimatedMinutes, and project together with project_path', async () => {
    const { service, read } = setUp(`${PLUGIN_NOTE.replace('aliases: [a, b]', 'aliases: [a, b]\nestimatedMinutes: 30')}`);

    const result = await service.edit(TASK_ID, { estimatedMinutes: null, project: null });

    expect(read()).not.toMatch(/estimatedMinutes|project/);
    expect(read()).toContain('aliases: [a, b]\n---\n');
    expect(result.changed).toEqual(['estimatedMinutes', 'project', 'project_path']);
    expect(result.after).toMatchObject({ estimatedMinutes: null, project: null });
  });

  it('keeps the project line of a note already on the project, [[name]] included, and still drops project_path', async () => {
    const { service, vault, read } = setUp(PLUGIN_NOTE.replace('project_path: Projects/Old.md\n', ''));

    expect(await service.edit(TASK_ID, { project: 'Old' })).toMatchObject({ changed: [] });
    expect(vault.writeFile).not.toHaveBeenCalled();

    const stale = setUp(PLUGIN_NOTE);
    expect(await stale.service.edit(TASK_ID, { project: 'Old' })).toMatchObject({ changed: ['project_path'] });
    expect(stale.read()).toContain('project: "[[Old]]"\naliases');
    expect(read()).toContain('project: "[[Old]]"');
  });

  it('replaces the whole body and leaves the frontmatter byte for byte', async () => {
    const { service, read } = setUp(PLUGIN_NOTE);

    const result = await service.edit(TASK_ID, { body: '新しい本文\n' });

    expect(read()).toBe(`${PLUGIN_NOTE.split('\n---\n')[0]}\n---\n新しい本文\n`);
    expect(result.changed).toEqual(['body']);
    expect(result.before).toMatchObject({ bodyLength: 32, bodyHead: ['# Edit me', 'line 2', 'line 3'] });
    expect(result.after).toMatchObject({ bodyLength: 6, bodyHead: ['新しい本文'] });
  });

  it('writes nothing when every field already holds the value', async () => {
    const { service, vault } = setUp(PLUGIN_NOTE.replace('開始時刻: 10:30', 'scheduled_time: 10:30\ntitle: Same'));

    const result = await service.edit(TASK_ID, { title: 'Same', scheduledTime: '10:30', estimatedMinutes: null, body: '\n# Edit me\nline 2\nline 3\nline 4\n' });

    expect(vault.writeFile).not.toHaveBeenCalled();
    expect(result.changed).toEqual([]);
    expect(result.after).toEqual(result.before);
  });

  it('writes a new body in the note\'s line ends and counts it as tco show returns it', async () => {
    const { service, read } = setUp('---\r\ntaskId: tc-task-edit-001\r\ntags: [task]\r\n---\r\n# A\r\n\r\n\r\n');

    const result = await service.edit(TASK_ID, { body: 'x\ny\n' });

    expect(read()).toBe('---\r\ntaskId: tc-task-edit-001\r\ntags: [task]\r\n---\r\nx\r\ny\r\n');
    expect(result.before).toMatchObject({ bodyLength: 4, bodyHead: ['# A'] });
    expect(result.after).toMatchObject({ bodyLength: 4, bodyHead: ['x', 'y'] });
  });

  it('puts the body on its own line when the note ended at the closing "---"', async () => {
    const { service, read } = setUp('---\ntaskId: tc-task-edit-001\ntags: [task]\n---');

    await service.edit(TASK_ID, { body: 'hello\n' });

    expect(read()).toBe('---\ntaskId: tc-task-edit-001\ntags: [task]\n---\nhello\n');
  });

  it('refuses an edit after which the plugin would no longer list the note as a task', async () => {
    const legacy = '---\ntaskId: tc-task-edit-001\nestimatedMinutes: 30\n---\n\nbody #task\n';
    const { service, vault } = setUp(legacy);

    await expect(service.edit(TASK_ID, { estimatedMinutes: null, body: 'plain\n' })).rejects.toThrow('no longer treat the note as a task');
    expect(vault.writeFile).not.toHaveBeenCalled();
    // Either marker left is enough.
    await service.edit(TASK_ID, { estimatedMinutes: null });
    expect(vault.writeFile).toHaveBeenCalledTimes(1);
  });

  it('refuses rather than writes when the line edit would touch another key', async () => {
    // A key the line reader does not recognise ("? title" explicit key) hides the real title line.
    const odd = '---\ntaskId: tc-task-edit-001\ntags: [task]\n? title\n: Old\n---\n';
    const { service, vault } = setUp(odd);

    await expect(service.edit(TASK_ID, { title: 'New' })).rejects.toThrow('nothing was written');
    expect(vault.writeFile).not.toHaveBeenCalled();
  });

  it('refuses a field it cannot reach on its own line, instead of reporting a change it did not make', async () => {
    // project comes in through a merge key: there is no `project:` line to remove.
    const merged = '---\ntaskId: tc-task-edit-001\ntags: [task]\ndefaults: &d {project: Old}\n<<: *d\n---\n';
    const { service, vault } = setUp(merged);

    await expect(service.edit(TASK_ID, { project: null })).rejects.toThrow('nothing was written');
    expect(vault.writeFile).not.toHaveBeenCalled();
  });

  it('fails for an unknown taskId', async () => {
    const { service } = setUp(PLUGIN_NOTE);

    await expect(service.edit('tc-task-missing', { title: 'X' })).rejects.toThrow('Task not found: tc-task-missing');
  });
});
