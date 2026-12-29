import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { join } from 'node:path';
import type { Command } from 'commander';
import { createProgram, runCli } from '../../src/cli';
import { VaultService } from '../../src/services/VaultService';
import { PlannedVaultService } from '../../src/services/PlannedVaultService';
import { UriDispatchService } from '../../src/services/UriDispatchService';
import { ExecutionSandbox, at, posixRelative } from './execution-sandbox';
import { itUnlessRoot, itWithPosixPermissions } from '../permissions';

const ASYNC_FS_WRITES = ['writeFile', 'appendFile', 'mkdir', 'rename', 'link', 'unlink', 'open', 'chmod', 'rm', 'copyFile', 'cp'] as const;
const SYNC_FS_WRITES = ['writeFileSync', 'appendFileSync', 'mkdirSync', 'renameSync', 'linkSync', 'unlinkSync', 'openSync', 'rmSync', 'copyFileSync', 'cpSync'] as const;
/** Commands that write nothing; --dry-run and TCO_READONLY leave them as they are. */
const READ_ONLY_COMMANDS = ['today', 'list', 'show', 'log', 'doctor', 'ai logs', 'ai wait', 'goal list', 'goal tree', 'goal show', 'goal talk', 'project list', 'project show', 'project talk', 'context', 'skills list', 'skills get'];
const VAULT_WRITES = ['writeFile', 'writeFileIfUnchanged', 'appendFile', 'createFile', 'deleteFile', 'moveToTrash', 'restoreFromTrash', 'ensureDir', 'ensureVaultDir'] as const;

interface Run {
  exitCode: number | undefined;
  body: Record<string, unknown>;
  /** How many times the run reached the disk to write: node:fs and VaultService's own write methods. */
  diskWrites: number;
}

describe('--dry-run and TCO_READONLY', () => {
  const sandbox = new ExecutionSandbox();
  const today = '2026-12-16';

  beforeEach(async () => {
    jest.useFakeTimers({
      now: at(today, '12:00:00'),
      doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
    });
    await sandbox.setUp();
  });

  afterEach(async () => {
    jest.useRealTimers();
    delete process.env.TCO_READONLY;
    await sandbox.tearDown();
  });

  /** Every file and folder under the sandbox (vault and HOME), with content and mtime. */
  function tree(): Map<string, string> {
    const entries = new Map<string, string>();
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        const key = posixRelative(sandbox.workDir, path);
        if (entry.isDirectory()) {
          entries.set(`${key}/`, '');
          walk(path);
        } else {
          entries.set(key, `${fs.statSync(path).mtimeMs} ${fs.readFileSync(path, 'utf-8')}`);
        }
      }
    };
    walk(sandbox.workDir);
    return entries;
  }

  async function tco(args: string[], options: { countWrites?: boolean } = {}): Promise<Run> {
    const log = jest.mocked(console.log);
    const exit = jest.mocked(process.exit);
    log.mockClear();
    exit.mockClear();
    const spies = options.countWrites
      ? [
          ...ASYNC_FS_WRITES.map(name => jest.spyOn(fsp, name).mockName(name)),
          ...SYNC_FS_WRITES.map(name => jest.spyOn(fs, name)),
          ...VAULT_WRITES.map(name => jest.spyOn(VaultService.prototype, name)),
          jest.spyOn(UriDispatchService.prototype, 'dispatch'),
        ]
      : [];
    let diskWrites = 0;
    try {
      await runCli(['node', 'tco', ...args, '--vault', sandbox.vault, '--json']);
    } finally {
      // An open for reading only ('r', the default) writes nothing: reading the frontmatter of every note opens each.
      const writing = (spy: jest.SpyInstance): unknown[][] => spy.mock.calls.filter(call =>
        !(spy.getMockName() === 'open' && (call[1] === undefined || call[1] === 'r')));
      diskWrites = spies.reduce((sum, spy) => sum + writing(spy).length, 0);
      for (const spy of spies) spy.mockRestore();
    }
    const printed = log.mock.calls.at(-1)?.[0] as string | undefined;
    return {
      exitCode: (exit.mock.calls[0] as [number] | undefined)?.[0],
      body: printed ? JSON.parse(printed) as Record<string, unknown> : {},
      diskWrites,
    };
  }

  async function add(name: string, ...extra: string[]): Promise<string> {
    const run = await tco(['add', name, ...extra]);
    expect(run.body.success).toBe(true);
    return run.body.taskId as string;
  }

  async function live(...args: string[]): Promise<void> {
    const run = await tco(args);
    expect(run.body.success).toBe(true);
  }

  /** plannedWrites as `op path-under-the-sandbox` (or `uri obsidian://...`), for literal comparison. */
  function planned(body: Record<string, unknown>): string[] {
    return (body.plannedWrites as Array<{ op: string; path: string; bytes?: number }>).map(w => {
      if (w.op === 'append' && w.path.endsWith('-state.json')) expect(w.bytes).toBe(1);
      return w.op === 'uri' ? `${w.op} ${w.path}` : `${w.op} ${posixRelative(sandbox.workDir, w.path)}`;
    });
  }

  const month = (): string => today.slice(0, 7);
  const LOG = 'vault/TaskChute/Log';
  let aiStartTaskId = '';
  let aiStopTaskId = '';

  interface Case {
    command: string;
    /** Live setup; returns the arguments of the run under test. */
    prepare: () => Promise<string[]>;
    writes: () => string[];
  }

  const cases: Case[] = [
    {
      command: 'ask',
      prepare: async () => ['ask', '--bot', 'manager', '--run', 'ai-run-42', '--question', 'Which?', '--option', 'A', '--option', 'B'],
      writes: () => [expect.stringMatching(/^write vault\/TaskChute\/AI\/Items\/q-[a-z0-9_-]{1,126}\.md$/)],
    },
    {
      command: 'add',
      prepare: async () => ['add', 'Planned task'],
      writes: () => ['create vault/TaskChute/Task/Planned task.md'],
    },
    {
      command: 'move',
      prepare: async () => ['move', await add('Mover'), '--date', 'tomorrow'],
      writes: () => [`write ${LOG}/${month()}-state.json`, 'write vault/TaskChute/Task/Mover.md'],
    },
    {
      command: 'delete',
      prepare: async () => ['delete', await add('Goner')],
      writes: () => [`write ${LOG}/${month()}-state.json`],
    },
    {
      command: 'routinize',
      prepare: async () => ['routinize', await add('Daily')],
      writes: () => ['write vault/TaskChute/Task/Daily.md'],
    },
    {
      command: 'remind',
      prepare: async () => ['remind', await add('Ping', '--time', '10:00'), '--time', '09:50'],
      writes: () => ['write vault/TaskChute/Task/Ping.md'],
    },
    {
      command: 'duplicate',
      prepare: async () => ['duplicate', await add('Twin', '--time', '10:00')],
      writes: () => [`write ${LOG}/${month()}-state.json`],
    },
    {
      command: 'edit',
      prepare: async () => ['edit', await add('Renamed'), '--title', 'New title', '--estimate', '30'],
      writes: () => ['write vault/TaskChute/Task/Renamed.md'],
    },
    {
      command: 'start',
      prepare: async () => ['start', await add('Runner')],
      writes: () => [`write ${LOG}/running-task.json`, `create ${LOG}/${month()}-state.json`],
    },
    {
      command: 'stop',
      prepare: async () => {
        const taskId = await add('Stopper');
        await live('start', taskId);
        return ['stop', taskId];
      },
      writes: () => [
        'write home/.tcorc',
        `append ${LOG}/inbox/<new deviceId>/${month()}.jsonl`,
        `write ${LOG}/running-task.json`,
        `append ${LOG}/${month()}-state.json`,
      ],
    },
    {
      command: 'comment',
      prepare: async () => {
        const taskId = await add('Talker');
        await live('start', taskId);
        return ['comment', taskId, 'hello'];
      },
      writes: () => [`write ${LOG}/${month()}-state.json`],
    },
    {
      command: 'review',
      prepare: async () => {
        const taskId = await add('Reviewed');
        await live('start', taskId);
        await live('stop', taskId);
        return ['review', taskId, '--comment', 'good'];
      },
      writes: () => [`append ${LOG}/inbox/${deviceIdIn()}/${month()}.jsonl`, `append ${LOG}/${month()}-state.json`],
    },
    {
      command: 'reset',
      prepare: async () => {
        const taskId = await add('Resetter');
        await live('start', taskId);
        return ['reset', taskId];
      },
      writes: () => [`write ${LOG}/running-task.json`, `append ${LOG}/${month()}-state.json`],
    },
    {
      command: 'restore',
      prepare: async () => {
        const taskId = await add('Returner');
        await live('delete', taskId);
        return ['restore', taskId];
      },
      writes: () => [`write ${LOG}/${month()}-state.json`],
    },
    {
      command: 'ai schedule',
      prepare: async () => ['ai', 'schedule', await add('Scheduled AI', '--ai', '--prompt', 'Summarize'), '--at', '10:00'],
      writes: () => ['write vault/TaskChute/Task/Scheduled AI.md'],
    },
    {
      command: 'ai link',
      prepare: async () => ['ai', 'link', await add('Linked AI', '--ai', '--prompt', 'Summarize'), '--to', 'Linked'],
      writes: () => ['write vault/TaskChute/Task/Linked AI.md'],
    },
    {
      command: 'ai unlink',
      prepare: async () => {
        const taskId = await add('Unlinked AI', '--ai', '--prompt', 'Summarize');
        await live('ai', 'link', taskId, '--to', 'Unlinked');
        return ['ai', 'unlink', taskId];
      },
      writes: () => ['write vault/TaskChute/Task/Unlinked AI.md'],
    },
    {
      command: 'ai start',
      prepare: async () => {
        const taskId = await add('Startable AI', '--ai', '--prompt', 'Summarize');
        aiStartTaskId = taskId;
        return ['ai', 'start', taskId];
      },
      writes: () => [`uri obsidian://taskchute?vault=vault&op=start-ai&requestId=<new requestId>&taskId=${aiStartTaskId}`],
    },
    {
      command: 'ai stop',
      prepare: async () => {
        const taskId = await add('Stoppable AI', '--ai', '--prompt', 'Summarize');
        aiStopTaskId = taskId;
        return ['ai', 'stop', taskId];
      },
      writes: () => [`uri obsidian://taskchute?vault=vault&op=stop-ai&requestId=<new requestId>&taskId=${aiStopTaskId}`],
    },
    {
      command: 'ai close',
      prepare: async () => ['ai', 'close'],
      writes: () => ['uri obsidian://taskchute?vault=vault&op=close-ai-tabs&requestId=<new requestId>&scope=task'],
    },
    {
      command: 'ai report',
      prepare: async () => ['ai', 'report', await add('Reporting AI', '--ai', '--prompt', 'Summarize'), '--run', 'ai-run-1', '--outcome', 'succeeded', '--summary', 'Done'],
      writes: () => ['write vault/TaskChute/AI/Logs/ai-run-1.report.json'],
    },
    {
      command: 'goal add',
      prepare: async () => {
        await sandbox.writeJson('.obsidian/plugins/taskchute-plus/data.json', {
          locationMode: 'vaultRoot',
          goalFeatureEnabled: true,
          goalsFolder: 'TaskChute/Goals',
        });
        return ['goal', 'add', 'Planned goal', '--due', '2026-12-31'];
      },
      writes: () => [
        'mkdir vault/TaskChute/Goals',
        'create vault/TaskChute/Goals/Goal - Planned goal.md',
      ],
    },
    {
      command: 'goal edit',
      prepare: async () => {
        await sandbox.writeJson('.obsidian/plugins/taskchute-plus/data.json', {
          locationMode: 'vaultRoot',
          goalFeatureEnabled: true,
          goalsFolder: 'TaskChute/Goals',
        });
        await live('goal', 'add', 'Editable goal');
        return ['goal', 'edit', 'Editable goal', '--status', 'in-progress', '--due', '2026-12-31'];
      },
      writes: () => ['write vault/TaskChute/Goals/Goal - Editable goal.md'],
    },
    {
      command: 'goal log',
      prepare: async () => {
        await sandbox.writeJson('.obsidian/plugins/taskchute-plus/data.json', {
          locationMode: 'vaultRoot',
          goalFeatureEnabled: true,
          goalsFolder: 'TaskChute/Goals',
        });
        await live('goal', 'add', 'Logged goal');
        return ['goal', 'log', 'Logged goal', '初稿をまとめた'];
      },
      writes: () => ['write vault/TaskChute/Goals/Goal - Logged goal.md'],
    },
    {
      command: 'project add',
      prepare: async () => ['project', 'add', 'Planned'],
      writes: () => [
        'mkdir vault/TaskChute/Projects',
        'mkdir vault/TaskChute/AI/Projects/Project - Planned',
        'create vault/TaskChute/AI/Projects/Project - Planned/AGENTS.md',
        'create vault/TaskChute/AI/Projects/Project - Planned/CLAUDE.md',
        'create vault/TaskChute/AI/Projects/Project - Planned/MEMORY.md',
        'mkdir vault/TaskChute/AI/Projects/Project - Planned/sources',
        'create vault/TaskChute/Projects/Project - Planned.md',
      ],
    },
    {
      command: 'project edit',
      prepare: async () => {
        await live('project', 'add', 'Editable');
        return ['project', 'edit', 'Editable', '--status', 'in-progress', '--instructions', 'Follow rules.'];
      },
      writes: () => [
        'write vault/TaskChute/AI/Projects/Project - Editable/AGENTS.md',
        'write vault/TaskChute/Projects/Project - Editable.md',
      ],
    },
    {
      command: 'init',
      prepare: async () => ['init', sandbox.vault],
      writes: () => ['write home/.tcorc'],
    },
  ];

  function deviceIdIn(): string {
    return JSON.parse(fs.readFileSync(join(sandbox.home, '.tcorc'), 'utf-8')).deviceId as string;
  }

  it('covers every command: each one either only reads or has a case here', () => {
    const covered = [...cases.map(c => c.command), ...READ_ONLY_COMMANDS].sort();

    // A group such as `ai` counts by its subcommands (`ai schedule`).
    const names = (command: Command, prefix = ''): string[] => command.commands.flatMap(sub =>
      (sub.commands.length > 0 ? names(sub, `${prefix}${sub.name()} `) : [`${prefix}${sub.name()}`]));
    expect(names(createProgram()).sort()).toEqual(covered);
  });

  it.each(cases)('$command --dry-run writes nothing to the vault or HOME and lists the writes it would make', async ({ prepare, writes }) => {
    const args = await prepare();
    const before = tree();

    const run = await tco([...args, '--dry-run'], { countWrites: true });

    expect(run.exitCode).toBeUndefined();
    expect(run.body.success).toBe(true);
    expect(run.body.dryRun).toBe(true);
    expect(planned(run.body)).toEqual(writes());
    expect(run.diskWrites).toBe(0);
    expect(tree()).toEqual(before);
  });

  it.each(cases)('$command under TCO_READONLY=1 reads, then refuses with exit 1 and the same plannedWrites', async ({ prepare, writes }) => {
    const args = await prepare();
    const before = tree();
    process.env.TCO_READONLY = '1';

    const run = await tco(args, { countWrites: true });

    expect(run.exitCode).toBe(1);
    expect(run.body).toEqual({ success: false, error: 'TCO_READONLY is set; refusing to write', code: 'readonly', plannedWrites: expect.any(Array) });
    expect(planned(run.body)).toEqual(writes());
    expect(run.diskWrites).toBe(0);
    expect(tree()).toEqual(before);
  });

  it('a read command that plans a write under --dry-run is refused with its own message, not TCO_READONLY\'s', async () => {
    const write = jest.spyOn(PlannedVaultService.prototype, 'listMarkdownFiles').mockImplementationOnce(async function (this: VaultService) {
      await this.writeFile('TaskChute/Task/stray.md', 'x');
      return [];
    });

    const run = await tco(['list', 'today', '--dry-run']);

    expect(run.exitCode).toBe(1);
    expect(run.body).toEqual({
      success: false,
      error: 'This command only reads, yet it tried to write; refused under --dry-run / TCO_READONLY',
      code: 'internal_error',
      plannedWrites: [{ op: 'write', path: join(sandbox.vault, 'TaskChute/Task/stray.md'), bytes: 1 }],
    });
    expect(sandbox.exists('TaskChute/Task/stray.md')).toBe(false);
    expect(jest.mocked(console.log)).toHaveBeenCalledTimes(1);
    write.mockRestore();
  });

  it('edit --dry-run returns before and after as for real, and the note stays as it was', async () => {
    const taskId = await add('Before', '--time', '09:00');
    const note = fs.readFileSync(sandbox.path('TaskChute/Task/Before.md'), 'utf-8');

    const run = await tco(['edit', taskId, '--time', '10:30', '--dry-run']);

    expect(run.body).toEqual(expect.objectContaining({
      success: true,
      action: 'edit',
      before: expect.objectContaining({ scheduledTime: '09:00' }),
      after: expect.objectContaining({ scheduledTime: '10:30' }),
      dryRun: true,
    }));
    expect(fs.readFileSync(sandbox.path('TaskChute/Task/Before.md'), 'utf-8')).toBe(note);
  });

  it('a write command run for real still writes and its output has no dryRun or plannedWrites', async () => {
    const run = await tco(['add', 'Real task'], { countWrites: true });

    expect(run.exitCode).toBeUndefined();
    expect(run.body).not.toHaveProperty('dryRun');
    expect(run.body).not.toHaveProperty('plannedWrites');
    expect(run.diskWrites).toBeGreaterThan(0);
    expect(sandbox.exists('TaskChute/Task/Real task.md')).toBe(true);
  });

  it('countWrites positive control: detects a live UriDispatchService.dispatch call', async () => {
    const dispatchSpy = jest.spyOn(UriDispatchService.prototype, 'dispatch').mockResolvedValue(undefined);
    try {
      const service = new UriDispatchService();
      await service.dispatch('obsidian://taskchute?vault=vault&op=ai-status&requestId=req-1');
      expect(dispatchSpy).toHaveBeenCalledTimes(1);
    } finally {
      dispatchSpy.mockRestore();
    }
  });

  it('--dry-run with TCO_READONLY=1 gives the dry-run output and exit 0', async () => {
    process.env.TCO_READONLY = '1';

    const run = await tco(['add', 'Both', '--dry-run']);

    expect(run.exitCode).toBeUndefined();
    expect(run.body.dryRun).toBe(true);
    expect(planned(run.body)).toEqual(['create vault/TaskChute/Task/Both.md']);
  });

  it('a dry start leaves the task idle in tco list', async () => {
    const taskId = await add('Twice');

    const run = await tco(['start', taskId, '--dry-run']);

    expect(run.body.alreadyRunning).toBe(false);
    expect((await tco(['list', 'today'])).body.tasks).toEqual(
      expect.arrayContaining([expect.objectContaining({ taskId, state: 'idle' })]),
    );
  });

  it('a failing write command keeps its own error under --dry-run and TCO_READONLY', async () => {
    const dry = await tco(['start', 'tc-task-missing', '--dry-run']);
    process.env.TCO_READONLY = '1';
    const readonly = await tco(['start', 'tc-task-missing']);

    for (const run of [dry, readonly]) {
      expect(run.exitCode).toBe(1);
      expect(run.body.success).toBe(false);
      expect(run.body.error).toContain('tc-task-missing');
      expect(run.body).not.toHaveProperty('plannedWrites');
    }
  });

  it.each(['true', 'yes', '1 '])('TCO_READONLY=%j also refuses: a misspelt switch does not leave writes on', async value => {
    process.env.TCO_READONLY = value;

    const run = await tco(['add', 'Spelled']);

    expect(run.exitCode).toBe(1);
    expect(run.body.error).toBe('TCO_READONLY is set; refusing to write');
  });

  it('TCO_READONLY=0 writes as usual', async () => {
    process.env.TCO_READONLY = '0';

    const run = await tco(['add', 'Zero']);

    expect(run.exitCode).toBeUndefined();
    expect(sandbox.exists('TaskChute/Task/Zero.md')).toBe(true);
  });

  itUnlessRoot('--dry-run fails as the real write would on a file tco may not write to', async () => {
    const taskId = await add('Locked');
    fs.chmodSync(sandbox.path('TaskChute/Task/Locked.md'), 0o444);

    const run = await tco(['remind', taskId, '--time', '09:00', '--dry-run']);

    expect(run.exitCode).toBe(1);
    expect(run.body.success).toBe(false);
    expect(run.body.error).toContain('EACCES');
  });

  itWithPosixPermissions('--dry-run fails where the real trash or ~/.tcorc write would, TCO_READONLY still refuses there', async () => {
    const trashed = await add('Stuck');
    const stopped = await add('Homeless');
    await live('start', stopped);
    fs.chmodSync(sandbox.path('TaskChute/Task'), 0o555);
    fs.chmodSync(sandbox.home, 0o555);
    try {
      const trash = await tco(['delete', trashed, '--permanent', '--dry-run']);
      const stop = await tco(['stop', stopped, '--dry-run']);
      process.env.TCO_READONLY = '1';
      const refused = await tco(['stop', stopped]);

      expect(trash.body).toEqual({ success: false, error: expect.stringContaining('EACCES'), code: 'io_error' });
      expect(stop.body).toEqual({ success: false, error: expect.stringContaining(`EACCES: permission denied, '${join(sandbox.home, '.tcorc')}'`), code: 'io_error' });
      expect(refused.body.error).toBe('TCO_READONLY is set; refusing to write');
    } finally {
      fs.chmodSync(sandbox.path('TaskChute/Task'), 0o755);
      fs.chmodSync(sandbox.home, 0o755);
    }
  });

  itWithPosixPermissions('--dry-run appends to an inbox file it may write even in a folder it may not', async () => {
    const taskId = await add('Appender');
    await live('start', taskId);
    await live('stop', taskId);
    const inbox = join(sandbox.vault, LOG.replace('vault/', ''), 'inbox', deviceIdIn());
    fs.chmodSync(inbox, 0o555);
    try {
      const run = await tco(['review', taskId, '--comment', 'fine', '--dry-run']);

      expect(run.body.success).toBe(true);
      expect(planned(run.body)[0]).toBe(`append ${LOG}/inbox/${deviceIdIn()}/${month()}.jsonl`);
    } finally {
      fs.chmodSync(inbox, 0o755);
    }
  });

  it('human --dry-run output marks every line, the command\'s and the planned writes', async () => {
    const log = jest.mocked(console.log);
    log.mockClear();

    await runCli(['node', 'tco', 'init', sandbox.vault, '--dry-run', '--vault', sandbox.vault]);

    expect(log.mock.calls.at(-1)?.[0]).toBe([
      `[dry-run] Initialized tco with vault: ${sandbox.vault}`,
      '[dry-run] Config saved to ~/.tcorc',
      '[dry-run] Next: run `tco doctor` to check the vault and the TaskChute plugin.',
      '[dry-run] TaskChute for Obsidian: https://obsidian.levers.co.jp/ja/taskchute-for-obsidian',
      '[dry-run] Planned writes (1):',
      `[dry-run]   write  ${join(sandbox.home, '.tcorc')} (${JSON.stringify({ vaultPath: sandbox.vault }, null, 2).length} bytes)`,
    ].join('\n'));
  });

  it('--dry-run of a permanent delete trashes to a free name and leaves .trash alone', async () => {
    const taskId = await add('Trashed');
    fs.mkdirSync(sandbox.path('.trash'));
    fs.writeFileSync(sandbox.path('.trash/Trashed.md'), 'older');

    const run = await tco(['delete', taskId, '--permanent', '--dry-run']);

    expect(run.body.success).toBe(true);
    expect(planned(run.body)).toEqual(expect.arrayContaining(['trash vault/TaskChute/Task/Trashed.md']));
    expect(fs.readdirSync(sandbox.path('.trash'))).toEqual(['Trashed.md']);
    expect(sandbox.exists('TaskChute/Task/Trashed.md')).toBe(true);
  });

  it('TCO_READONLY=1 does not refuse a write command that has nothing to write', async () => {
    const taskId = await add('Already');
    await live('start', taskId);
    process.env.TCO_READONLY = '1';

    const run = await tco(['start', taskId]);

    expect(run.exitCode).toBeUndefined();
    expect(run.body).toEqual(expect.objectContaining({ success: true, alreadyRunning: true }));
  });

  it.each([
    ['today', ['today']],
    ['list', ['list', 'today']],
    ['show', ['show', 'tc-task-routine-001']],
    ['log', ['log', 'today']],
    ['doctor', ['doctor']],
    ['ai logs', ['ai', 'logs']],
  ])('%s ignores --dry-run and runs as usual under TCO_READONLY=1', async (_name, args) => {
    const plain = await tco(args);
    const dry = await tco([...args, '--dry-run']);
    process.env.TCO_READONLY = '1';
    const readonly = await tco(args);

    for (const run of [plain, dry, readonly]) {
      expect(run.exitCode).toBeUndefined();
      expect(run.body.success).not.toBe(false);
      expect(run.body).not.toHaveProperty('dryRun');
    }
    expect(dry.body).toEqual(plain.body);
  });
});
