import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PathService, type FolderStateReader } from '../../src/services/PathService';
import { VaultService } from '../../src/services/VaultService';
import { SettingsService } from '../../src/services/SettingsService';
import type { FolderState } from '../../src/services/folderNames';
import type { TaskChuteSettings } from '../../src/types';

function settings(overrides: Partial<TaskChuteSettings> = {}): TaskChuteSettings {
  return { useOrderBasedSort: true, slotKeys: {}, ...overrides };
}

describe('PathService', () => {
  let tempRoot: string;
  let vaultDir: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'tco-pathservice-'));
    vaultDir = join(tempRoot, 'vault');
    await mkdir(join(vaultDir, '.obsidian', 'plugins', 'taskchute-plus'), { recursive: true });
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  async function writeVaultFile(relPath: string, content = ''): Promise<void> {
    const abs = join(vaultDir, relPath);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, content, 'utf-8');
  }

  async function makeDir(relPath: string): Promise<void> {
    await mkdir(join(vaultDir, relPath), { recursive: true });
  }

  function createPathService(overrides: Partial<TaskChuteSettings> = {}): PathService {
    return new PathService(settings(overrides), new VaultService(vaultDir));
  }

  it('defaults to plural folders when neither spelling exists', () => {
    const ps = createPathService();
    expect(ps.getTaskFolderPath()).toBe('TaskChute/Tasks');
    expect(ps.getLogDataPath()).toBe('TaskChute/Logs');
    expect(ps.getReviewDataPath()).toBe('TaskChute/Reviews');
    expect(ps.getProjectFolderPath()).toBe('TaskChute/Projects');
    expect(ps.getGroupFolderPath('goal')).toBe('TaskChute/Goals');
    expect(ps.getGoalFolderPath()).toBeNull();
    expect(ps.getRecipeFolderPath()).toBe('TaskChute/Recipes');
    expect(ps.getAiLogsPath()).toBe('TaskChute/AI/Logs');
  });

  it('keeps singular folders on an older vault', async () => {
    await writeVaultFile('TaskChute/Task/a.md', '# a');
    await makeDir('TaskChute/Log');
    await makeDir('TaskChute/Review');
    await makeDir('TaskChute/Project');
    await makeDir('TaskChute/Goal');

    const ps = createPathService();
    expect(ps.getTaskFolderPath()).toBe('TaskChute/Task');
    expect(ps.getLogDataPath()).toBe('TaskChute/Log');
    expect(ps.getReviewDataPath()).toBe('TaskChute/Review');
    expect(ps.getProjectFolderPath()).toBe('TaskChute/Project');
    expect(ps.getGroupFolderPath('goal')).toBe('TaskChute/Goal');
  });

  it('uses plural when both exist and plural has files', async () => {
    await writeVaultFile('TaskChute/Task/old.md', '# old');
    await writeVaultFile('TaskChute/Tasks/new.md', '# new');

    const ps = createPathService();
    expect(ps.getTaskFolderPath()).toBe('TaskChute/Tasks');
  });

  it('uses singular when both exist and only singular has files (ignoring dotfiles like .DS_Store)', async () => {
    await writeVaultFile('TaskChute/Task/old.md', '# old');
    await writeVaultFile('TaskChute/Tasks/.DS_Store', 'finder');

    const ps = createPathService();
    expect(ps.getTaskFolderPath()).toBe('TaskChute/Task');
  });

  it('honors remembered folderNames unless remembered is empty while the other has files', async () => {
    await writeVaultFile('TaskChute/Task/old.md', '# old');
    await writeVaultFile('TaskChute/Tasks/new.md', '# new');
    expect(createPathService({ folderNames: { task: 'Task' } }).getTaskFolderPath()).toBe('TaskChute/Task');

    // Now clear Task and keep Tasks filled: remembered "Task" gives way to "Tasks".
    await rm(join(vaultDir, 'TaskChute/Task/old.md'));
    expect(createPathService({ folderNames: { task: 'Task' } }).getTaskFolderPath()).toBe('TaskChute/Tasks');
  });

  it('never writes folderNames back to data.json', async () => {
    await writeVaultFile('TaskChute/Task/old.md', '# old');
    const dataJsonPath = '.obsidian/plugins/taskchute-plus/data.json';
    const raw = JSON.stringify({ locationMode: 'vaultRoot' });
    await writeVaultFile(dataJsonPath, raw);

    const vault = new VaultService(vaultDir);
    const settingsService = new SettingsService(vault);
    const loaded = await settingsService.loadSettings();
    const ps = new PathService(loaded, vault);

    expect(ps.getTaskFolderPath()).toBe('TaskChute/Task');
    expect(ps.getLogDataPath()).toBe('TaskChute/Logs');
    expect(await readFile(join(vaultDir, dataJsonPath), 'utf-8')).toBe(raw);
    expect(loaded.folderNames).toBeUndefined();
  });

  it('resolves folders under specifiedFolder when locationMode is specifiedFolder', async () => {
    await writeVaultFile('Work/Chute/TaskChute/Task/a.md', '# a');
    await makeDir('Work/Chute/TaskChute/Logs');

    const ps = createPathService({ locationMode: 'specifiedFolder', specifiedFolder: '/Work/Chute/' });
    expect(ps.getTaskFolderPath()).toBe('Work/Chute/TaskChute/Task');
    expect(ps.getLogDataPath()).toBe('Work/Chute/TaskChute/Logs');
    expect(ps.getReviewDataPath()).toBe('Work/Chute/TaskChute/Reviews');
    expect(ps.getProjectFolderPath()).toBe('Work/Chute/TaskChute/Projects');
    expect(ps.getRecipeFolderPath()).toBe('Work/Chute/TaskChute/Recipes');
    expect(ps.getAiLogsPath()).toBe('Work/Chute/TaskChute/AI/Logs');
  });

  it('uses projectsFolder when set, and falls back to project kind otherwise', async () => {
    await makeDir('TaskChute/Project');

    expect(createPathService({ projectsFolder: 'My Projects/' }).getProjectFolderPath()).toBe('My Projects');
    expect(createPathService({ projectsFolder: 'My Projects/' }).getChosenProjectFolderPath()).toBe('My Projects');
    expect(createPathService({ projectsFolder: '' }).getProjectFolderPath()).toBe('TaskChute/Project');
    expect(createPathService({ projectsFolder: '   ' }).getProjectFolderPath()).toBe('TaskChute/Project');
    expect(createPathService({ projectsFolder: null }).getChosenProjectFolderPath()).toBeNull();
  });

  it('returns only goalsFolder for getGoalFolderPath (null when unset, even if TaskChute/Goals exists)', async () => {
    await writeVaultFile('TaskChute/Goals/g.md', '# g');

    expect(createPathService().getGoalFolderPath()).toBeNull();
    expect(createPathService({ goalsFolder: '' }).getGoalFolderPath()).toBeNull();
    expect(createPathService({ goalsFolder: '   ' }).getGoalFolderPath()).toBeNull();
    expect(createPathService({ goalsFolder: null }).getGoalFolderPath()).toBeNull();
    expect(createPathService({ goalsFolder: '/My/Goals/' }).getGoalFolderPath()).toBe('My/Goals');
  });

  it('decides each folder kind only once per PathService instance so reads and writes agree', () => {
    const states = new Map<string, FolderState>();
    const getFolderState = jest.fn((dir: string): FolderState => states.get(dir) ?? { exists: false, filled: false });
    const reader: FolderStateReader = { getFolderState };
    const ps = new PathService(settings(), reader);

    // First call: neither exists -> decides Tasks.
    expect(ps.getTaskFolderPath()).toBe('TaskChute/Tasks');
    const callsAfterFirst = getFolderState.mock.calls.length;

    // Even if Task suddenly appears with a file mid-command, the cached decision holds.
    states.set('TaskChute/Task', { exists: true, filled: true });
    expect(ps.getTaskFolderPath()).toBe('TaskChute/Tasks');
    expect(getFolderState).toHaveBeenCalledTimes(callsAfterFirst);

    // Other kinds are decided independently, also once each.
    states.set('TaskChute/Log', { exists: true, filled: true });
    expect(ps.getLogDataPath()).toBe('TaskChute/Log');
    const callsAfterLog = getFolderState.mock.calls.length;
    states.set('TaskChute/Logs', { exists: true, filled: true });
    expect(ps.getLogDataPath()).toBe('TaskChute/Log');
    expect(getFolderState).toHaveBeenCalledTimes(callsAfterLog);
  });

  it('ignores regular files that share a folder name', async () => {
    await writeVaultFile('TaskChute/Tasks', 'not a folder');
    await makeDir('TaskChute/Task');

    expect(createPathService().getTaskFolderPath()).toBe('TaskChute/Task');
  });
});
