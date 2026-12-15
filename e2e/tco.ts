import { spawn, spawnSync, type ChildProcessByStdio } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Readable } from 'node:stream';

const ROOT = resolve(__dirname, '..');
export const CLI = join(ROOT, 'dist', 'tco.js');
const FIXTURE_VAULT = join(ROOT, 'tests', 'fixtures', 'vault');

export interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Where a tco run reads and writes: a vault copy and a home folder, both throwaway. */
export interface TcoTarget {
  vault: string;
  home: string;
}

export function assertBuilt(): void {
  if (!existsSync(CLI)) {
    throw new Error(`${CLI} がありません。先に npm run build を実行してください（npm run test:e2e は自動で build します）。`);
  }
}

/**
 * Run dist/tco.js against `target` only: --vault, TCO_VAULT_PATH and HOME all
 * point into it (without HOME, ~/.tcorc's vaultPath would be read), and no other
 * runner variable is passed on.
 */
export function runTco(target: TcoTarget, args: string[], input?: string, extraEnv: Record<string, string> = {}): RunResult {
  return spawnTco(target, [...args, '--vault', target.vault], input, extraEnv);
}

/**
 * Run `args` exactly as given, nothing added after them: for a command line that
 * carries its own `--vault` and may end in `-- <operand>` (the Plan A examples of
 * `tco goal talk` / `tco project talk`). HOME and TCO_VAULT_PATH still point into `target`.
 */
export function runTcoAsWritten(target: TcoTarget, args: string[]): RunResult {
  return spawnTco(target, args);
}

/** The only environment a tco run gets: HOME, TCO_VAULT_PATH (and USERPROFILE) inside `target`, a fixed TZ. */
function tcoEnv(target: TcoTarget, extraEnv: Record<string, string>): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? '',
    HOME: target.home,
    USERPROFILE: target.home,
    TCO_VAULT_PATH: target.vault,
    TCO_DISABLE_LIVE_URI: '1',
    TZ: TCO_TZ,
    ...extraEnv,
  };
}

function spawnTco(target: TcoTarget, args: string[], input?: string, extraEnv: Record<string, string> = {}): RunResult {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd: target.home,
    encoding: 'utf8',
    input,
    env: tcoEnv(target, extraEnv),
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** A tco that starts now, its output on pipes the caller reads. `cli` is another build of tco to run instead. */
export function startTco(
  target: TcoTarget, args: string[], extraEnv: Record<string, string> = {}, cli = CLI,
): ChildProcessByStdio<null, Readable, Readable> {
  return spawn(process.execPath, [cli, ...args, '--vault', target.vault], {
    cwd: target.home,
    env: tcoEnv(target, extraEnv),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/**
 * runTco without waiting: the run starts now and the promise settles when it exits, so several runs can be
 * under way at once (spawnSync would run them one after another). `cli` is as in startTco.
 */
export function runTcoAsync(target: TcoTarget, args: string[], extraEnv: Record<string, string> = {}, cli = CLI): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = startTco(target, args, extraEnv, cli);
    const stdout: string[] = [];
    const stderr: string[] = [];
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => stdout.push(chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => stderr.push(chunk));
    child.on('error', reject);
    child.on('close', status => resolve({ status, stdout: stdout.join(''), stderr: stderr.join('') }));
  });
}

/** The time zone tco runs in; the plugin E2E starts Obsidian in the same one so both agree on "today". */
export const TCO_TZ = 'Asia/Tokyo';

/**
 * 一時フォルダに見本 Vault を複製し、そこだけを向いた tco を動かす。
 * 本物の Vault に届かないよう、--vault・TCO_VAULT_PATH・HOME の三つとも一時フォルダに向ける
 * （HOME を向けないと ~/.tcorc の vaultPath が読まれる）。
 */
export class Sandbox {
  readonly root: string;
  readonly vault: string;
  readonly home: string;

  constructor() {
    assertBuilt();
    this.root = mkdtempSync(join(tmpdir(), 'tco-e2e-'));
    this.vault = join(this.root, 'vault');
    this.home = join(this.root, 'home');
    cpSync(FIXTURE_VAULT, this.vault, { recursive: true });
    mkdirSync(this.home);
  }

  run(...args: string[]): RunResult {
    return runTco(this, args);
  }

  /** Run with extra environment variables (TCO_READONLY and the like) on top of the sandbox's. */
  runWithEnv(env: Record<string, string>, ...args: string[]): RunResult {
    return runTco(this, args, undefined, env);
  }

  json<T = Record<string, unknown>>(...args: string[]): { status: number | null; body: T } {
    const result = this.run(...args, '--json');
    return { status: result.status, body: JSON.parse(result.stdout) as T };
  }

  path(...segments: string[]): string {
    return join(this.vault, ...segments);
  }

  dispose(): void {
    rmSync(this.root, { recursive: true, force: true });
  }
}
