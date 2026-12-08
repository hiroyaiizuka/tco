import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Sandbox } from './tco';

const DATE = '2026-02-15';

interface PlannedWrite {
  op: string;
  path: string;
  bytes?: number;
}

describe('tco CLI フォルダ名の単数・複数（LEV-493）', () => {
  let sandbox: Sandbox;

  beforeEach(() => {
    sandbox = new Sandbox();
  });

  afterEach(() => {
    sandbox.dispose();
    expect(existsSync(sandbox.root)).toBe(false);
  });

  function resetToEmptyTaskChute(dataJson: Record<string, unknown> = { locationMode: 'vaultRoot' }): void {
    rmSync(sandbox.path('TaskChute'), { recursive: true, force: true });
    writeFileSync(
      sandbox.path('.obsidian', 'plugins', 'taskchute-plus', 'data.json'),
      JSON.stringify(dataJson, null, 2),
    );
  }

  it('複数形だけの Vault では Tasks に作って読み、Logs/inbox に書き、data.json を書き換えない', () => {
    resetToEmptyTaskChute();
    mkdirSync(sandbox.path('TaskChute', 'Tasks'), { recursive: true });
    mkdirSync(sandbox.path('TaskChute', 'Logs'), { recursive: true });
    const dataPath = sandbox.path('.obsidian', 'plugins', 'taskchute-plus', 'data.json');
    const dataBefore = readFileSync(dataPath, 'utf8');

    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(new Date());
    const month = today.slice(0, 7);

    const added = sandbox.json<{ success: boolean; taskId: string; filePath: string }>('add', 'plural task', '--date', today);
    expect(added.status).toBe(0);
    expect(added.body).toMatchObject({ success: true, filePath: 'TaskChute/Tasks/plural task.md' });
    expect(existsSync(sandbox.path('TaskChute', 'Tasks', 'plural task.md'))).toBe(true);
    expect(existsSync(sandbox.path('TaskChute', 'Task'))).toBe(false);

    const listed = sandbox.json<{ count: number; tasks: Array<{ taskId: string; filePath: string }> }>('list', today);
    expect(listed.status).toBe(0);
    expect(listed.body.count).toBe(1);
    expect(listed.body.tasks[0]).toMatchObject({ taskId: added.body.taskId, filePath: 'TaskChute/Tasks/plural task.md' });

    const started = sandbox.json<{ success: boolean; instanceId: string }>('start', added.body.taskId);
    expect(started.status).toBe(0);
    expect(existsSync(sandbox.path('TaskChute', 'Logs', 'running-task.json'))).toBe(true);
    expect(existsSync(sandbox.path('TaskChute', 'Log'))).toBe(false);

    const stopped = sandbox.json<{ success: boolean; instanceId: string }>('stop', added.body.taskId);
    expect(stopped.status).toBe(0);
    const devices = readdirSync(sandbox.path('TaskChute', 'Logs', 'inbox'));
    expect(devices).toHaveLength(1);
    const inboxFile = sandbox.path('TaskChute', 'Logs', 'inbox', devices[0], `${month}.jsonl`);
    expect(existsSync(inboxFile)).toBe(true);
    const line = JSON.parse(readFileSync(inboxFile, 'utf8').trim()) as { payload: { taskPath: string } };
    expect(line.payload.taskPath).toBe('TaskChute/Tasks/plural task.md');

    const doctor = sandbox.json<{ plugin: { taskFolder: { path: string; exists: boolean }; logDataPath: { path: string; exists: boolean } } }>('doctor');
    expect(doctor.status).toBe(0);
    expect(doctor.body.plugin.taskFolder).toEqual({ path: 'TaskChute/Tasks', exists: true });
    expect(doctor.body.plugin.logDataPath).toEqual({ path: 'TaskChute/Logs', exists: true });

    expect(existsSync(sandbox.path('TaskChute', 'Task'))).toBe(false);
    expect(existsSync(sandbox.path('TaskChute', 'Log'))).toBe(false);
    expect(readFileSync(dataPath, 'utf8')).toBe(dataBefore);
  });

  it('フォルダが無い Vault では書くコマンドが複数形で作る', () => {
    resetToEmptyTaskChute();
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(new Date());

    const added = sandbox.json<{ taskId: string; filePath: string }>('add', 'fresh task', '--date', today);
    expect(added.status).toBe(0);
    expect(added.body.filePath).toBe('TaskChute/Tasks/fresh task.md');
    expect(existsSync(sandbox.path('TaskChute', 'Tasks', 'fresh task.md'))).toBe(true);

    expect(sandbox.json('start', added.body.taskId).status).toBe(0);
    expect(sandbox.json('stop', added.body.taskId).status).toBe(0);

    expect(existsSync(sandbox.path('TaskChute', 'Logs', 'running-task.json'))).toBe(true);
    expect(existsSync(sandbox.path('TaskChute', 'Logs', 'inbox'))).toBe(true);
    expect(existsSync(sandbox.path('TaskChute', 'Task'))).toBe(false);
    expect(existsSync(sandbox.path('TaskChute', 'Log'))).toBe(false);
  });

  it('両方ある Vault：中身のある複数形を使い、folderNames が覚えていればそれを優先し、覚えた方が空ならもう片方を使う', () => {
    const dataPath = sandbox.path('.obsidian', 'plugins', 'taskchute-plus', 'data.json');
    // Fixture vault already has TaskChute/Task with notes; add TaskChute/Tasks with a note too.
    mkdirSync(sandbox.path('TaskChute', 'Tasks'), { recursive: true });
    writeFileSync(
      sandbox.path('TaskChute', 'Tasks', 'plural-existing.md'),
      `---\ntaskId: tc-task-plural-001\ntarget_date: '${DATE}'\ntags:\n  - task\n---\n`,
    );

    // No folderNames: both filled -> plural wins.
    const addBoth = sandbox.json<{ filePath: string }>('add', 'both filled', '--date', DATE);
    expect(addBoth.status).toBe(0);
    expect(addBoth.body.filePath).toBe('TaskChute/Tasks/both filled.md');

    // Remembered folderNames.task = "Task" -> stays Task even though Tasks is filled.
    writeFileSync(dataPath, JSON.stringify({ locationMode: 'vaultRoot', folderNames: { task: 'Task' } }));
    const addRemembered = sandbox.json<{ filePath: string }>('add', 'remembered singular', '--date', DATE);
    expect(addRemembered.status).toBe(0);
    expect(addRemembered.body.filePath).toBe('TaskChute/Task/remembered singular.md');

    // Remembered folderNames.task = "Tasks" is empty while Task has files -> falls back to Task, without editing data.json.
    rmSync(sandbox.path('TaskChute', 'Tasks'), { recursive: true });
    mkdirSync(sandbox.path('TaskChute', 'Tasks'), { recursive: true });
    const rememberedRaw = JSON.stringify({ locationMode: 'vaultRoot', folderNames: { task: 'Tasks' } });
    writeFileSync(dataPath, rememberedRaw);
    const addFallback = sandbox.json<{ filePath: string }>('add', 'fallback singular', '--date', DATE);
    expect(addFallback.status).toBe(0);
    expect(addFallback.body.filePath).toBe('TaskChute/Task/fallback singular.md');
    expect(readFileSync(dataPath, 'utf8')).toBe(rememberedRaw);
  });

  it('--dry-run の plannedWrites も決めたフォルダ名と同じパスを出す', () => {
    resetToEmptyTaskChute();
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(new Date());

    // Empty vault -> plural plannedWrites, nothing created on disk.
    const dryAddEmpty = sandbox.json<{ dryRun: boolean; filePath: string; plannedWrites: PlannedWrite[] }>(
      '--dry-run', 'add', 'planned plural', '--date', today,
    );
    expect(dryAddEmpty.status).toBe(0);
    expect(dryAddEmpty.body.dryRun).toBe(true);
    expect(dryAddEmpty.body.filePath).toBe('TaskChute/Tasks/planned plural.md');
    expect(dryAddEmpty.body.plannedWrites).toEqual([
      expect.objectContaining({ op: 'create', path: join(sandbox.vault, 'TaskChute', 'Tasks', 'planned plural.md') }),
    ]);
    expect(existsSync(sandbox.path('TaskChute'))).toBe(false);

    // Plural vault: add live, then dry-run start -> plannedWrites under TaskChute/Logs.
    const added = sandbox.json<{ taskId: string }>('add', 'planned runner', '--date', today);
    expect(added.status).toBe(0);
    const dryStart = sandbox.json<{ dryRun: boolean; plannedWrites: PlannedWrite[] }>(
      '--dry-run', 'start', added.body.taskId,
    );
    expect(dryStart.status).toBe(0);
    expect(dryStart.body.dryRun).toBe(true);
    expect(dryStart.body.plannedWrites.map(w => w.path)).toEqual([
      join(sandbox.vault, 'TaskChute', 'Logs', 'running-task.json'),
      join(sandbox.vault, 'TaskChute', 'Logs', `${today.slice(0, 7)}-state.json`),
    ]);
    expect(existsSync(sandbox.path('TaskChute', 'Logs'))).toBe(false);
  });
});
