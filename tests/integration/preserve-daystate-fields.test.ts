import { runCli } from '../../src/cli';
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const FIXTURE_VAULT = resolve(__dirname, '../fixtures/vault');
const STATE_PATH = 'TaskChute/Log/2026-02-state.json';
const FIXTURE_LAST_UPDATED = '2026-02-26T00:00:00.000Z';

/** Keys the plugin stores in a day that tco does not read. */
const PLUGIN_ONLY_DAY_FIELDS = {
  comments: [
    { id: 'c-day', at: 1772064000000, text: '今日のコメント', updatedAt: 1772064000000 },
    {
      id: 'c-run',
      at: 1772067600000,
      text: '実行中のメモ',
      instanceId: 'tc-task-daily-001::2026-02-26',
      updatedAt: 1772067700000,
      deletedAt: 1772067700000,
    },
  ],
  recipeProgress: {
    'tc-task-daily-001::2026-02-26::Recipe/morning.md': {
      recipePath: 'Recipe/morning.md',
      checkedStepIds: ['step-1', 'step-2'],
      stepOrder: ['step-2', 'step-1'],
      completedAtByStepId: { 'step-1': '09:05' },
      updatedAt: 1772064300000,
    },
  },
  duplicatedInstances: [
    {
      instanceId: 'tc-task-reminder-001::dup-1',
      originalPath: 'TaskChute/Task/reminder-task.md',
      originalTaskId: 'tc-task-reminder-001',
      createdMillis: 1772064000000,
      slotKey: '16:00-0:00',
      originalSlotKey: '12:00-16:00',
      scheduledTime: null,
    },
  ],
  futurePluginField: { nested: [1, 'two', { three: true }] },
};

function seedState(): Record<string, unknown> {
  return {
    days: {
      '2026-02-26': {
        hiddenRoutines: [],
        deletedInstances: [],
        slotOverrides: {},
        orders: {
          'tc-task-routine-001::0:00-8:00': 1,
          'tc-task-daily-001::8:00-12:00': 2,
        },
        ...structuredClone(PLUGIN_ONLY_DAY_FIELDS),
      },
      '2026-02-27': {
        hiddenRoutines: [],
        deletedInstances: [],
        duplicatedInstances: [],
        slotOverrides: {},
        orders: {},
        comments: [{ id: 'c-next', at: 1772150400000, text: '翌日のコメント', updatedAt: 1772150400000 }],
      },
    },
    metadata: {
      version: '1.0',
      lastUpdated: FIXTURE_LAST_UPDATED,
      pluginOnlyMetadata: 'kept',
    },
    futureTopLevel: { kept: true },
  };
}

function pluginOnlyView(state: Record<string, unknown>): unknown {
  const days = state.days as Record<string, Record<string, unknown>>;
  const metadata = state.metadata as Record<string, unknown>;
  const first = days['2026-02-26'];
  return {
    first: {
      comments: first.comments,
      recipeProgress: first.recipeProgress,
      duplicatedInstances: first.duplicatedInstances,
      futurePluginField: first.futurePluginField,
    },
    nextComments: days['2026-02-27'].comments,
    pluginOnlyMetadata: metadata.pluginOnlyMetadata,
    futureTopLevel: state.futureTopLevel,
  };
}

describe('tco writes keep DayState fields that only the plugin knows', () => {
  let workDir: string;
  let vaultPath: string;
  let originalHome: string | undefined;
  let logSpy: jest.SpyInstance;
  let exitSpy: jest.SpyInstance;

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'tco-preserve-'));
    vaultPath = join(workDir, 'vault');
    await cp(FIXTURE_VAULT, vaultPath, { recursive: true });
    await writeFile(join(vaultPath, STATE_PATH), JSON.stringify(seedState(), null, 2), 'utf-8');
    originalHome = process.env.HOME;
    process.env.HOME = workDir;
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
  });

  afterEach(async () => {
    logSpy.mockRestore();
    exitSpy.mockRestore();
    process.env.HOME = originalHome;
    await rm(workDir, { recursive: true, force: true });
  });

  async function run(args: string[]): Promise<Record<string, unknown>> {
    await runCli(['node', 'tco', '--vault', vaultPath, '--json', ...args]);
    expect(exitSpy).not.toHaveBeenCalled();
    return JSON.parse(logSpy.mock.calls.at(-1)[0] as string) as Record<string, unknown>;
  }

  async function readState(): Promise<Record<string, unknown>> {
    return JSON.parse(await readFile(join(vaultPath, STATE_PATH), 'utf-8')) as Record<string, unknown>;
  }

  it.each([
    ['move to another date', ['move', 'tc-task-daily-001', '--from', '2026-02-26', '--date', '2026-02-27']],
    ['move to another slot', ['move', 'tc-task-daily-001', '--from', '2026-02-26', '--slot', '16:00-0:00']],
    ['temporary delete', ['delete', 'tc-task-weekly-001', '--date', '2026-02-26']],
    ['permanent delete', ['delete', 'tc-task-daily-001', '--date', '2026-02-26', '--permanent']],
  ])('%s rewrites the month file and keeps them', async (_label, args) => {
    const expected = pluginOnlyView(seedState());

    const output = await run(args);

    expect(output.success).toBe(true);
    const after = await readState();
    expect((after.metadata as Record<string, unknown>).lastUpdated).not.toBe(FIXTURE_LAST_UPDATED);
    expect(pluginOnlyView(after)).toEqual(expected);
  });

  it('add leaves the month file byte-for-byte unchanged', async () => {
    const before = await readFile(join(vaultPath, STATE_PATH), 'utf-8');

    const output = await run(['add', 'New task', '--date', '2026-02-26', '--time', '10:00']);

    expect(output.success).toBe(true);
    expect(await readFile(join(vaultPath, STATE_PATH), 'utf-8')).toBe(before);
  });

  it('leaves no temp files next to the files it wrote', async () => {
    await run(['move', 'tc-task-daily-001', '--from', '2026-02-26', '--slot', '16:00-0:00']);

    expect(await readdir(join(vaultPath, 'TaskChute/Log'))).toEqual(['2026-02-state.json']);
  });
});
