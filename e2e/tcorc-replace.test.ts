import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Sandbox } from './tco';

/**
 * Loaded into tco before dist/tco.js: the process is gone, as by kill -9, once half of the new ~/.tcorc is on the disk,
 * in whichever file of the home folder tco writes it to.
 */
const PRELOAD = `
const fsp = require('node:fs/promises');
const fs = require('node:fs');
const path = require('node:path');
const { writeFile } = fsp;
fsp.writeFile = async (file, data, options) => {
  if (fs.realpathSync(path.dirname(String(file))) !== fs.realpathSync(process.env.HOME)) return writeFile(file, data, options);
  fs.writeFileSync(file, String(data).slice(0, String(data).length / 2), { flag: (options && options.flag) || 'w' });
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

  /** Runs tco until half of the new ~/.tcorc is written; the old one is still there, byte for byte. */
  const killedHalfway = (...args: string[]): void => {
    const preload = join(box.root, 'preload.cjs');
    writeFileSync(preload, PRELOAD);
    const before = readFileSync(rc(), 'utf8');

    const killed = box.runWithEnv({ NODE_OPTIONS: `--require ${preload.replaceAll('\\', '/')}` }, ...args, '--json');

    expect([killed.status === 0, killed.stdout]).toEqual([false, '']);
    expect(readFileSync(rc(), 'utf8')).toBe(before);
    // The half it leaves beside it shows that tco was killed while it wrote, not before.
    const half = readdirSync(box.home).filter(name => name !== '.tcorc').map(name => readFileSync(join(box.home, name), 'utf8'));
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

    expect(box.json('stop', taskId).body).toMatchObject({ success: true });
    expect(states()).toEqual(['done']);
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
