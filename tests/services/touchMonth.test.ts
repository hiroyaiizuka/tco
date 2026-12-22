import { execFileSync } from 'node:child_process';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DayStateService } from '../../src/services/DayStateService';
import { PathService } from '../../src/services/PathService';
import { VaultService } from '../../src/services/VaultService';
import type { MonthlyDayStateFile } from '../../src/types';
import { itWithPosixPermissions } from '../permissions';

const now = new Date('2026-02-26T12:00:00Z');
const day = '2026-02-27';
const at = Date.parse('2026-02-27T01:00:00Z');
const comment = { id: 'plugin-27', at, text: '翌日のメモ', updatedAt: at };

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
  const { rename, open } = fs;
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
  function service(): DayStateService {
    const vault = new VaultService(root);
    return new DayStateService(vault, new PathService({ useOrderBasedSort: true, slotKeys: {} }, vault));
  }

  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'tco-touch-')));
    await fs.cp(join(__dirname, '../fixtures/vault'), root, { recursive: true });
    path = join(root, 'TaskChute', 'Log', '2026-02-state.json');
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await fs.rm(root, { recursive: true, force: true });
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
          await fs.rename(path + '.new', path);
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
    const { rename } = fs;
    const swap = jest.fn(async () => {
      if (change === 'deleted') await fs.unlink(path);
      else await rename(replacement, path);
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
