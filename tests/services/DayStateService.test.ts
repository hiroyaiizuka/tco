import { DayStateService, findStateShapeProblem } from '../../src/services/DayStateService';
import { VaultService } from '../../src/services/VaultService';
import { PathService } from '../../src/services/PathService';
import { resolve, join } from 'path';
import type { DeletedInstance, HiddenRoutine } from '../../src/types';
import { chmod, mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { itWithPosixPermissions } from '../permissions';

const FIXTURE_VAULT = resolve(__dirname, '../fixtures/vault');

describe('DayStateService', () => {
  let vault: VaultService;
  let pathService: PathService;
  let dayStateService: DayStateService;

  beforeEach(() => {
    vault = new VaultService(FIXTURE_VAULT);
    pathService = new PathService({ useOrderBasedSort: true, slotKeys: {} }, vault);
    dayStateService = new DayStateService(vault, pathService);
  });

  it('a numbered deletion elsewhere does not block the row of another note', () => {
    const lift = DayStateService.marksToLiftWith([], 'Task/a.md', '2026-02-26', 'tc-task-a');
    expect(lift({ instanceId: 'Task/b.md_2026-02-26_base2', taskId: 'tc-task-b', path: 'Task/b.md', deletionType: 'temporary', deletedAt: 1 })).toBeUndefined();
  });

  describe('loadDay', () => {
    it('should load existing day state', async () => {
      const state = await dayStateService.loadDay('2026-02-26');
      expect(state).toBeDefined();
      expect(state.hiddenRoutines).toEqual([]);
      expect(state.deletedInstances).toEqual([]);
      expect(state.orders).toBeDefined();
      expect(state.orders['tc-task-routine-001::0:00-8:00']).toBe(1);
    });

    it('should return empty state for non-existent date', async () => {
      const state = await dayStateService.loadDay('2026-03-01');
      expect(state.hiddenRoutines).toEqual([]);
      expect(state.deletedInstances).toEqual([]);
      expect(state.slotOverrides).toEqual({});
      expect(state.orders).toEqual({});
    });
  });

  describe('updateDay', () => {
    it('starts from the file as it is now, not from a month read earlier', async () => {
      const workDir = await mkdtemp(join(tmpdir(), 'tco-daystate-'));
      try {
        const logDir = join(workDir, 'TaskChute', 'Log');
        await mkdir(logDir, { recursive: true });
        const path = join(logDir, '2026-02-state.json');
        const day = { hiddenRoutines: [], deletedInstances: [], duplicatedInstances: [], slotOverrides: {}, orders: {} };
        await writeFile(path, JSON.stringify({ days: { '2026-02-26': day }, metadata: { version: '1.0', lastUpdated: 'x' } }));
        const service = new DayStateService(new VaultService(workDir), pathService);
        await service.loadDay('2026-02-26');
        const savedByPlugin = { ...day, comments: [{ id: 'p', at: 1, text: 'from the plugin', updatedAt: 1 }] };
        await writeFile(path, JSON.stringify({ days: { '2026-02-26': savedByPlugin }, metadata: { version: '1.0', lastUpdated: 'y' } }));

        await service.updateDay('2026-02-26', state => {
          state.orders['tc-task-a::8:00-12:00'] = 1;
        });

        const written = JSON.parse(await readFile(path, 'utf-8')) as { days: Record<string, Record<string, unknown>> };
        expect(written.days['2026-02-26'].comments).toEqual(savedByPlugin.comments);
        expect(written.days['2026-02-26'].orders).toEqual({ 'tc-task-a::8:00-12:00': 1 });
      } finally {
        await rm(workDir, { recursive: true, force: true });
      }
    });
  });

  describe('touchMonth', () => {
    it('reports no poke, rather than failing, when the month file cannot be created', async () => {
      const workDir = await mkdtemp(join(tmpdir(), 'tco-daystate-'));
      try {
        const vaultService = new VaultService(workDir);
        jest.spyOn(vaultService, 'createFile').mockRejectedValueOnce(Object.assign(new Error('EACCES'), { code: 'EACCES' }));

        expect(await new DayStateService(vaultService, pathService).touchMonth('2026-12', new Date('2026-12-02T12:00:00.000Z'))).toBe(false);
      } finally {
        await rm(workDir, { recursive: true, force: true });
      }
    });

    it('pokes an earlier month without a file through the current month, creating neither twice', async () => {
      const workDir = await mkdtemp(join(tmpdir(), 'tco-daystate-'));
      try {
        const logDir = join(workDir, 'TaskChute', 'Log');
        await mkdir(logDir, { recursive: true });
        const service = new DayStateService(new VaultService(workDir), pathService);
        // Noon UTC is 2026-12-02 in Tokyo and in UTC alike.
        const now = new Date('2026-12-02T12:00:00.000Z');

        expect(await service.touchMonth('2026-11', now)).toBe(true);

        expect(await readdir(logDir)).toEqual(['2026-12-state.json']);
        expect(JSON.parse(await readFile(join(logDir, '2026-12-state.json'), 'utf-8'))).toEqual({ days: {}, metadata: { version: '1.0', lastUpdated: now.toISOString() } });
      } finally {
        await rm(workDir, { recursive: true, force: true });
      }
    });

    it('touches, and does not replace, a month file the plugin created after tco looked for it', async () => {
      const workDir = await mkdtemp(join(tmpdir(), 'tco-daystate-'));
      try {
        const logDir = join(workDir, 'TaskChute', 'Log');
        await mkdir(logDir, { recursive: true });
        const path = join(logDir, '2026-12-state.json');
        const savedByPlugin = { days: { '2026-12-01': { comments: [{ id: 'p', at: 1, text: 'from the plugin', updatedAt: 1 }] } }, metadata: { version: '1.0', lastUpdated: 'x' } };
        const vaultService = new VaultService(workDir);
        // The plugin saves the month right after tco found no file there.
        const enoent = Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        jest.spyOn(vaultService, 'readFileBytes').mockRejectedValueOnce(enoent);
        await writeFile(path, JSON.stringify(savedByPlugin));
        const now = new Date('2026-12-02T00:00:00.000Z');

        expect(await new DayStateService(vaultService, pathService).touchMonth('2026-12', now)).toBe(true);

        expect(await readFile(path, 'utf-8')).toBe(JSON.stringify(savedByPlugin) + '\n');
      } finally {
        await rm(workDir, { recursive: true, force: true });
      }
    });

    it.each([
      ['wrong days shape with metadata', JSON.stringify({ days: [1, 2, 3], metadata: { version: '1.0', lastUpdated: 'x' } })],
      ['wrong day value with metadata', JSON.stringify({ days: { '2026-12-01': 'bad' }, metadata: { version: '1.0', lastUpdated: 'x' } })],
      ['root array', '[{"keep":"me"}]'],
      ['empty object without metadata', '{}'],
    ])('leaves a state file untouched and returns false when it has %s', async (_label, content) => {
      const workDir = await mkdtemp(join(tmpdir(), 'tco-daystate-touch-'));
      try {
        const logDir = join(workDir, 'TaskChute', 'Log');
        await mkdir(logDir, { recursive: true });
        const path = join(logDir, '2026-12-state.json');
        await writeFile(path, content, 'utf-8');
        const service = new DayStateService(new VaultService(workDir), pathService);

        expect(await service.touchMonth('2026-12', new Date('2026-12-02T00:00:00.000Z'))).toBe(false);
        expect(await readFile(path, 'utf-8')).toBe(content);
      } finally {
        await rm(workDir, { recursive: true, force: true });
      }
    });

    it('leaves a directory or invalid UTF-8 file untouched and returns false', async () => {
      const workDir = await mkdtemp(join(tmpdir(), 'tco-daystate-touch-bad-'));
      try {
        const logDir = join(workDir, 'TaskChute', 'Log');
        await mkdir(logDir, { recursive: true });
        const path = join(logDir, '2026-12-state.json');
        const service = new DayStateService(new VaultService(workDir), pathService);

        await mkdir(path);
        expect(await service.touchMonth('2026-12', new Date('2026-12-02T00:00:00.000Z'))).toBe(false);
        expect((await stat(path)).isDirectory()).toBe(true);

        await rm(path, { recursive: true });
        const invalidUtf8 = Buffer.concat([
          Buffer.from('{"days":{},"metadata":{"version":"1.0","lastUpdated":"', 'utf-8'),
          Buffer.from([0xff]),
          Buffer.from('"}}', 'utf-8'),
        ]);
        await writeFile(path, invalidUtf8);
        expect(await service.touchMonth('2026-12', new Date('2026-12-02T00:00:00.000Z'))).toBe(false);
        expect((await readFile(path)).equals(invalidUtf8)).toBe(true);
      } finally {
        await rm(workDir, { recursive: true, force: true });
      }
    });

    // On Windows, the tests above (wrong shape, a folder, invalid UTF-8) run in place of this one.
    itWithPosixPermissions('returns false without trying to create a file when the Log folder cannot be searched', async () => {
      const workDir = await mkdtemp(join(tmpdir(), 'tco-daystate-touch-perm-'));
      const logDir = join(workDir, 'TaskChute', 'Log');
      try {
        await mkdir(logDir, { recursive: true });
        const { mode } = await stat(logDir);
        await chmod(logDir, 0);
        try {
          const service = new DayStateService(new VaultService(workDir), pathService);
          expect(await service.touchMonth('2026-12', new Date('2026-12-02T00:00:00.000Z'))).toBe(false);
        } finally {
          await chmod(logDir, mode);
        }
        expect(await readdir(logDir)).toEqual([]);
      } finally {
        await rm(workDir, { recursive: true, force: true });
      }
    });
  });

  describe('isDeleted', () => {
    it('should detect deleted entries', () => {
      const entry: DeletedInstance = { deletedAt: 1000, restoredAt: undefined };
      expect(DayStateService.isDeleted(entry)).toBe(true);
    });

    it('should detect restored entries', () => {
      const entry: DeletedInstance = { deletedAt: 1000, restoredAt: 2000 };
      expect(DayStateService.isDeleted(entry)).toBe(false);
    });

    it('should treat same timestamp as deleted', () => {
      const entry: DeletedInstance = { deletedAt: 1000, restoredAt: 1000 };
      expect(DayStateService.isDeleted(entry)).toBe(true);
    });

    it('should return false for zero deletedAt', () => {
      const entry: DeletedInstance = { deletedAt: 0 };
      expect(DayStateService.isDeleted(entry)).toBe(false);
    });
  });

  describe('isHidden', () => {
    it('should detect hidden entries', () => {
      const entry: HiddenRoutine = { path: 'test.md', hiddenAt: 1000 };
      expect(DayStateService.isHidden(entry)).toBe(true);
    });

    it('should detect restored hidden entries', () => {
      const entry: HiddenRoutine = { path: 'test.md', hiddenAt: 1000, restoredAt: 2000 };
      expect(DayStateService.isHidden(entry)).toBe(false);
    });

    it('should handle legacy entries without hiddenAt', () => {
      const entry: HiddenRoutine = { path: 'test.md' };
      expect(DayStateService.isHidden(entry)).toBe(true);
    });

    it('should handle legacy entries with restoredAt but no hiddenAt', () => {
      const entry: HiddenRoutine = { path: 'test.md', restoredAt: 1000 };
      expect(DayStateService.isHidden(entry)).toBe(false);
    });
  });

  describe('prototype pollution prevention', () => {
    it('should filter __proto__ from days keys', async () => {
      const tempRoot = await mkdtemp(join(tmpdir(), 'tco-daystate-pp-'));
      const vaultRoot = join(tempRoot, 'vault');
      const monthPath = join(vaultRoot, 'TaskChute', 'Log', '2026-02-state.json');

      try {
        await mkdir(join(vaultRoot, 'TaskChute', 'Log'), { recursive: true });
        const malicious = JSON.stringify({
          days: {
            '2026-02-26': { hiddenRoutines: [], deletedInstances: [], duplicatedInstances: [], slotOverrides: {}, orders: {} },
            '__proto__': { hiddenRoutines: [], deletedInstances: [], duplicatedInstances: [], slotOverrides: {}, orders: {} },
          },
        });
        await writeFile(monthPath, malicious, 'utf-8');

        const ppVault = new VaultService(vaultRoot);
        const ppPathService = new PathService({ useOrderBasedSort: true, slotKeys: {} }, ppVault);
        const ppService = new DayStateService(ppVault, ppPathService);

        const state = await ppService.loadDay('2026-02-26');
        expect(state).toBeDefined();

        const obj = {} as Record<string, unknown>;
        expect(obj['hiddenRoutines']).toBeUndefined();
      } finally {
        await rm(tempRoot, { recursive: true, force: true });
      }
    });

    it('should filter __proto__ from slotOverrides via safeFromEntries', async () => {
      const tempRoot = await mkdtemp(join(tmpdir(), 'tco-daystate-slot-pp-'));
      const vaultRoot = join(tempRoot, 'vault');
      const monthPath = join(vaultRoot, 'TaskChute', 'Log', '2026-02-state.json');

      try {
        await mkdir(join(vaultRoot, 'TaskChute', 'Log'), { recursive: true });
        const malicious = JSON.stringify({
          days: {
            '2026-02-26': {
              hiddenRoutines: [],
              deletedInstances: [],
              duplicatedInstances: [],
              slotOverrides: { '__proto__': 'evil', 'safe-task': 'slot-1' },
              orders: {},
            },
          },
        });
        await writeFile(monthPath, malicious, 'utf-8');

        const ppVault = new VaultService(vaultRoot);
        const ppPathService = new PathService({ useOrderBasedSort: true, slotKeys: {} }, ppVault);
        const ppService = new DayStateService(ppVault, ppPathService);

        const state = await ppService.loadDay('2026-02-26');
        expect(state.slotOverrides['safe-task']).toBe('slot-1');
        expect(Object.keys(state.slotOverrides)).not.toContain('__proto__');
      } finally {
        await rm(tempRoot, { recursive: true, force: true });
      }
    });

    it('should not carry __proto__ through with the keys it does not validate', async () => {
      const tempRoot = await mkdtemp(join(tmpdir(), 'tco-daystate-extra-pp-'));
      const vaultRoot = join(tempRoot, 'vault');
      const monthPath = join(vaultRoot, 'TaskChute', 'Log', '2026-02-state.json');

      try {
        await mkdir(join(vaultRoot, 'TaskChute', 'Log'), { recursive: true });
        // Raw JSON: an object literal would turn "__proto__" into a prototype, not an own key.
        const raw = `{
          "__proto__": { "polluted": 1 },
          "days": { "2026-02-26": { "__proto__": { "polluted": 2 }, "comments": [] } },
          "metadata": { "__proto__": { "polluted": 3 }, "version": "1.0", "lastUpdated": "x" }
        }`;
        await writeFile(monthPath, raw, 'utf-8');

        const ppVault = new VaultService(vaultRoot);
        const ppService = new DayStateService(
          ppVault,
          new PathService({ useOrderBasedSort: true, slotKeys: {} }, ppVault),
        );
        await ppService.updateDay('2026-02-26', () => undefined);

        const written = await readFile(monthPath, 'utf-8');
        expect(written).not.toContain('__proto__');
        expect(written).not.toContain('polluted');
        expect(JSON.parse(written).days['2026-02-26'].comments).toEqual([]);
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      } finally {
        await rm(tempRoot, { recursive: true, force: true });
      }
    });
  });

  describe('monthKey validation', () => {
    it('should reject invalid monthKey format (2026-99)', async () => {
      const tempRoot = await mkdtemp(join(tmpdir(), 'tco-daystate-month-'));
      const vaultRoot = join(tempRoot, 'vault');

      try {
        await mkdir(join(vaultRoot, 'TaskChute', 'Log'), { recursive: true });

        const monthVault = new VaultService(vaultRoot);
        const monthPathService = new PathService({ useOrderBasedSort: true, slotKeys: {} }, monthVault);
        const monthService = new DayStateService(monthVault, monthPathService);

        await expect(monthService.loadDay('2026-99-26')).rejects.toThrow('Invalid month key format');
      } finally {
        await rm(tempRoot, { recursive: true, force: true });
      }
    });

    it('should accept valid monthKey (2026-02)', async () => {
      const state = await dayStateService.loadDay('2026-02-26');
      expect(state).toBeDefined();
    });
  });

  describe('corrupted monthly state file', () => {
    it('should throw and preserve file content when monthly JSON is corrupted', async () => {
      const tempRoot = await mkdtemp(join(tmpdir(), 'tco-daystate-corrupt-'));
      const vaultRoot = join(tempRoot, 'vault');
      const monthPath = join(vaultRoot, 'TaskChute', 'Log', '2026-02-state.json');

      try {
        await mkdir(join(vaultRoot, 'TaskChute', 'Log'), { recursive: true });
        const corrupted = '{"days": {"2026-02-26": ';
        await writeFile(monthPath, corrupted, 'utf-8');

        const corruptVault = new VaultService(vaultRoot);
        const corruptPathService = new PathService({ useOrderBasedSort: true, slotKeys: {} }, corruptVault);
        const corruptService = new DayStateService(corruptVault, corruptPathService);

        await expect(corruptService.loadDay('2026-02-26')).rejects.toThrow('Failed to parse day state file');
        await expect(corruptService.updateDay('2026-02-26', () => {})).rejects.toThrow('Failed to parse day state file');

        const after = await readFile(monthPath, 'utf-8');
        expect(after).toBe(corrupted);
      } finally {
        await rm(tempRoot, { recursive: true, force: true });
      }
    });
  });

  describe('shape validation and backward/forward compatibility (LEV-569)', () => {
    it.each([
      ['empty object', {}],
      ['days omitted', { metadata: { version: '1.0' } }],
      ['metadata omitted', { days: {} }],
      ['empty day object', { days: { '2026-02-26': {} } }],
      ['comments null', { days: { '2026-02-26': { comments: null } } }],
      ['legacy string hiddenRoutines', { days: { '2026-02-26': { hiddenRoutines: ['TaskChute/Task/r.md'] } } }],
      ['unknown top-level, day, and metadata keys', {
        days: { '2026-02-26': { comments: [], recipeProgress: { r: { step: 1 } }, futureDayField: [1, 2] } },
        metadata: { version: '1.0', lastUpdated: 'x', futureMeta: true },
        futureRoot: 'kept',
      }],
    ])('accepts valid compatible shape: %s', (_label, state) => {
      expect(findStateShapeProblem(state)).toBeNull();
    });

    it.each([
      ['root array', [{ keep: 'me' }], 'root must be a JSON object'],
      ['root null', null, 'root must be a JSON object'],
      ['days array', { days: [] }, 'days must be a JSON object'],
      ['metadata null', { metadata: null }, 'metadata must be a JSON object'],
      ['day string', { days: { '2026-02-26': 'bad' } }, 'days.2026-02-26 must be a JSON object'],
      ['invalid day key', { days: { foo: {} } }, 'days.foo is not a valid date key (expected YYYY-MM-DD)'],
      ['hiddenRoutines not array', { days: { '2026-02-26': { hiddenRoutines: {} } } }, 'days.2026-02-26.hiddenRoutines must be a JSON array'],
      ['comments object', { days: { '2026-02-26': { comments: {} } } }, 'days.2026-02-26.comments must be a JSON array'],
      ['slotOverrides array', { days: { '2026-02-26': { slotOverrides: [] } } }, 'days.2026-02-26.slotOverrides must be a JSON object'],
      ['orders array', { days: { '2026-02-26': { orders: [] } } }, 'days.2026-02-26.orders must be a JSON object'],
      ['recipeProgress null', { days: { '2026-02-26': { recipeProgress: null } } }, 'days.2026-02-26.recipeProgress must be a JSON object'],
    ])('rejects invalid shape (%s)', (_label, state, expected) => {
      expect(findStateShapeProblem(state)).toBe(expected);
    });

    it('inspectMonth distinguishes missing, present, and invalid/unreadable files', async () => {
      const workDir = await mkdtemp(join(tmpdir(), 'tco-daystate-inspect-'));
      try {
        const logDir = join(workDir, 'TaskChute', 'Log');
        await mkdir(logDir, { recursive: true });
        const service = new DayStateService(new VaultService(workDir), pathService);

        expect(await service.inspectMonth('2026-02')).toBe('missing');

        const stateFile = join(logDir, '2026-02-state.json');
        await writeFile(stateFile, '{}', 'utf-8');
        expect(await service.inspectMonth('2026-02')).toBe('present');

        await writeFile(stateFile, '[{"keep":"me"}]', 'utf-8');
        await expect(service.inspectMonth('2026-02')).rejects.toThrow('root must be a JSON object');
      } finally {
        await rm(workDir, { recursive: true, force: true });
      }
    });
  });
});
