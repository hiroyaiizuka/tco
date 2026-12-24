import { execFileSync } from 'node:child_process';
import { constants, copyFileSync, linkSync, mkdtempSync, rmSync } from 'node:fs';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DayStateService } from '../../src/services/DayStateService';
import { PathService } from '../../src/services/PathService';
import { PlannedVaultService } from '../../src/services/PlannedVaultService';
import { VaultService } from '../../src/services/VaultService';
import type { MonthlyDayStateFile } from '../../src/types';
import { WritePlan } from '../../src/utils/writePlan';
import { itUnlessRoot, itWithPosixPermissions } from '../permissions';

const now = new Date('2026-02-26T12:00:00Z');
const day = '2026-02-27';
const at = Date.parse('2026-02-27T01:00:00Z');
const comment = { id: 'plugin-27', at, text: '翌日のメモ', updatedAt: at };
const state = 'TaskChute/Log/2026-02-state.json';

function supportsHardLinks(): boolean {
  const dir = mkdtempSync(join(tmpdir(), 'tco-link-check-'));
  try {
    const file = join(dir, 'month.json');
    copyFileSync(join(__dirname, '../fixtures/vault', state), file);
    try {
      linkSync(file, file + '.backup');
      return true;
    } catch (err) {
      if (['ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EPERM'].includes((err as NodeJS.ErrnoException).code ?? '')) return false;
      throw err;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const hasHardLinks = supportsHardLinks();
const itWithHardLinks = hasHardLinks ? it : it.skip;

const rename = fs.rename;
async function replaceOpenFile(replacement: string, path: string): Promise<void> {
  // Windows permits moving the open file aside but can refuse overwriting it.
  if (process.platform === 'win32') await rename(path, path + '.previous');
  await rename(replacement, path);
}

// An independent writer that takes no tco locks. Wait for its save to finish.
async function saveComment(path: string): Promise<string> {
  execFileSync(process.execPath, ['-e', `
    const fs = require('node:fs');
    const [path, day, raw] = process.argv.slice(1);
    const comment = JSON.parse(raw);
    const month = JSON.parse(fs.readFileSync(path, 'utf8'));
    month.days[day] = { comments: [comment] };
    month.metadata.lastUpdated = new Date(comment.updatedAt).toISOString();
    fs.writeFileSync(path, JSON.stringify(month));
  `, path, day, JSON.stringify(comment)]);
  const saved = await fs.readFile(path, 'utf8');
  expect((JSON.parse(saved) as MonthlyDayStateFile).days[day].comments).toEqual([comment]);
  return saved;
}

// Interpose at the last filesystem call, after any recheck made by tco.
function beforeNotification(path: string, run: (operation: string) => Promise<void>): void {
  const { open } = fs;
  jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (to === path) await run('rename');
    return rename(from, to);
  });
  jest.spyOn(fs, 'open').mockImplementation(async (target, flags, mode) => {
    const handle = await open(target, flags, mode);
    if (target === path && typeof flags === 'number' && (flags & constants.O_APPEND)) {
      const append = handle.appendFile.bind(handle);
      jest.spyOn(handle, 'appendFile').mockImplementation(async (...args) => {
        await run('appendFile');
        return append(...args);
      });
    }
    return handle;
  });
}

describe('touchMonth while the plugin saves another day', () => {
  let root: string;
  let path: string;
  function service(vault = new VaultService(root)): DayStateService {
    return new DayStateService(vault, new PathService({ useOrderBasedSort: true, slotKeys: {} }, vault));
  }

  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'tco-touch-')));
    await fs.cp(join(__dirname, '../fixtures/vault'), root, { recursive: true });
    path = join(root, state);
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await fs.rm(root, { recursive: true, force: true });
  });

  itWithHardLinks.each(['before open', 'during validation'])('leaves both names untouched when linked %s', async when => {
    const backup = path + '.backup';
    const before = await fs.readFile(path, 'utf8');
    const vault = new VaultService(root);
    const validate = jest.fn(async () => {
      if (when === 'during validation') await fs.link(path, backup);
      return true;
    });
    if (when === 'before open') await fs.link(path, backup);
    const notified = await vault.appendMonthNotification(state, validate);
    expect((await fs.stat(path)).nlink).toBe(2);
    expect({ notified, month: await fs.readFile(path, 'utf8'), backup: await fs.readFile(backup, 'utf8') })
      .toEqual({ notified: false, month: before, backup: before });
    expect(validate).toHaveBeenCalledTimes(when === 'before open' ? 0 : 1);
  });

  itWithHardLinks('reports false if a second name appears after the append', async () => {
    const { open } = fs;
    const backup = path + '.backup';
    const before = await fs.readFile(path, 'utf8');
    jest.spyOn(fs, 'open').mockImplementation(async (target, flags, mode) => {
      const handle = await open(target, flags, mode);
      if (target === path) {
        const append = handle.appendFile.bind(handle);
        jest.spyOn(handle, 'appendFile').mockImplementation(async (...args) => {
          await append(...args);
          await fs.link(path, backup);
        });
      }
      return handle;
    });
    const notified = await service().touchMonth('2026-02', now);
    expect(await fs.readFile(backup, 'utf8')).toBe(before + '\n');
    expect(notified).toBe(false);
  });

  itUnlessRoot.each(hasHardLinks ? [1, 2] : [1])('checks write access before skipping a read-only month with nlink=%i', async links => {
    const backup = path + '.backup';
    if (links === 2) await fs.link(path, backup);
    const before = await fs.readFile(path);
    const { mode, nlink } = await fs.stat(path);
    expect(nlink).toBe(links);
    await fs.chmod(path, 0o444);
    try {
      const denied = process.platform === 'win32' ? expect.stringMatching(/^(EACCES|EPERM)$/) : 'EACCES';
      await expect(service().touchMonth('2026-02', now)).rejects.toMatchObject({ code: denied });

      const dry = new WritePlan(true);
      await expect(service(new PlannedVaultService(root, dry)).touchMonth('2026-02', now)).rejects.toMatchObject({ code: 'EACCES' });
      expect(dry.writes).toEqual([]);

      const readonly = new WritePlan(false);
      expect(await service(new PlannedVaultService(root, readonly)).touchMonth('2026-02', now)).toBe(links === 1);
      expect(readonly.writes).toEqual(links === 1 ? [{ op: 'append', path, bytes: 1 }] : []);
      expect(await fs.readFile(path)).toEqual(before);
      if (links === 2) expect(await fs.readFile(backup)).toEqual(before);
    } finally {
      await fs.chmod(path, mode);
    }
  });

  describe.each([['--dry-run', true], ['TCO_READONLY', false]] as const)('%s', (_mode, checkAccess) => {
    itWithHardLinks('plans nothing for a linked month, then one byte once the backup is unlinked', async () => {
      const plan = new WritePlan(checkAccess);
      const vault = new PlannedVaultService(root, plan);
      const current = service(vault);
      const backup = path + '.backup';
      const before = await fs.readFile(path, 'utf8');
      await fs.link(path, backup);
      const notified = await current.touchMonth('2026-02', now);
      expect(await fs.readFile(path, 'utf8')).toBe(before);
      expect(await fs.readFile(backup, 'utf8')).toBe(before);
      expect({ notified, writes: plan.writes }).toEqual({ notified: false, writes: [] });
      await fs.unlink(backup);
      expect(await current.touchMonth('2026-02', now)).toBe(true);
      expect(plan.writes).toEqual([{ op: 'append', path, bytes: 1 }]);
      expect(await vault.readFile(state)).toBe(before + '\n');
      expect(await fs.readFile(path, 'utf8')).toBe(before);
    });

    it('can notify a month created only in the plan', async () => {
      const plan = new WritePlan(checkAccess);
      const vault = new PlannedVaultService(root, plan);
      const current = service(vault);
      const next = 'TaskChute/Log/2026-03-state.json';
      const march = new Date('2026-03-10T12:00:00Z');
      expect(await current.touchMonth('2026-03', march)).toBe(true);
      const created = await vault.readFile(next);
      expect(await current.touchMonth('2026-03', march)).toBe(true);
      expect(plan.writes).toEqual([
        { op: 'create', path: join(root, next), bytes: Buffer.byteLength(created) },
        { op: 'append', path: join(root, next), bytes: 1 },
      ]);
      expect(await vault.readFile(next)).toBe(created + '\n');
      await expect(fs.stat(join(root, next))).rejects.toMatchObject({ code: 'ENOENT' });
    });
  });

  it.each(['before', 'during', 'after'])('keeps a comment saved %s the notification', async order => {
    const current = service();
    await current.loadDay('2026-02-26');
    if (order === 'before') await saveComment(path);
    const writes: string[] = [];
    let before = await fs.readFile(path, 'utf8');
    beforeNotification(path, async operation => {
      writes.push(operation);
      if (order === 'during') before = await saveComment(path);
    });

    expect(await current.touchMonth('2026-02', now)).toBe(true);
    expect(writes).toHaveLength(1);
    const notified = await fs.readFile(path, 'utf8');
    if (order === 'after') await saveComment(path);

    const file = JSON.parse(await fs.readFile(path, 'utf8')) as MonthlyDayStateFile;
    expect({
      file: file.days[day]?.comments ?? [],
      reloaded: (await current.loadDay(day)).comments ?? [],
      fresh: (await service().loadDay(day)).comments ?? [],
    }).toEqual({ file: [comment], reloaded: [comment], fresh: [comment] });
    expect(writes[0]).toBe('appendFile');
    expect(notified).toBe(before + '\n');
  });

  itWithPosixPermissions('never opens an unreadable month for appending', async () => {
    const before = await fs.readFile(path);
    await fs.chmod(path, 0o200);
    const open = jest.spyOn(fs, 'open');
    try {
      expect(await service().touchMonth('2026-02', now)).toBe(false);
      expect(open).not.toHaveBeenCalled();
    } finally {
      await fs.chmod(path, 0o600);
    }
    expect(await fs.readFile(path)).toEqual(before);
  });

  itWithPosixPermissions('leaves a month outside the vault untouched if the path switches to a link', async () => {
    const outside = await fs.mkdtemp(join(tmpdir(), 'tco-touch-outside-'));
    try {
      const other = join(outside, 'month.json');
      await fs.copyFile(path, other);
      const before = await fs.readFile(other);
      const { open } = fs;
      const swap = jest.fn(async () => {
        await fs.unlink(path);
        await fs.symlink(other, path);
      });
      jest.spyOn(fs, 'open').mockImplementation(async (target, flags, mode) => {
        const handle = await open(target, flags, mode);
        if (target === path) await swap();
        return handle;
      });
      expect(await service().touchMonth('2026-02', now)).toBe(false);
      expect(swap).toHaveBeenCalledTimes(1);
      expect(await fs.readFile(other)).toEqual(before);
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  it.each(['invalid', 'replaced'])('skips the append if the month becomes %s just after open', async change => {
    const { open } = fs;
    const original = await fs.readFile(path, 'utf8');
    const append = jest.fn();
    let changed = false;
    jest.spyOn(fs, 'open').mockImplementation(async (target, flags, mode) => {
      const handle = await open(target, flags, mode);
      if (target === path) {
        if (change === 'invalid') await fs.writeFile(path, '{');
        else {
          await fs.writeFile(path + '.new', original);
          await replaceOpenFile(path + '.new', path);
        }
        changed = true;
        jest.spyOn(handle, 'appendFile').mockImplementation(append);
      }
      return handle;
    });
    expect(await service().touchMonth('2026-02', now)).toBe(false);
    expect(changed).toBe(true);
    expect(append).not.toHaveBeenCalled();
    expect(await fs.readFile(path, 'utf8')).toBe(change === 'invalid' ? '{' : original);
  });

  it('does not recreate a month removed after validation', async () => {
    const { open } = fs;
    const remove = jest.fn(() => fs.unlink(path));
    jest.spyOn(fs, 'open').mockImplementation(async (target, flags, mode) => {
      if (target === path) await remove();
      return open(target, flags, mode);
    });
    expect(await service().touchMonth('2026-02', now)).toBe(false);
    expect(remove).toHaveBeenCalledTimes(1);
    await expect(fs.stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each(['deleted', 'replaced'])('reports no notification when the open file is %s at append', async change => {
    const replacement = path + '.new';
    await fs.copyFile(path, replacement);
    const saved = await saveComment(replacement);
    const swap = jest.fn(async () => {
      if (change === 'deleted') await fs.unlink(path);
      else await replaceOpenFile(replacement, path);
    });
    beforeNotification(path, swap);
    expect(await service().touchMonth('2026-02', now)).toBe(false);
    expect(swap).toHaveBeenCalledTimes(1);
    if (change === 'deleted') await expect(fs.stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
    else expect(await fs.readFile(path, 'utf8')).toBe(saved);
  });

  it('propagates an append error and can retry without losing or duplicating the comment', async () => {
    const current = service();
    const saved = await saveComment(path);
    const fail = jest.fn().mockRejectedValueOnce(Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }));
    beforeNotification(path, fail);
    await expect(current.touchMonth('2026-02', now)).rejects.toMatchObject({ code: 'ENOSPC' });
    expect(await fs.readFile(path, 'utf8')).toBe(saved);
    expect(await current.touchMonth('2026-02', now)).toBe(true);
    expect(fail).toHaveBeenCalledTimes(2);
    expect(await fs.readFile(path, 'utf8')).toBe(saved + '\n');
    expect((await current.loadDay(day)).comments).toEqual([comment]);
  });
});
