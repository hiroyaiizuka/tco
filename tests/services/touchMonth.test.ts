import { execFileSync } from 'node:child_process';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DayStateService } from '../../src/services/DayStateService';
import { PathService } from '../../src/services/PathService';
import { VaultService } from '../../src/services/VaultService';
import type { MonthlyDayStateFile } from '../../src/types';

const now = new Date('2026-02-26T12:00:00Z');
const day = '2026-02-27';
const at = Date.parse('2026-02-27T01:00:00Z');
const comment = { id: 'plugin-27', at, text: '翌日のメモ', updatedAt: at };

// An independent writer that takes no tco locks. Wait for its save to finish.
async function saveComment(path: string): Promise<string> {
  execFileSync(process.execPath, ['-e', `
    const fs = require('node:fs');
    const [path, day, comment] = process.argv.slice(1);
    const month = JSON.parse(fs.readFileSync(path, 'utf8'));
    month.days[day] = { comments: [JSON.parse(comment)] };
    month.metadata.lastUpdated = new Date(JSON.parse(comment).updatedAt).toISOString();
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
    expect(notified).not.toBe(before);
    if (order === 'after') await saveComment(path);

    const file = JSON.parse(await fs.readFile(path, 'utf8')) as MonthlyDayStateFile;
    expect({
      file: file.days[day]?.comments ?? [],
      reloaded: (await current.loadDay(day)).comments ?? [],
      fresh: (await service().loadDay(day)).comments ?? [],
    }).toEqual({ file: [comment], reloaded: [comment], fresh: [comment] });
  });
});
