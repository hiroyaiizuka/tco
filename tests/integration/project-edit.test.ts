import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../../src/cli';
import { projectEditCommand } from '../../src/commands/projectEdit';
import { VaultService, type VaultFileSnapshot } from '../../src/services/VaultService';
import { ExecutionSandbox } from './execution-sandbox';

const SETTINGS = '.obsidian/plugins/taskchute-plus/data.json';
const PROJECTS = 'TaskChute/Projects';
const ROOMS = 'TaskChute/AI/Projects';
const SHIP = 'TaskChute/Goals/Goal - Ship.md';
const GROW = 'TaskChute/Goals/Goal - Grow.md';
const LAUNCH = `${PROJECTS}/Project - Launch.md`;

describe('tco project edit (LEV-471)', () => {
  const box = new ExecutionSandbox();
  let outsideDir = '';

  beforeEach(async () => {
    await box.setUp();
    outsideDir = await mkdtemp(join(tmpdir(), 'tco-pedit-input-'));
  });

  afterEach(async () => {
    delete process.env.TCO_READONLY;
    await rm(outsideDir, { recursive: true, force: true });
    await box.tearDown();
  });

  async function tco(...args: string[]): Promise<{ exitCode: number | undefined; body: Record<string, unknown> }> {
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);
    log.mockClear();
    exit.mockClear();
    await runCli(['node', 'tco', ...args, '--vault', box.vault, '--json']);
    const printed = log.mock.calls.at(-1)?.[0] as string | undefined;
    return { exitCode: (exit.mock.calls[0] as [number] | undefined)?.[0], body: printed ? JSON.parse(printed) as Record<string, unknown> : {} };
  }

  async function settings(value: Record<string, unknown>): Promise<void> {
    await box.writeJson(SETTINGS, { locationMode: 'vaultRoot', ...value });
  }

  async function enableGoals(): Promise<void> {
    await settings({ goalFeatureEnabled: true, goalsFolder: 'TaskChute/Goals' });
    await box.write(SHIP, '---\nstatus: in-progress\n---\n## 目的\n');
    await box.write(GROW, '---\nstatus: todo\n---\n## 目的\n');
    await box.write('TaskChute/Goals/Twins/A/Goal - Twin.md', '---\nstatus: todo\n---\n');
    await box.write('TaskChute/Goals/Twins/B/Goal - Twin.md', '---\nstatus: todo\n---\n');
  }

  it('edits status, goal, and instructions while preserving other frontmatter lines and body byte for byte', async () => {
    await enableGoals();
    await box.write(LAUNCH, [
      '---',
      '# keep this comment',
      'status: todo',
      'start: 2026-12-09',
      'goal_order: 2',
      'custom_owner: "me"',
      `ai_instructions: "[[${ROOMS}/Project - Launch/AGENTS]]"`,
      '---',
      '## ログ',
      '',
      '- 2026-12-09 開始',
      '',
    ].join('\n'));
    await box.write(`${ROOMS}/Project - Launch/AGENTS.md`, '');
    await box.write(`${ROOMS}/Project - Launch/CLAUDE.md`, '@AGENTS.md\n');

    const edited = await tco(
      'project', 'edit', 'Launch',
      '--status', 'in-progress',
      '--goal', 'Ship',
      '--instructions', '  日本語で答える。\r\n\r\n必ず確認する。  ',
    );

    expect(edited.exitCode).toBeUndefined();
    expect(edited.body).toEqual({
      success: true,
      action: 'project-edit',
      changed: true,
      changedFields: ['status', 'goal', 'instructions'],
      project: {
        path: LAUNCH,
        name: 'Launch',
        status: 'in-progress',
        goal: { path: SHIP, name: 'Ship' },
        hasInstructions: true,
        taskCount: 0,
        linkValue: '[[Project - Launch]]',
      },
      instructions: {
        path: `${ROOMS}/Project - Launch/AGENTS.md`,
        body: '日本語で答える。\n\n必ず確認する。',
      },
      room: null,
      warnings: [],
    });
    expect(await box.readText(LAUNCH)).toBe([
      '---',
      '# keep this comment',
      'status: in-progress',
      'start: 2026-12-09',
      'goal_order: 2',
      'custom_owner: "me"',
      `ai_instructions: "[[${ROOMS}/Project - Launch/AGENTS]]"`,
      'goal: "[[Goal - Ship]]"',
      '---',
      '## ログ',
      '',
      '- 2026-12-09 開始',
      '',
    ].join('\n'));
    expect(await box.readText(`${ROOMS}/Project - Launch/AGENTS.md`)).toBe('日本語で答える。\n\n必ず確認する。\n');

    // Second identical run writes nothing and passes even with TCO_READONLY=1.
    const beforeFiles = await box.files();
    process.env.TCO_READONLY = '1';
    const again = await tco(
      'project', 'edit', 'Launch',
      '--status', 'in-progress',
      '--goal', 'Ship',
      '--instructions', '日本語で答える。\n\n必ず確認する。',
    );
    expect(again.exitCode).toBeUndefined();
    expect(again.body).toMatchObject({ success: true, changed: false, changedFields: [], room: null });
    expect(await box.files()).toEqual(beforeFiles);
  });

  it('keeps an existing goal link spelled differently when it already resolves to the same goal, and removes goal on --no-goal', async () => {
    await enableGoals();
    await box.write(LAUNCH, '---\nstatus: todo\ngoal: "[[TaskChute/Goals/Goal - Ship]]"\n---\nBody\n');
    const before = await box.files();

    const same = await tco('project', 'edit', 'Launch', '--goal', 'Ship');
    expect(same.exitCode).toBeUndefined();
    expect(same.body).toMatchObject({ changed: false, changedFields: [] });
    expect(await box.files()).toEqual(before);

    const switched = await tco('project', 'edit', 'Launch', '--goal', 'Grow');
    expect(switched.exitCode).toBeUndefined();
    expect(switched.body).toMatchObject({ changed: true, changedFields: ['goal'], project: { goal: { path: GROW, name: 'Grow' } } });
    expect(await box.readText(LAUNCH)).toBe('---\nstatus: todo\ngoal: "[[Goal - Grow]]"\n---\nBody\n');

    const cleared = await tco('project', 'edit', 'Launch', '--no-goal');
    expect(cleared.exitCode).toBeUndefined();
    expect(cleared.body).toMatchObject({ changed: true, changedFields: ['goal'], project: { goal: null } });
    expect(await box.readText(LAUNCH)).toBe('---\nstatus: todo\n---\nBody\n');

    const clearedAgain = await tco('project', 'edit', 'Launch', '--no-goal');
    expect(clearedAgain.exitCode).toBeUndefined();
    expect(clearedAgain.body).toMatchObject({ changed: false, changedFields: [] });
  });

  it('adds a frontmatter block to a project note without one, and leaves it untouched on --no-goal', async () => {
    await enableGoals();
    await box.write(LAUNCH, '# Plain project\n');

    const noop = await tco('project', 'edit', 'Launch', '--no-goal');
    expect(noop.exitCode).toBeUndefined();
    expect(noop.body).toMatchObject({ changed: false, changedFields: [] });
    expect(await box.readText(LAUNCH)).toBe('# Plain project\n');

    const updated = await tco('project', 'edit', 'Launch', '--status', 'done');
    expect(updated.exitCode).toBeUndefined();
    expect(updated.body).toMatchObject({ changed: true, changedFields: ['status'], project: { status: 'done' } });
    expect(await box.readText(LAUNCH)).toBe('---\nstatus: done\n---\n# Plain project\n');
  });

  it('preserves AGENTS.md frontmatter and BOM when updating and clearing with --instructions ""', async () => {
    await box.write(LAUNCH, `---\nstatus: todo\nai_instructions: "[[${ROOMS}/Project - Launch/AGENTS]]"\n---\n`);
    await box.write(`${ROOMS}/Project - Launch/AGENTS.md`, '\uFEFF---\nowner: me\n---\n\nOld rule.\n');

    const updated = await tco('project', 'edit', 'Launch', '--instructions', 'New rule.');
    expect(updated.exitCode).toBeUndefined();
    expect(updated.body).toMatchObject({
      changed: true,
      changedFields: ['instructions'],
      project: { hasInstructions: true },
      instructions: { path: `${ROOMS}/Project - Launch/AGENTS.md`, body: 'New rule.' },
      room: null,
    });
    expect(await box.readText(`${ROOMS}/Project - Launch/AGENTS.md`)).toBe('\uFEFF---\nowner: me\n---\n\nNew rule.\n');

    const cleared = await tco('project', 'edit', 'Launch', '--instructions', '');
    expect(cleared.exitCode).toBeUndefined();
    expect(cleared.body).toMatchObject({
      changed: true,
      changedFields: ['instructions'],
      project: { hasInstructions: false },
      instructions: null,
      room: null,
    });
    expect(await box.readText(`${ROOMS}/Project - Launch/AGENTS.md`)).toBe('\uFEFF---\nowner: me\n---\n\n');
    expect(await box.readText(LAUNCH)).toContain(`ai_instructions: "[[${ROOMS}/Project - Launch/AGENTS]]"`);
  });

  it('creates a new AI room for a room-less project on non-empty --instructions, and makes nothing on empty ""', async () => {
    await box.write(LAUNCH, '---\nstatus: todo\nstart: 2026-12-09\n---\nBody\n');
    const before = await box.files();

    const empty = await tco('project', 'edit', 'Launch', '--instructions', '   ');
    expect(empty.exitCode).toBeUndefined();
    expect(empty.body).toMatchObject({ changed: false, changedFields: [], instructions: null, room: null });
    expect(await box.files()).toEqual(before);
    expect(box.exists('TaskChute/AI')).toBe(false);

    const created = await tco('project', 'edit', 'Launch', '--instructions', '日本語で書く。');
    expect(created.exitCode).toBeUndefined();
    expect(created.body).toMatchObject({
      changed: true,
      changedFields: ['instructions'],
      project: { hasInstructions: true },
      instructions: { path: `${ROOMS}/Project - Launch/AGENTS.md`, body: '日本語で書く。' },
      room: {
        path: `${ROOMS}/Project - Launch`,
        agents: `${ROOMS}/Project - Launch/AGENTS.md`,
        claude: `${ROOMS}/Project - Launch/CLAUDE.md`,
        memory: `${ROOMS}/Project - Launch/MEMORY.md`,
        sources: `${ROOMS}/Project - Launch/sources`,
      },
    });
    expect(await box.readText(LAUNCH)).toBe(
      `---\nstatus: todo\nstart: 2026-12-09\nai_instructions: "[[${ROOMS}/Project - Launch/AGENTS]]"\n---\nBody\n`,
    );
    expect(await box.readText(`${ROOMS}/Project - Launch/AGENTS.md`)).toBe('日本語で書く。\n');
    expect(await box.readText(`${ROOMS}/Project - Launch/CLAUDE.md`)).toBe('@AGENTS.md\n');
    expect(await box.readText(`${ROOMS}/Project - Launch/MEMORY.md`)).toBe('');
    expect(await readdir(box.path(`${ROOMS}/Project - Launch/sources`))).toEqual([]);
  });

  it('migrates a legacy project-instructions note to an AI room, preserves custom frontmatter, and moves the legacy note to .trash/', async () => {
    const legacy = `${PROJECTS}/Project - Launch の指示.md`;
    await box.write(LAUNCH, '---\nstatus: todo\nai_instructions: "[[Project - Launch の指示]]"\n---\n');
    await box.write(legacy, [
      '---',
      'taskchute_kind: project-instructions',
      'project: "[[Project - Launch]]"',
      'owner: hiroya',
      '---',
      '',
      '旧ルール',
      '',
    ].join('\n'));

    // First verify --dry-run plans room creation, project update, and trash, without writing anything.
    const before = await box.files();
    const dry = await tco('project', 'edit', 'Launch', '--status', 'in-progress', '--instructions', '旧ルール', '--dry-run');
    expect(dry.exitCode).toBeUndefined();
    expect(dry.body).toMatchObject({
      success: true,
      dryRun: true,
      changed: true,
      changedFields: ['status', 'instructions'],
      project: { status: 'in-progress', hasInstructions: true },
      instructions: { path: `${ROOMS}/Project - Launch/AGENTS.md`, body: '旧ルール' },
      room: { path: `${ROOMS}/Project - Launch` },
    });
    expect(dry.body.plannedWrites).toEqual([
      { op: 'mkdir', path: box.path(`${ROOMS}/Project - Launch`) },
      { op: 'create', path: box.path(`${ROOMS}/Project - Launch/AGENTS.md`), bytes: expect.any(Number) },
      { op: 'create', path: box.path(`${ROOMS}/Project - Launch/CLAUDE.md`), bytes: '@AGENTS.md\n'.length },
      { op: 'create', path: box.path(`${ROOMS}/Project - Launch/MEMORY.md`), bytes: 0 },
      { op: 'mkdir', path: box.path(`${ROOMS}/Project - Launch/sources`) },
      { op: 'write', path: box.path(LAUNCH), bytes: expect.any(Number) },
      { op: 'trash', path: box.path(legacy) },
    ]);
    expect(await box.files()).toEqual(before);

    // Real migration: even with the same text, migrating marks instructions changed.
    const migrated = await tco('project', 'edit', 'Launch', '--status', 'in-progress', '--instructions', '旧ルール');
    expect(migrated.exitCode).toBeUndefined();
    expect(migrated.body).toMatchObject({
      changed: true,
      changedFields: ['status', 'instructions'],
      instructions: { path: `${ROOMS}/Project - Launch/AGENTS.md`, body: '旧ルール' },
      room: { path: `${ROOMS}/Project - Launch` },
    });
    expect(box.exists(legacy)).toBe(false);
    expect(box.exists('.trash/Project - Launch の指示.md')).toBe(true);
    expect(await box.readText(`${ROOMS}/Project - Launch/AGENTS.md`)).toBe('---\nowner: hiroya\n---\n\n旧ルール\n');
    expect(await box.readText(LAUNCH)).toBe(
      `---\nstatus: in-progress\nai_instructions: "[[${ROOMS}/Project - Launch/AGENTS]]"\n---\n`,
    );
  });

  it('reads instructions from --instructions-file (regular file and stdin) and re-checks --goal after stdin', async () => {
    await enableGoals();
    await box.write(LAUNCH, '---\nstatus: todo\n---\n');
    const file = join(outsideDir, 'rules.md');
    await writeFile(file, '  ファイルからの指示\r\n2行目  \r\n', 'utf-8');

    const fromFile = await tco('project', 'edit', 'Launch', '--instructions-file', file);
    expect(fromFile.exitCode).toBeUndefined();
    expect(fromFile.body).toMatchObject({
      changed: true,
      changedFields: ['instructions'],
      instructions: { body: 'ファイルからの指示\n2行目' },
    });

    // stdin via projectEditCommand + goal removed while reading stdin -> chooseTaskGoalAgain catches it.
    const services = await box.services();
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);
    log.mockClear();
    exit.mockClear();
    await projectEditCommand(services, 'Launch', { json: true, goal: 'Ship', instructionsFile: '-' }, async () => {
      await rm(box.path(SHIP));
      return 'stdin からの指示\n';
    });
    expect(exit).toHaveBeenCalledWith(1);
    const stdinErr = JSON.parse(String(log.mock.calls.at(-1)?.[0])) as { success: boolean; error: string };
    expect(stdinErr.success).toBe(false);
    expect(stdinErr.error).toContain('changed while stdin was read');
    expect(await box.readText(`${ROOMS}/Project - Launch/AGENTS.md`)).toBe('ファイルからの指示\n2行目\n');
  });

  it('refuses a self-referencing ai_instructions link on --instructions, but still edits --status', async () => {
    await box.write(LAUNCH, '---\nstatus: todo\nai_instructions: "[[Project - Launch]]"\n---\nKeep body\n');
    const before = await box.files();

    const refused = await tco('project', 'edit', 'Launch', '--instructions', 'Overwrite?');
    expect(refused.exitCode).toBe(1);
    expect(refused.body.success).toBe(false);
    expect(refused.body.error).toContain('links to the project note itself');
    expect(await box.files()).toEqual(before);

    const statusOnly = await tco('project', 'edit', 'Launch', '--status', 'done');
    expect(statusOnly.exitCode).toBeUndefined();
    expect(statusOnly.body).toMatchObject({ changed: true, changedFields: ['status'], project: { status: 'done' } });
    expect(await box.readText(LAUNCH)).toContain('Keep body\n');
  });

  it('refuses ai_instructions linking to another project note on --instructions, without overwriting it', async () => {
    const other = `${PROJECTS}/Project - Other.md`;
    await box.write(LAUNCH, '---\nstatus: todo\nai_instructions: "[[Project - Other]]"\n---\n');
    await box.write(other, '---\nstatus: in-progress\n---\n## ログ\n\n大切な記録\n');
    const before = await box.files();

    const refused = await tco('project', 'edit', 'Launch', '--instructions', 'Overwrite other?');
    expect(refused.exitCode).toBe(1);
    expect(refused.body.success).toBe(false);
    expect(refused.body.error).toContain(`links to another project note (${other})`);
    expect(await box.files()).toEqual(before);

    const statusOnly = await tco('project', 'edit', 'Launch', '--status', 'done');
    expect(statusOnly.exitCode).toBeUndefined();
    expect(statusOnly.body).toMatchObject({ changed: true, changedFields: ['status'], project: { status: 'done' } });
    expect(await box.readText(other)).toBe('---\nstatus: in-progress\n---\n## ログ\n\n大切な記録\n');
  });

  it('validates errors and writes nothing on refusal', async () => {
    await enableGoals();
    await box.write(LAUNCH, '---\nstatus: todo\n---\n');
    await box.write(`${PROJECTS}/Sub/Project - Launch.md`, '---\nstatus: todo\n---\n');
    await box.write(`${PROJECTS}/Project - Legacy.md`, '---\ntaskchute_kind: project-instructions\n---\n');
    const emptyFile = join(outsideDir, 'empty.md');
    await writeFile(emptyFile, '   \n\t\n', 'utf-8');
    const nulFile = join(outsideDir, 'nul.md');
    await writeFile(nulFile, 'abc\0def', 'utf-8');
    const before = await box.files();

    // No edit options
    const noOpts = await tco('project', 'edit', LAUNCH);
    expect(noOpts.exitCode).toBe(1);
    expect(noOpts.body.error).toBe('Nothing to edit. Give at least one of --status, --goal/--no-goal, --instructions/--instructions-file.');

    // --goal and --no-goal together
    const bothGoals = await tco('project', 'edit', LAUNCH, '--goal', 'Ship', '--no-goal');
    expect(bothGoals.exitCode).toBe(1);
    expect(bothGoals.body.error).toBe('--goal and --no-goal cannot be used together.');

    // --instructions and --instructions-file together
    const bothInst = await tco('project', 'edit', LAUNCH, '--instructions', 'hi', '--instructions-file', emptyFile);
    expect(bothInst.exitCode).toBe(1);
    expect(bothInst.body.error).toBe('--instructions and --instructions-file cannot be used together.');

    // Blank --instructions-file
    const blankFile = await tco('project', 'edit', LAUNCH, '--instructions-file', emptyFile);
    expect(blankFile.exitCode).toBe(1);
    expect(blankFile.body.error).toContain('use --instructions \'\' to clear the instructions.');

    // NUL byte in --instructions and --instructions-file
    const nulInline = await tco('project', 'edit', LAUNCH, '--instructions', 'a\0b');
    expect(nulInline.exitCode).toBe(1);
    expect(nulInline.body.error).toContain('null bytes');
    const nulFromFile = await tco('project', 'edit', LAUNCH, '--instructions-file', nulFile);
    expect(nulFromFile.exitCode).toBe(1);
    expect(nulFromFile.body.error).toContain('null bytes');

    // Invalid --status
    const badStatus = await tco('project', 'edit', LAUNCH, '--status', 'completed');
    expect(badStatus.exitCode).toBe(1);
    expect(badStatus.body.error).toBe('--status must be one of todo, in-progress, done (got "completed").');

    // Ambiguous project returns candidates
    const ambigProj = await tco('project', 'edit', 'Launch', '--status', 'done');
    expect(ambigProj.exitCode).toBe(1);
    expect(ambigProj.body.candidates).toEqual([
      { path: LAUNCH, name: 'Launch' },
      { path: `${PROJECTS}/Sub/Project - Launch.md`, name: 'Launch' },
    ]);

    // Legacy instructions note is not a project
    const legacyTarget = await tco('project', 'edit', 'Legacy', '--status', 'done');
    expect(legacyTarget.exitCode).toBe(1);
    expect(legacyTarget.body.error).toContain('Project not found');

    // Ambiguous goal returns candidates
    const ambigGoal = await tco('project', 'edit', LAUNCH, '--goal', 'Twin');
    expect(ambigGoal.exitCode).toBe(1);
    expect(ambigGoal.body.candidates).toEqual([
      { path: 'TaskChute/Goals/Twins/A/Goal - Twin.md', name: 'Twin' },
      { path: 'TaskChute/Goals/Twins/B/Goal - Twin.md', name: 'Twin' },
    ]);

    expect(await box.files()).toEqual(before);

    // Goal feature off refuses both --goal and --no-goal
    await settings({ goalFeatureEnabled: false, goalsFolder: 'TaskChute/Goals' });
    const goalOff1 = await tco('project', 'edit', LAUNCH, '--goal', 'Ship');
    const goalOff2 = await tco('project', 'edit', LAUNCH, '--no-goal');
    expect(goalOff1.exitCode).toBe(1);
    expect(goalOff2.exitCode).toBe(1);
    expect(goalOff1.body.error).toBe('Goal feature is off (goalFeatureEnabled is not enabled in plugin settings).');
    expect(goalOff2.body.error).toBe('Goal feature is off (goalFeatureEnabled is not enabled in plugin settings).');
  });

  describe('rollback on partial write failures', () => {
    it('removes the new room if writing the project note fails during create-room', async () => {
      await box.write(LAUNCH, '---\nstatus: todo\n---\n');
      const spy = jest.spyOn(VaultService.prototype, 'writeFileIfUnchanged').mockRejectedValueOnce(new Error('disk full'));

      const failed = await tco('project', 'edit', 'Launch', '--instructions', 'ルール');
      spy.mockRestore();

      expect(failed.exitCode).toBe(1);
      expect(failed.body.error).toContain('disk full');
      expect(failed.body.error).toContain('Nothing this run made is left.');
      expect(box.exists('TaskChute/AI')).toBe(false);
      expect(await box.readText(LAUNCH)).toBe('---\nstatus: todo\n---\n');
    });

    it('restores the project note and removes the new room if moveToTrash fails during legacy migration', async () => {
      const legacy = `${PROJECTS}/Project - Launch の指示.md`;
      const originalNote = '---\nstatus: todo\nai_instructions: "[[Project - Launch の指示]]"\n---\n';
      await box.write(LAUNCH, originalNote);
      await box.write(legacy, '---\ntaskchute_kind: project-instructions\n---\n旧ルール\n');
      const spy = jest.spyOn(VaultService.prototype, 'moveToTrash').mockRejectedValueOnce(new Error('trash denied'));

      const failed = await tco('project', 'edit', 'Launch', '--status', 'done', '--instructions', '新ルール');
      spy.mockRestore();

      expect(failed.exitCode).toBe(1);
      expect(failed.body.error).toContain('trash denied');
      expect(failed.body.error).toContain('Nothing this run made is left.');
      expect(box.exists('TaskChute/AI')).toBe(false);
      expect(box.exists(legacy)).toBe(true);
      expect(await box.readText(LAUNCH)).toBe(originalNote);
    });

    it('restores AGENTS.md if writing the project note fails during update-existing', async () => {
      await box.write(LAUNCH, `---\nstatus: todo\nai_instructions: "[[${ROOMS}/Project - Launch/AGENTS]]"\n---\n`);
      await box.write(`${ROOMS}/Project - Launch/AGENTS.md`, 'Before\n');
      const realWrite = VaultService.prototype.writeFileIfUnchanged;
      const spy = jest.spyOn(VaultService.prototype, 'writeFileIfUnchanged').mockImplementation(async function (this: VaultService, p: string, c: string, expected: VaultFileSnapshot | null) {
        if (p === LAUNCH) throw new Error('project write failed');
        return realWrite.call(this, p, c, expected);
      });

      const failed = await tco('project', 'edit', 'Launch', '--status', 'done', '--instructions', 'After');
      spy.mockRestore();

      expect(failed.exitCode).toBe(1);
      expect(failed.body.error).toContain('project write failed');
      expect(failed.body.error).toContain('was restored.');
      expect(await box.readText(`${ROOMS}/Project - Launch/AGENTS.md`)).toBe('Before\n');
      expect(await box.readText(LAUNCH)).toBe(`---\nstatus: todo\nai_instructions: "[[${ROOMS}/Project - Launch/AGENTS]]"\n---\n`);
    });
  });

  it('reads no memory, so gives none and no memory warning: only project show and context give it (LEV-512)', async () => {
    expect((await tco('project', 'add', 'Launch')).exitCode).toBeUndefined();
    const unreadable = jest.spyOn(VaultService.prototype, 'readRegularFile')
      .mockRejectedValue(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }));
    try {
      const edited = await tco('project', 'edit', 'Launch', '--status', 'in-progress');

      expect(edited.exitCode).toBeUndefined();
      expect(edited.body).toMatchObject({ changed: true, changedFields: ['status'] });
      expect(edited.body).not.toHaveProperty('memory');
      expect(edited.body.warnings).toEqual([]);
      const shown = await tco('project', 'show', 'Launch');
      expect(shown.body.memory).toBeNull();
      expect((shown.body.warnings as Array<{ code: string }>).map(warning => warning.code)).toContain('memory-unreadable');
    } finally {
      unreadable.mockRestore();
    }
  });

  it('prints human-readable summaries for changed and unchanged edits', async () => {
    await enableGoals();
    await box.write(LAUNCH, '---\nstatus: todo\n---\n');

    const edited = await box.text(services => projectEditCommand(services, 'Launch', {
      json: false,
      status: 'in-progress',
      goal: 'Ship',
      instructions: '日本語で答える。',
    }));
    expect(edited.stdout).toContain('Edited project "Launch"');
    expect(edited.stdout).toContain('status, goal, instructions');
    expect(edited.stdout).toContain(`AI room      ${ROOMS}/Project - Launch`);

    const unchanged = await box.text(services => projectEditCommand(services, 'Launch', {
      json: false,
      status: 'in-progress',
    }));
    expect(unchanged.stdout).toBe(`No changes to project "Launch" (${LAUNCH})`);
  });
});
