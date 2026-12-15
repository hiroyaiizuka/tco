import { cp, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { VaultService } from '../../src/services/VaultService';
import { PlannedVaultService } from '../../src/services/PlannedVaultService';
import { WritePlan } from '../../src/utils/writePlan';

/**
 * VaultService methods that never change the disk. Any other method must be
 * overridden by PlannedVaultService, so a write method added to VaultService
 * without a planned twin fails here instead of writing under --dry-run.
 */
const NON_WRITING = new Set([
  'constructor',
  'resolve',
  // resolve for getFolderState and walkFiles, which only read.
  'resolveFolder',
  'getVaultName',
  'toVaultRelative',
  'canWrite',
  'canAppend',
  'getAvailableTrashPath',
  'missingFolders',
  // Lists only the AI run log folders, which no tco command writes into.
  'listFolders',
  // Only checks whether a TaskChute folder exists and has entries, before writes happen.
  'getFolderState',
  // Read-only helpers for `tco show` subtask hierarchy (never touch disk writes).
  'listMarkdownFilesPartial',
  'getFileCreatedMillis',
  // Lists files of any kind for `tco project talk`, which only reads (nothing is planned while it runs).
  'listFiles',
  // Private; the folder walk listMarkdownFiles and listFiles share (it only reads).
  'walkFiles',
  // Compares the real paths of two files already on disk; project edit asks it while planning, before any write.
  'isSameFile',
  // Private; only moveToTrash and restoreFromTrash call it, and both are overridden.
  'moveFile',
]);

describe('PlannedVaultService', () => {
  let workDir: string;
  let vaultPath: string;
  let plan: WritePlan;
  let vault: PlannedVaultService;

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'tco-planned-vault-'));
    vaultPath = join(workDir, 'vault');
    await cp(resolve(__dirname, '../fixtures/vault'), vaultPath, { recursive: true });
    plan = new WritePlan(true);
    vault = new PlannedVaultService(vaultPath, plan);
  });

  afterEach(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  it('overrides every VaultService method that can write', () => {
    const methods = Object.getOwnPropertyNames(VaultService.prototype);
    const overridden = new Set(Object.getOwnPropertyNames(PlannedVaultService.prototype));

    expect(methods.filter(name => !NON_WRITING.has(name) && !overridden.has(name))).toEqual([]);
  });

  it('records each write with its op, absolute path and bytes, and leaves the disk as it was', async () => {
    const before = await readdir(join(vaultPath, 'TaskChute/Log'));

    await vault.writeFile('TaskChute/Log/running-task.json', '[]');
    await vault.appendFile('TaskChute/Log/inbox/dev/2026-12.jsonl', 'é\n');
    expect(await vault.createFile('TaskChute/Log/2026-12-state.json', '{}')).toBe(true);
    expect(await vault.createFile('TaskChute/Log/2026-12-state.json', '{}')).toBe(false);
    await vault.ensureVaultDir('TaskChute/New');
    expect(await vault.moveToTrash('TaskChute/Task/daily-task.md')).toBe('.trash/daily-task.md');
    await vault.deleteFile('TaskChute/Task/routine-task.md');
    await vault.deleteFile('TaskChute/Task/does-not-exist.md');

    expect(plan.writes).toEqual([
      { op: 'write', path: join(vaultPath, 'TaskChute/Log/running-task.json'), bytes: 2 },
      { op: 'append', path: join(vaultPath, 'TaskChute/Log/inbox/dev/2026-12.jsonl'), bytes: 3 },
      { op: 'create', path: join(vaultPath, 'TaskChute/Log/2026-12-state.json'), bytes: 2 },
      { op: 'mkdir', path: join(vaultPath, 'TaskChute/New') },
      { op: 'trash', path: join(vaultPath, 'TaskChute/Task/daily-task.md') },
      { op: 'delete', path: join(vaultPath, 'TaskChute/Task/routine-task.md') },
    ]);
    expect(vault.fileExists('TaskChute/Task/routine-task.md')).toBe(false);
    expect(await readdir(join(vaultPath, 'TaskChute/Log'))).toEqual(before);
    expect(await readdir(vaultPath)).not.toContain('.trash');
    expect(await readdir(join(vaultPath, 'TaskChute'))).not.toContain('New');
  });

  it('later reads in the run see the planned writes', async () => {
    const original = await readFile(join(vaultPath, 'TaskChute/Task/daily-task.md'), 'utf-8');

    await vault.writeFile('TaskChute/Task/New.md', 'new');
    await vault.appendFile('TaskChute/Task/New.md', '+more');
    await vault.moveToTrash('TaskChute/Task/daily-task.md');

    expect(await vault.readFile('TaskChute/Task/New.md')).toBe('new+more');
    expect(vault.fileExists('TaskChute/Task/daily-task.md')).toBe(false);
    await expect(vault.readFile('TaskChute/Task/daily-task.md')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await vault.readFile('.trash/daily-task.md')).toBe(original);
    const listed = await vault.listMarkdownFiles('TaskChute/Task');
    expect(listed).toContain('TaskChute/Task/New.md');
    expect(listed).not.toContain('TaskChute/Task/daily-task.md');
    expect((await vault.stat('TaskChute/Task/New.md')).size).toBe(8);

    await vault.restoreFromTrash('.trash/daily-task.md', 'TaskChute/Task/daily-task.md');
    expect(await vault.readFile('TaskChute/Task/daily-task.md')).toBe(original);
    expect(plan.writes.at(-1)).toEqual({ op: 'rename', path: join(vaultPath, '.trash/daily-task.md') });
  });

  it('gives a planned note the birth time of now, as the real write would, and leaves other notes as on disk', async () => {
    const untouched = (await stat(join(vaultPath, 'TaskChute/Task/reminder-task.md'))).birthtimeMs;
    const before = Date.now();
    await vault.writeFile('TaskChute/Task/New.md', 'new');
    await vault.moveToTrash('TaskChute/Task/daily-task.md');

    const planned = await vault.birthtimeMs('TaskChute/Task/New.md');

    expect(planned).toBeGreaterThanOrEqual(before);
    expect(planned).toBeLessThanOrEqual(Date.now());
    await expect(vault.birthtimeMs('TaskChute/Task/daily-task.md')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await vault.birthtimeMs('TaskChute/Task/reminder-task.md')).toBe(untouched);
  });

  it('gives a second trashed file of the same name a free name in .trash, as the real trash does', async () => {
    await vault.writeFile('TaskChute/Other/daily-task.md', 'other');

    expect(await vault.moveToTrash('TaskChute/Task/daily-task.md')).toBe('.trash/daily-task.md');
    expect(await vault.moveToTrash('TaskChute/Other/daily-task.md')).toBe('.trash/daily-task-1.md');
    expect(await vault.readFile('.trash/daily-task-1.md')).toBe('other');
  });

  it('lists planned notes in the form the folder was given, and drops trashed ones', async () => {
    await vault.writeFile('TaskChute/Task/New.md', 'new');
    await vault.moveToTrash('TaskChute/Task/daily-task.md');

    const listed = await vault.listMarkdownFiles('./TaskChute/Task/');

    expect(listed).toContain('./TaskChute/Task/New.md');
    expect(listed).not.toContain('./TaskChute/Task/daily-task.md');
    expect(listed).toContain('./TaskChute/Task/routine-task.md');
  });

  it('plans a missing folder once, and sees planned folders and notes as the disk would hold them', async () => {
    await vault.ensureVaultDir('TaskChute/New/Deep');
    await vault.ensureVaultDir('TaskChute/New/Deep');
    await vault.ensureVaultDir('TaskChute/Log');
    await vault.writeFile('TaskChute/Hidden/.cache/note.md', 'x');

    expect(plan.writes.filter(w => w.op === 'mkdir')).toEqual([{ op: 'mkdir', path: join(vaultPath, 'TaskChute/New/Deep') }]);
    expect(vault.getFolderState('TaskChute/New/Deep')).toEqual({ exists: true, filled: false });
    expect(vault.getFolderState('TaskChute/New')).toEqual({ exists: true, filled: true });
    expect(vault.getFolderState('TaskChute/Hidden')).toEqual({ exists: true, filled: false });
    expect(vault.getFolderState('TaskChute/Ne')).toEqual({ exists: false, filled: false });
    await vault.createFile('TaskChute/New/Deep/Note.md', 'x');
    expect(vault.getFolderState('TaskChute/New/Deep')).toEqual({ exists: true, filled: true });
    expect(await readdir(join(vaultPath, 'TaskChute'))).not.toContain('New');
  });

  it('refuses a folder where a file is, on disk or planned, as the real run does', async () => {
    const real = new VaultService(vaultPath);
    await real.writeFile('Blocked.md', 'x');
    await vault.writeFile('Planned/Note.md', 'x');

    for (const dir of ['Blocked.md', 'Blocked.md/Room', 'Planned/Note.md/Room']) {
      await expect(vault.ensureVaultDir(dir)).rejects.toMatchObject({ code: 'ENOTDIR' });
      await expect(real.ensureVaultDir(dir.replace('Planned/Note.md', 'Blocked.md'))).rejects.toMatchObject({ code: 'ENOTDIR' });
    }
    expect(plan.writes.filter(w => w.op === 'mkdir')).toEqual([]);
  });

  it('answers the folders it plans, and takes back a planned file and folder without touching the disk', async () => {
    expect(await vault.ensureVaultDir('TaskChute/AI/Projects/Room')).toEqual(['TaskChute/AI', 'TaskChute/AI/Projects', 'TaskChute/AI/Projects/Room']);
    expect(await vault.ensureVaultDir('TaskChute/AI/Projects/Room')).toEqual([]);
    await vault.createFile('TaskChute/AI/Projects/Room/AGENTS.md', '');
    await vault.removeMadeFile('TaskChute/AI/Projects/Room/AGENTS.md');
    await vault.removeMadeFolder('TaskChute/AI/Projects/Room');

    expect(vault.fileExists('TaskChute/AI/Projects/Room/AGENTS.md')).toBe(false);
    expect(vault.getFolderState('TaskChute/AI/Projects/Room')).toEqual({ exists: false, filled: false });
    expect(await readdir(join(vaultPath, 'TaskChute'))).not.toContain('AI');
  });

  it('still refuses a path outside the vault', async () => {
    await expect(vault.writeFile('../outside.md', 'x')).rejects.toThrow('Path traversal detected');
    expect(plan.writes).toEqual([]);
  });
});
