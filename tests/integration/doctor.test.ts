import { readFileSync } from 'node:fs';
import { chmod, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { doctorCommand } from '../../src/commands/doctor';
import { findSkill } from '../../src/services/skills';
import { ExecutionSandbox, LOG, at } from './execution-sandbox';
import { itUnlessRoot, itWithPosixPermissions } from '../permissions';

const VERSION = (JSON.parse(readFileSync(resolve(__dirname, '../../package.json'), 'utf-8')) as { version: string }).version;
const NOW = at('2026-02-10', '09:00:00');
const DEVICE = 'tc-dev-tco-doctor';
const KEEP_TCORC = 'It may hold the deviceId of tco\'s inbox: fix it rather than removing it or running tco init. ' +
  'The deviceId is the name of its tc-dev-tco-... folder under inbox/ in the vault\'s TaskChute log folder.';

interface Check {
  id: string;
  ok: boolean;
  message: string;
}

describe('tco doctor', () => {
  const sandbox = new ExecutionSandbox();
  const savedVaultEnv = process.env.TCO_VAULT_PATH;

  beforeEach(async () => {
    await sandbox.setUp();
    delete process.env.TCO_VAULT_PATH;
  });

  afterEach(async () => {
    delete process.env.TCO_READONLY;
    process.env.TCO_VAULT_PATH = savedVaultEnv;
    await chmod(sandbox.path(LOG), 0o755).catch(() => undefined);
    await sandbox.tearDown();
  });

  /** `null` runs without --vault. */
  async function doctor(
    vault: string | null = sandbox.vault,
    skillFile?: string,
  ): Promise<{ exitCode: number | undefined; body: Record<string, unknown> }> {
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);
    log.mockClear();
    exit.mockClear();
    await doctorCommand({ json: true, vault: vault ?? undefined, skillFile }, NOW);
    return {
      exitCode: (exit.mock.calls[0] as [number] | undefined)?.[0],
      body: JSON.parse(log.mock.calls.at(-1)?.[0] as string) as Record<string, unknown>,
    };
  }

  function checks(body: Record<string, unknown>): Record<string, boolean> {
    return Object.fromEntries((body.checks as Check[]).map(c => [c.id, c.ok]));
  }

  it('reports the fixture vault, its plugin folders and log files, with every check ok', async () => {
    await sandbox.writeJson('.obsidian/plugins/taskchute-plus/manifest.json', { id: 'taskchute-plus', version: '3.0.9' });

    const { exitCode, body } = await doctor();

    expect(exitCode).toBeUndefined();
    expect(body).toEqual({
      success: true,
      vault: { path: sandbox.vault, source: '--vault', configPath: join(sandbox.home, '.tcorc') },
      plugin: {
        installed: true,
        version: '3.0.9',
        locationMode: 'vaultRoot',
        specifiedFolder: null,
        taskFolder: { path: 'TaskChute/Task', exists: true },
        logDataPath: { path: LOG, exists: true },
      },
      device: { deviceId: null, inbox: null },
      log: {
        month: '2026-02',
        stateJson: { path: `${LOG}/2026-02-state.json`, exists: true },
        tasksJson: { path: `${LOG}/2026-02-tasks.json`, exists: false },
        runningTaskJson: { path: `${LOG}/running-task.json`, exists: false },
        runningRecords: 0,
        processedCursor: null,
        unfoldedLines: null,
      },
      checks: [
        { id: 'vault-exists', ok: true, message: `${sandbox.vault} (from --vault)` },
        { id: 'obsidian-vault', ok: true, message: '.obsidian found' },
        {
          id: 'paths-inside-vault',
          ok: true,
          message: 'The plugin settings, the task and log folders and the log files resolve inside the vault',
        },
        { id: 'plugin-installed', ok: true, message: 'TaskChute plugin 3.0.9 at .obsidian/plugins/taskchute-plus' },
        { id: 'plugin-settings', ok: true, message: '.obsidian/plugins/taskchute-plus/data.json parses' },
        { id: 'task-folder', ok: true, message: 'TaskChute/Task found' },
        { id: 'frontmatter-dates', ok: true, message: 'No note has target_date/routine_start/routine_end as a date-time' },
        { id: 'log-writable', ok: true, message: `${LOG} is writable` },
        { id: 'running-task-json', ok: true, message: `${LOG}/running-task.json not present (no timer running)` },
        { id: 'state-json', ok: true, message: `${LOG}/2026-02-state.json parses` },
        { id: 'tasks-json', ok: true, message: `${LOG}/2026-02-tasks.json not present yet` },
        {
          id: 'device-id',
          ok: true,
          message: `No deviceId in ${join(sandbox.home, '.tcorc')} yet; the first start/stop/comment/reset creates one`,
        },
        { id: 'readonly', ok: true, message: 'TCO_READONLY is not set: write commands write' },
        {
          id: 'ai-setting',
          ok: true,
          message: 'aiTaskEnabled is not set in .obsidian/plugins/taskchute-plus/data.json (the plugin\'s default is off). ' +
            'AI tasks run only in the plugin, with its Pro AI setting on; tco never starts them',
        },
        { id: 'ai-logs', ok: true, message: 'TaskChute/AI/Logs not present (the plugin creates it on the first AI run)' },
        {
          id: 'ai-tasks',
          ok: true,
          message: '0 AI task note(s): 0 linked to a task by obsidian_sync, 0 with a scheduled_time and no link ' +
            '(the plugin\'s automatic run may start these)',
        },
        { id: 'ai-prompt-markers', ok: true, message: 'No AI task note has incomplete prompt markers' },
        { id: 'ai-host', ok: true, message: 'No AI task note lacks a known ai_task_host (claude, codex, cursor, antigravity)' },
        { id: 'goals', ok: true, message: 'goalFeatureEnabled is off; goalsFolder is not set' },
      ],
      tco: { version: VERSION, node: process.version, readonly: false },
    });
  });

  it('writes nothing, and issues no device id', async () => {
    await sandbox.writeJson(`${LOG}/running-task.json`, []);
    const before = await sandbox.files();

    await doctor();

    expect(await sandbox.files()).toEqual(before);
    expect(sandbox.exists('../home/.tcorc')).toBe(false);
  });

  it('counts this device\'s inbox lines and the ones the plugin has not folded yet', async () => {
    await sandbox.writeTcorc({ deviceId: DEVICE });
    await sandbox.write(`${LOG}/inbox/${DEVICE}/2026-02.jsonl`, '{"op":"upsert"}\n{"op":"upsert"}\nnot json\n{"op":"delete"}\n');
    await sandbox.writeJson(`${LOG}/2026-02-tasks.json`, { taskExecutions: {}, meta: { processedCursor: { [DEVICE]: 2 } } });
    await sandbox.writeJson(`${LOG}/running-task.json`, [{ date: '2026-02-10', taskTitle: 't', taskPath: 'p', startTime: 's' }, { junk: true }]);

    const { body } = await doctor();

    expect(body.device).toEqual({
      deviceId: DEVICE,
      inbox: { path: `${LOG}/inbox/${DEVICE}`, exists: true, monthFile: `${LOG}/inbox/${DEVICE}/2026-02.jsonl`, lines: 3 },
    });
    expect(body.log).toEqual(expect.objectContaining({ runningRecords: 1, processedCursor: 2, unfoldedLines: 1 }));
    expect(checks(body)).toEqual(expect.objectContaining({ 'device-id': true, 'inbox': true }));
  });

  it('flags this device\'s inbox whose last line is cut short, as tco list does (LEV-626)', async () => {
    const cut = '{"op":"ups';
    await sandbox.writeTcorc({ deviceId: DEVICE });
    await sandbox.write(`${LOG}/inbox/${DEVICE}/2026-02.jsonl`, `{"op":"upsert"}\n${cut}`);
    const reason = ((): string => {
      try {
        JSON.parse(cut);
        return 'parsed';
      } catch (err) {
        return (err as Error).message;
      }
    })();

    const { body } = await doctor();

    expect(body.device).toEqual({ deviceId: DEVICE, inbox: null });
    expect((body.checks as Check[]).find(c => c.id === 'inbox')).toEqual({
      id: 'inbox', ok: false,
      message: `Execution log inbox cannot be read: ${LOG}/inbox/${DEVICE}/2026-02.jsonl (the last line is cut short or broken: ${reason})`,
    });
  });

  it('flags a missing plugin, and still exits 0', async () => {
    await rm(sandbox.path('.obsidian/plugins'), { recursive: true });

    const { exitCode, body } = await doctor();

    expect(exitCode).toBeUndefined();
    expect(body.success).toBe(true);
    expect(checks(body)['plugin-installed']).toBe(false);
    expect(body.plugin).toEqual(expect.objectContaining({ installed: false, version: null }));
  });

  itWithPosixPermissions('flags a log folder tco cannot write to', async () => {
    await chmod(sandbox.path(LOG), 0o555);

    const { exitCode, body } = await doctor();

    expect(exitCode).toBeUndefined();
    expect((body.checks as Check[]).find(c => c.id === 'log-writable')).toEqual({
      id: 'log-writable', ok: false, message: `Cannot write ${LOG}/running-task.json, ${LOG}/2026-02-state.json, ${LOG}/inbox/<new deviceId>/2026-02.jsonl`,
    });
  });

  itUnlessRoot('flags this device\'s inbox file tco cannot write to', async () => {
    await sandbox.writeTcorc({ deviceId: DEVICE });
    const inboxFile = `${LOG}/inbox/${DEVICE}/2026-02.jsonl`;
    await sandbox.write(inboxFile, '');
    await chmod(sandbox.path(inboxFile), 0o444);

    const { exitCode, body } = await doctor();

    expect(exitCode).toBeUndefined();
    expect((body.checks as Check[]).filter(c => !c.ok)).toEqual([
      { id: 'log-writable', ok: false, message: `Cannot write ${inboxFile}` },
    ]);
  });

  itWithPosixPermissions('flags this device\'s inbox file and a task folder tco cannot write to', async () => {
    await sandbox.writeTcorc({ deviceId: DEVICE });
    const inboxFile = `${LOG}/inbox/${DEVICE}/2026-02.jsonl`;
    await sandbox.write(inboxFile, '');
    await chmod(sandbox.path(inboxFile), 0o444);
    await chmod(sandbox.path('TaskChute/Task'), 0o555);
    try {
      const { exitCode, body } = await doctor();

      expect(exitCode).toBeUndefined();
      expect((body.checks as Check[]).filter(c => !c.ok)).toEqual([
        { id: 'task-folder', ok: false, message: 'TaskChute/Task is not writable; tco add and the like fail' },
        { id: 'log-writable', ok: false, message: `Cannot write ${inboxFile}` },
      ]);
    } finally {
      await chmod(sandbox.path('TaskChute/Task'), 0o755);
    }
  });

  it('flags a running-task.json, a state.json and a tasks.json that do not parse', async () => {
    await sandbox.write(`${LOG}/running-task.json`, '[{"date":');
    await sandbox.write(`${LOG}/2026-02-state.json`, '{ nope');
    await sandbox.write(`${LOG}/2026-02-tasks.json`, '[]');

    const { exitCode, body } = await doctor();

    expect(exitCode).toBeUndefined();
    expect(checks(body)).toEqual(expect.objectContaining({ 'running-task-json': false, 'state-json': false, 'tasks-json': false }));
    expect((body.log as Record<string, unknown>).runningRecords).toBeNull();
  });

  it('exits 1 when the plugin folders resolve outside the vault, which every command refuses', async () => {
    await sandbox.writeJson('.obsidian/plugins/taskchute-plus/data.json', { locationMode: 'specifiedFolder', specifiedFolder: '../outside' });

    const { exitCode, body } = await doctor();

    expect(exitCode).toBe(1);
    expect(body.success).toBe(false);
    expect(body.error).toContain('Path traversal detected');
    expect(checks(body)['paths-inside-vault']).toBe(false);
    expect(body.plugin).toBeNull();
    expect(body.log).toBeNull();
  });

  it('exits 1 with a report when the plugin folder is a symlink out of the vault', async () => {
    const outside = join(sandbox.workDir, 'plugin-checkout');
    await mkdir(outside);
    await rm(sandbox.path('.obsidian/plugins/taskchute-plus'), { recursive: true });
    await symlink(outside, sandbox.path('.obsidian/plugins/taskchute-plus'));

    const { exitCode, body } = await doctor();

    expect(exitCode).toBe(1);
    expect(checks(body)).toEqual(expect.objectContaining({ 'vault-exists': true, 'obsidian-vault': true, 'paths-inside-vault': false }));
    expect(body.plugin).toBeNull();
  });

  it('exits 1 with a report when a log file is a symlink out of the vault', async () => {
    const outside = join(sandbox.workDir, 'elsewhere.json');
    await writeFile(outside, '[]');
    await symlink(outside, sandbox.path(`${LOG}/running-task.json`));

    const { exitCode, body } = await doctor();

    expect(exitCode).toBe(1);
    expect(checks(body)['paths-inside-vault']).toBe(false);
    expect(body.error).toContain('Path traversal detected');
  });

  it('flags a data.json that does not parse: tco falls back to the default folders', async () => {
    await sandbox.write('.obsidian/plugins/taskchute-plus/data.json', '{ "locationMode": "specifiedF');

    const { exitCode, body } = await doctor();

    expect(exitCode).toBeUndefined();
    expect((body.checks as Check[]).find(c => c.id === 'plugin-settings')).toEqual({
      id: 'plugin-settings',
      ok: false,
      message: expect.stringMatching(/^Failed to parse \.obsidian\/plugins\/taskchute-plus\/data\.json: .*; tco uses the default folders \(TaskChute\/Task, TaskChute\/Log\), which may not be the plugin's$/),
    });
  });

  it('reports an inbox that links out of the vault as a check, once per id', async () => {
    await sandbox.writeTcorc({ deviceId: DEVICE });
    const outside = join(sandbox.workDir, 'synced-inbox');
    await mkdir(outside);
    await mkdir(sandbox.path(`${LOG}/inbox`));
    await symlink(outside, sandbox.path(`${LOG}/inbox/${DEVICE}`));

    const { exitCode, body } = await doctor();

    expect(exitCode).toBeUndefined();
    expect(checks(body).inbox).toBe(false);
    const ids = (body.checks as Check[]).map(c => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('reports an inbox folder that links out of the vault before any deviceId exists', async () => {
    const outside = join(sandbox.workDir, 'synced-inboxes');
    await mkdir(outside);
    await symlink(outside, sandbox.path(`${LOG}/inbox`));

    const { exitCode, body } = await doctor();

    expect(exitCode).toBeUndefined();
    expect((body.checks as Check[]).find(c => c.id === 'inbox')).toEqual({
      id: 'inbox', ok: false, message: expect.stringContaining('Path traversal detected'),
    });
  });

  it('counts the notes whose target_date, routine_start or routine_end is a date-time, reading only', async () => {
    await sandbox.write('TaskChute/Task/dumped.md', '---\ntaskId: tc-task-dumped\ntarget_date: 2026-02-10T00:00:00.000Z\n---\n');
    await sandbox.write('TaskChute/Task/quoted.md', '---\ntaskId: tc-task-quoted\nroutine_start: \'2026-02-01T09:00:00\'\n---\n');
    await sandbox.write('TaskChute/Task/spaced.md', '---\ntaskId: tc-task-spaced\nroutine_end: 2026-03-01 09:00\n---\n');
    await sandbox.write('TaskChute/Task/fine.md', '---\ntaskId: tc-task-fine\ntarget_date: 2026-02-10\n---\n');
    await sandbox.write('TaskChute/Task/broken.md', '---\ntarget_date: [\n---\n');
    const before = await sandbox.files();

    const { exitCode, body } = await doctor();

    expect(exitCode).toBeUndefined();
    expect((body.checks as Check[]).find(c => c.id === 'frontmatter-dates')).toEqual({
      id: 'frontmatter-dates',
      ok: false,
      message: '3 note(s) have target_date/routine_start/routine_end as a date-time (YYYY-MM-DDT... or with a time), not YYYY-MM-DD: ' +
        'TaskChute/Task/dumped.md, TaskChute/Task/quoted.md, TaskChute/Task/spaced.md',
    });
    expect(await sandbox.files()).toEqual(before);
  });

  it('with a broken ~/.tcorc and no --vault, points at the file instead of tco init', async () => {
    await writeFile(join(sandbox.home, '.tcorc'), '{ "deviceId": "tc-dev-tco-x", }');

    const { exitCode, body } = await doctor(null);

    expect(exitCode).toBe(1);
    expect(body.error).toBe(`${join(sandbox.home, '.tcorc')} is not valid JSON. ${KEEP_TCORC} ` +
      'Until then, name the vault with --vault or TCO_VAULT_PATH.');
  });

  it('says a task folder not made yet is fine: tco add makes it (plural when absent)', async () => {
    await rm(sandbox.path('TaskChute/Task'), { recursive: true });

    const { body } = await doctor();

    expect((body.plugin as Record<string, unknown>).taskFolder).toEqual({ path: 'TaskChute/Tasks', exists: false });
    expect((body.checks as Check[]).find(c => c.id === 'task-folder')).toEqual({
      id: 'task-folder', ok: true, message: 'TaskChute/Tasks does not exist yet; tco add creates it',
    });
  });

  it('reports plural taskFolder and logDataPath on a plural vault without writing folderNames to data.json', async () => {
    await rm(sandbox.path('TaskChute'), { recursive: true });
    await sandbox.write('TaskChute/Tasks/new-task.md', '---\ntaskId: tc-task-1\ntarget_date: 2026-02-10\n---\n');
    await sandbox.writeJson('TaskChute/Logs/2026-02-state.json', { days: {}, metadata: { version: '1.0', lastUpdated: 'x' } });
    const before = await sandbox.files();

    const { exitCode, body } = await doctor();

    expect(exitCode).toBeUndefined();
    expect(body.plugin).toEqual(expect.objectContaining({
      taskFolder: { path: 'TaskChute/Tasks', exists: true },
      logDataPath: { path: 'TaskChute/Logs', exists: true },
    }));
    expect(body.log).toEqual(expect.objectContaining({
      stateJson: { path: 'TaskChute/Logs/2026-02-state.json', exists: true },
      tasksJson: { path: 'TaskChute/Logs/2026-02-tasks.json', exists: false },
      runningTaskJson: { path: 'TaskChute/Logs/running-task.json', exists: false },
    }));
    expect(await sandbox.files()).toEqual(before);
  });

  it('respects remembered folderNames in data.json when both folders have files', async () => {
    await sandbox.write('TaskChute/Tasks/new-task.md', '---\ntaskId: tc-task-new\ntarget_date: 2026-02-10\n---\n');
    await sandbox.writeJson('.obsidian/plugins/taskchute-plus/data.json', {
      locationMode: 'vaultRoot',
      folderNames: { task: 'Task', log: 'Log' },
    });

    const { exitCode, body } = await doctor();

    expect(exitCode).toBeUndefined();
    expect(body.plugin).toEqual(expect.objectContaining({
      taskFolder: { path: 'TaskChute/Task', exists: true },
      logDataPath: { path: 'TaskChute/Log', exists: true },
    }));
  });

  it('flags a deviceId of the wrong form', async () => {
    await sandbox.writeTcorc({ deviceId: '../escape' });

    const { body } = await doctor();

    expect((body.checks as Check[]).find(c => c.id === 'device-id')).toEqual({
      id: 'device-id',
      ok: false,
      message: `Invalid deviceId in ${join(sandbox.home, '.tcorc')}: expected letters, digits, "-" or "_" (max 64). ${KEEP_TCORC}`,
    });
    expect((body.device as Record<string, unknown>).deviceId).toBeNull();
  });

  it('says when TCO_READONLY is set, with the value it has', async () => {
    process.env.TCO_READONLY = 'true';

    const { body } = await doctor();

    expect((body.tco as Record<string, unknown>).readonly).toBe(true);
    expect((body.checks as Check[]).find(c => c.id === 'readonly')).toEqual({
      id: 'readonly', ok: true, message: 'TCO_READONLY=true: write commands are refused',
    });

    process.env.TCO_READONLY = '0';
    expect(((await doctor()).body.checks as Check[]).find(c => c.id === 'readonly')?.message)
      .toBe('TCO_READONLY is "0": write commands write');
  });

  it('names where the vault path came from: TCO_VAULT_PATH, then ~/.tcorc', async () => {
    process.env.TCO_VAULT_PATH = sandbox.vault;
    expect((await doctor(null)).body.vault).toEqual(expect.objectContaining({ source: 'TCO_VAULT_PATH' }));

    delete process.env.TCO_VAULT_PATH;
    await sandbox.writeTcorc({ vaultPath: sandbox.vault });
    expect((await doctor(null)).body.vault).toEqual(expect.objectContaining({ source: '~/.tcorc', path: sandbox.vault }));
  });

  it('exits 1 with success:false when no vault is configured, the folder is missing, or it is not an Obsidian vault', async () => {
    const none = await doctor(null);
    const missing = await doctor(join(sandbox.workDir, 'nowhere'));
    const plain = join(sandbox.workDir, 'plain');
    await mkdir(plain);
    const notVault = await doctor(plain);

    expect(none.exitCode).toBe(1);
    expect(none.body).toEqual(expect.objectContaining({ success: false, plugin: null, log: null }));
    expect(checks(none.body)['vault-exists']).toBe(false);
    expect(missing.exitCode).toBe(1);
    expect(missing.body.error).toBe(`Directory does not exist: ${join(sandbox.workDir, 'nowhere')}`);
    expect(notVault.exitCode).toBe(1);
    expect(notVault.body.error).toBe(`Not an Obsidian vault (no .obsidian directory): ${plain}`);
    expect(checks(notVault.body)).toEqual(expect.objectContaining({ 'vault-exists': true, 'obsidian-vault': false }));
  });

  it('prints a table with the checks that are not ok first', async () => {
    await rm(sandbox.path('.obsidian/plugins'), { recursive: true });
    const log = jest.mocked(console.log);
    log.mockClear();

    await doctorCommand({ json: false, vault: sandbox.vault }, NOW);

    const text = log.mock.calls.at(-1)?.[0] as string;
    const rows = text.split('\n').filter(line => /^(ok|NG) /.test(line));
    expect(rows[0]).toMatch(/^NG\s+plugin-installed\s+TaskChute plugin not found/);
    expect(rows.slice(1).every(row => row.startsWith('ok'))).toBe(true);
    expect(text).toContain(`Vault:   ${sandbox.vault} (from --vault)`);
  });

  it('reports goals check across off, unset folder, missing folder, healthy goals, and broken parents', async () => {
    // 1. Feature on, goalsFolder unset -> NG
    await sandbox.writeJson('.obsidian/plugins/taskchute-plus/data.json', {
      goalFeatureEnabled: true,
      goalsFolder: null,
    });
    let res = await doctor();
    expect((res.body.checks as Check[]).find(c => c.id === 'goals')).toEqual({
      id: 'goals',
      ok: false,
      message: 'goalFeatureEnabled is on, but goalsFolder is not set in .obsidian/plugins/taskchute-plus/data.json',
    });

    // 2. Feature on, goalsFolder set but does not exist yet -> ok
    await sandbox.writeJson('.obsidian/plugins/taskchute-plus/data.json', {
      goalFeatureEnabled: true,
      goalsFolder: 'TaskChute/Goals',
    });
    res = await doctor();
    expect((res.body.checks as Check[]).find(c => c.id === 'goals')).toEqual({
      id: 'goals',
      ok: true,
      message: 'goalFeatureEnabled is on; TaskChute/Goals does not exist yet (0 goal(s), 0 missing/invalid parent(s))',
    });

    // 3. Feature on, valid goals -> ok with count
    await sandbox.write('TaskChute/Goals/Goal - Top.md', '---\nstatus: in-progress\n---\n');
    await sandbox.write('TaskChute/Goals/Goal - Child.md', '---\nparent_goal: "[[Goal - Top]]"\n---\n');
    res = await doctor();
    expect((res.body.checks as Check[]).find(c => c.id === 'goals')).toEqual({
      id: 'goals',
      ok: true,
      message: 'goalFeatureEnabled is on; TaskChute/Goals found: 2 goal(s), 0 missing/invalid parent(s)',
    });

    // 4. Missing parent -> NG with broken parent count and path
    await sandbox.write('TaskChute/Goals/Goal - Orphan.md', '---\nparent_goal: "[[No Such Goal]]"\n---\n');
    res = await doctor();
    expect((res.body.checks as Check[]).find(c => c.id === 'goals')).toEqual({
      id: 'goals',
      ok: false,
      message: 'goalFeatureEnabled is on; TaskChute/Goals found: 3 goal(s), 1 missing/invalid parent(s): TaskChute/Goals/Goal - Orphan.md',
    });
  });

  it('automatically checks ~/.claude/skills/tco/SKILL.md when present, and skips when absent', async () => {
    const withoutFile = await doctor();
    expect((withoutFile.body.checks as Check[]).find(c => c.id === 'skill-version')).toBeUndefined();

    const skillDir = join(sandbox.home, '.claude', 'skills', 'tco');
    const skillPath = join(skillDir, 'SKILL.md');
    await mkdir(skillDir, { recursive: true });
    await writeFile(skillPath, `---\nname: tco\n---\n<!-- tco-skill ${VERSION} -->\n`, 'utf-8');

    const okRes = await doctor();
    expect(okRes.exitCode).toBeUndefined();
    expect(okRes.body.success).toBe(true);
    expect((okRes.body.checks as Check[]).find(c => c.id === 'skill-version')).toEqual({
      id: 'skill-version',
      ok: true,
      message: `${skillPath} matches tco ${VERSION}`,
    });

    await writeFile(skillPath, '---\nname: tco\n---\n<!-- tco-skill 0.0.1 -->\n', 'utf-8');
    const staleRes = await doctor();
    expect(staleRes.exitCode).toBeUndefined();
    expect(staleRes.body.success).toBe(true);
    expect((staleRes.body.checks as Check[]).find(c => c.id === 'skill-version')).toEqual({
      id: 'skill-version',
      ok: false,
      message: expect.stringContaining('tco skills get tco'),
    });

    const log = jest.mocked(console.log);
    log.mockClear();
    await doctorCommand({ json: false, vault: sandbox.vault }, NOW);
    const text = log.mock.calls.at(-1)?.[0] as string;
    const rows = text.split('\n').filter(line => /^(ok|NG) /.test(line));
    expect(rows[0]).toMatch(/^NG\s+skill-version\s+/);
  });

  it('checks --skill-file across match, stale, missing marker, missing path, directory, and invalid values', async () => {
    const file = join(sandbox.workDir, 'CLAUDE.md');

    await writeFile(file, `<!-- tco-skill tco ${VERSION} -->\n`, 'utf-8');
    const matchRes = await doctor(sandbox.vault, file);
    expect(matchRes.exitCode).toBeUndefined();
    expect(checks(matchRes.body)['skill-version']).toBe(true);

    await writeFile(file, '<!-- tco-skill tco 0.0.1 -->\n', 'utf-8');
    const staleRes = await doctor(sandbox.vault, file);
    expect(staleRes.exitCode).toBeUndefined();
    expect(staleRes.body.success).toBe(true);
    expect((staleRes.body.checks as Check[]).find(c => c.id === 'skill-version')).toEqual({
      id: 'skill-version',
      ok: false,
      message: expect.stringContaining('0.0.1'),
    });

    await writeFile(file, '# No marker here\n', 'utf-8');
    const noMarkerRes = await doctor(sandbox.vault, file);
    expect(noMarkerRes.exitCode).toBeUndefined();
    expect(checks(noMarkerRes.body)['skill-version']).toBe(false);

    const missingPath = join(sandbox.workDir, 'does-not-exist.md');
    const missingRes = await doctor(sandbox.vault, missingPath);
    expect(missingRes.exitCode).toBeUndefined();
    expect((missingRes.body.checks as Check[]).find(c => c.id === 'skill-version')).toEqual({
      id: 'skill-version',
      ok: false,
      message: expect.stringContaining('not found'),
    });

    const dirRes = await doctor(sandbox.vault, sandbox.workDir);
    expect(dirRes.exitCode).toBeUndefined();
    expect(checks(dirRes.body)['skill-version']).toBe(false);

    const emptyRes = await doctor(sandbox.vault, '');
    expect(emptyRes.exitCode).toBe(1);
    expect(emptyRes.body).toEqual(expect.objectContaining({ success: false, code: 'invalid_argument' }));

    const ctrlRes = await doctor(sandbox.vault, 'bad\x00path');
    expect(ctrlRes.exitCode).toBe(1);
    expect(ctrlRes.body).toEqual(expect.objectContaining({ success: false, code: 'invalid_argument' }));

    // Even when no vault is configured, skill-version still appears in checks.
    const noVaultRes = await doctor(null, file);
    expect(noVaultRes.exitCode).toBe(1);
    expect(checks(noVaultRes.body)).toEqual(expect.objectContaining({ 'vault-exists': false, 'skill-version': false }));
  });

  it('passes for saved `tco skills get tco` output and the repository skills/SKILL.md, writing nothing', async () => {
    const savedGuide = join(sandbox.workDir, 'saved-tco-guide.md');
    await writeFile(savedGuide, `${findSkill('tco')!.body}\n`, 'utf-8');
    const before = await sandbox.files();

    const guideRes = await doctor(sandbox.vault, savedGuide);
    expect(guideRes.exitCode).toBeUndefined();
    expect(checks(guideRes.body)['skill-version']).toBe(true);

    const repoSample = resolve(__dirname, '../../skills/SKILL.md');
    const sampleRes = await doctor(sandbox.vault, repoSample);
    expect(sampleRes.exitCode).toBeUndefined();
    expect(checks(sampleRes.body)['skill-version']).toBe(true);

    expect(await sandbox.files()).toEqual(before);
  });
});
