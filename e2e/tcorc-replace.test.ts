import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, linkSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AGAIN, IF_THERE, LOOK_FIRST, toPutBack } from '../tests/brokenTcorc';
import { Sandbox, type RunResult } from './tco';

/**
 * Loaded into tco before dist/tco.js: once half of the new ~/.tcorc is on the disk, in whichever file of the home folder tco
 * writes it to, the disk is full (FULL=1), or else the process is gone, as by kill -9.
 */
const PRELOAD = `
const fsp = require('node:fs/promises');
const fs = require('node:fs');
const path = require('node:path');
const { writeFile } = fsp;
fsp.writeFile = async (file, data, options) => {
  if (fs.realpathSync(path.dirname(String(file))) !== fs.realpathSync(process.env.HOME)) return writeFile(file, data, options);
  fs.writeFileSync(file, String(data).slice(0, String(data).length / 2), { flag: (options && options.flag) || 'w' });
  if (process.env.FULL === '1') throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
  process.kill(process.pid, 'SIGKILL');
  await new Promise(() => {});
};
`;

const itOnWindows = process.platform === 'win32' ? it : it.skip;

describe('~/.tcorc while tco writes it (CLI E2E, LEV-688)', () => {
  let box: Sandbox;
  let taskId: string;
  const rc = (): string => join(box.home, '.tcorc');
  const states = (): string[] => box.json<{ tasks: Array<{ taskId: string; state: string }> }>('list').body.tasks
    .filter(task => task.taskId === taskId).map(task => task.state);

  beforeEach(() => {
    box = new Sandbox();
    expect(box.run('init', box.vault).status).toBe(0);
    taskId = box.json<{ taskId: string }>('add', '書く途中').body.taskId;
    expect(box.json('start', taskId).status).toBe(0);
  });

  afterEach(() => box.dispose());

  /** Runs tco with PRELOAD. */
  const cutShort = (env: Record<string, string>, args: string[]): RunResult => {
    const preload = join(box.root, 'preload.cjs');
    writeFileSync(preload, PRELOAD);
    return box.runWithEnv({ NODE_OPTIONS: `--require ${preload.replaceAll('\\', '/')}`, ...env }, ...args, '--json');
  };

  /** Runs tco until half of the new ~/.tcorc is written; the old one is still there, byte for byte. */
  const killedHalfway = (...args: string[]): void => {
    const before = readFileSync(rc(), 'utf8');

    const killed = cutShort({}, args);

    expect([killed.status === 0, killed.stdout]).toEqual([false, '']);
    expect(readFileSync(rc(), 'utf8')).toBe(before);
    // The half it leaves beside it shows that tco was killed while it wrote, not before.
    const half = readdirSync(box.home).filter(name => !['.tcorc', '.tcorc.lock'].includes(name)).map(name => readFileSync(join(box.home, name), 'utf8'));
    expect(half).toEqual([expect.stringMatching(/^\{\n {2}"vaultPath": /)]);
  };

  it('keeps the deviceId, and the runs under it, when tco init is killed halfway', () => {
    expect(box.json('stop', taskId).status).toBe(0);
    expect(JSON.parse(readFileSync(rc(), 'utf8'))).toEqual({ vaultPath: box.vault, deviceId: expect.stringMatching(/^tc-dev-tco-/) });
    expect(states()).toEqual(['done']);

    killedHalfway('init', box.vault);

    expect(states()).toEqual(['done']);
  });

  it('keeps the vault path when the first tco stop is killed halfway, and the stop can be run again', () => {
    killedHalfway('stop', taskId);
    expect(readdirSync(box.home)).toContain('.tcorc.lock');

    expect(box.json('stop', taskId).body).toMatchObject({ success: true });
    expect(states()).toEqual(['done']);
    expect(readdirSync(box.home)).not.toContain('.tcorc.lock');
  });

  /** Runs tco on a full disk: it writes nothing, in the vault or the home folder, and says that ~/.tcorc is unchanged and what to do next. */
  const stoppedByFullDisk = (next: string, ...args: string[]): void => {
    const files = (): Record<string, string> => Object.fromEntries([box.vault, box.home].flatMap(folder =>
      (readdirSync(folder, { recursive: true }) as string[]).map(name => join(folder, name)).filter(path => statSync(path).isFile())
        .map(path => [path, readFileSync(path, 'latin1')])));
    const before = files();

    const stopped = cutShort({ FULL: '1' }, args);

    expect([stopped.status, JSON.parse(stopped.stdout)]).toEqual([1, {
      success: false,
      error: `${rc()} could not be written (ENOSPC: no space left on device, write). ` +
        `It is unchanged. ${IF_THERE} ${next}`,
      code: 'io_error',
    }]);
    expect(files()).toEqual(before);
  };

  it('can be told tco init again, as the error says, once the disk is no longer full', () => {
    expect(box.json('stop', taskId).status).toBe(0);
    const before = readFileSync(rc(), 'utf8');

    stoppedByFullDisk(AGAIN, 'init', box.vault);

    expect(box.json('init', box.vault).body).toMatchObject({ success: true });
    expect(readFileSync(rc(), 'utf8')).toBe(before);
    expect(states()).toEqual(['done']);
  });

  it('can be told the first tco stop again, once a look, as the error says, shows that the timer is still running', () => {
    stoppedByFullDisk(LOOK_FIRST, 'stop', taskId, '--comment', '一度だけ');

    expect(states()).toEqual(['running']);
    expect(box.json('stop', taskId, '--comment', '一度だけ').body).toMatchObject({ success: true, executionComment: '一度だけ' });
    expect(states()).toEqual(['done']);
    expect(box.json<{ executions: unknown[] }>('log').body.executions).toHaveLength(1);
  });

  describe('when a write in place fails halfway (a hard link)', () => {
    beforeEach(() => linkSync(rc(), join(box.home, 'other-name')));

    /** Runs tco on a full disk, then does by hand what the error says to do before any other tco: nothing, if it does not say. */
    const failThenPutBack = (...args: string[]): string => {
      const failed = cutShort({ FULL: '1' }, args);
      const { error } = JSON.parse(failed.stdout) as { error: string };
      expect([failed.status, error]).toEqual([1, expect.stringContaining('It may be empty or cut short now.')]);
      const json = toPutBack(error);
      if (json) writeFileSync(rc(), json);
      return error;
    };
    const saved = (): unknown => JSON.parse(readFileSync(rc(), 'utf8'));

    it.each(['the same vault', 'another vault'])('keeps the deviceId when tco init of %s is told again as the error says', which => {
      expect(box.json('stop', taskId).status).toBe(0);
      const { deviceId } = saved() as { deviceId: string };
      const vault = which === 'the same vault' ? box.vault : join(box.root, 'another');
      if (vault !== box.vault) cpSync(join(__dirname, '..', 'tests', 'fixtures', 'vault'), vault, { recursive: true });

      failThenPutBack('init', vault);

      expect(box.run('init', vault, '--json')).toMatchObject({ status: 0, stderr: '' });
      expect(saved()).toEqual({ vaultPath: vault, deviceId });
      expect(states()).toEqual(['done']);
    });

    it('lets tco today and tco log run after the first tco stop, and keeps the deviceId of the error', () => {
      const error = failThenPutBack('stop', taskId);

      const today = box.json<{ date: string; runningTasks: Array<{ taskId: string }> }>('today');
      expect([today.status, today.body.runningTasks?.map(task => task.taskId)]).toEqual([0, [taskId]]);
      expect(box.json('log', today.body.date).status).toBe(0);
      expect(box.json('stop', taskId).status).toBe(0);
      expect(saved()).toEqual({ vaultPath: box.vault, deviceId: expect.stringMatching(/^tc-dev-tco-/) });
      expect(error).toContain(`"deviceId":"${(saved() as { deviceId: string }).deviceId}"`);
      expect(states()).toEqual(['done']);
    });
  });

  /** As an editor or a virus scanner may hold it: others may read and write the file, not delete or replace it. */
  itOnWindows('is written while another process has it open and does not share its deletion', async () => {
    const holder = spawn('powershell.exe', ['-NoProfile', '-Command',
      '$f = [IO.File]::Open($env:TCORC, "Open", "Read", "ReadWrite"); [Console]::Out.WriteLine("held"); [void][Console]::In.ReadLine(); $f.Close()',
    ], { env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, TCORC: rc() }, stdio: ['pipe', 'pipe', 'inherit'] });
    try {
      const [said] = await once(holder.stdout, 'data') as [Buffer];
      expect(String(said).trim()).toBe('held');

      expect(box.json('stop', taskId).body).toMatchObject({ success: true });

      expect(JSON.parse(readFileSync(rc(), 'utf8'))).toEqual({ vaultPath: box.vault, deviceId: expect.stringMatching(/^tc-dev-tco-/) });
      expect(readdirSync(box.home)).toEqual(['.tcorc']);
    } finally {
      holder.stdin.end('\n');
      await once(holder, 'exit');
    }
  }, 60_000);
});
