import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const CLI = join(ROOT, 'dist', 'tco.js');
const FIXTURE_VAULT = join(ROOT, 'tests', 'fixtures', 'vault');

export interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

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
    if (!existsSync(CLI)) {
      throw new Error(`${CLI} がありません。先に npm run build を実行してください（npm run test:e2e は自動で build します）。`);
    }
    this.root = mkdtempSync(join(tmpdir(), 'tco-e2e-'));
    this.vault = join(this.root, 'vault');
    this.home = join(this.root, 'home');
    cpSync(FIXTURE_VAULT, this.vault, { recursive: true });
    mkdirSync(this.home);
  }

  run(...args: string[]): RunResult {
    const result = spawnSync(process.execPath, [CLI, ...args, '--vault', this.vault], {
      cwd: this.root,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH ?? '',
        HOME: this.home,
        USERPROFILE: this.home,
        TCO_VAULT_PATH: this.vault,
        TZ: 'Asia/Tokyo',
      },
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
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
