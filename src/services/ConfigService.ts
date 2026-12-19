import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import type { TcoConfig } from '../types/index.js';
import { PLANNED_DEVICE_ID, type WritePlan } from '../utils/writePlan.js';
import { canWriteInPlace, permissionDenied } from '../utils/writable.js';
import { TcoError } from '../utils/tcoError.js';

const CONFIG_FILENAME = '.tcorc';

export const VAULT_NOT_CONFIGURED = 'Vault path not configured. Run `tco init` or set --vault / TCO_VAULT_PATH.';

/** Put after an error about a broken ~/.tcorc where a deviceId is needed: its own text says to remove the file. */
export const KEEP_BROKEN_TCORC = 'It holds the deviceId of tco\'s inbox: fix it rather than removing it or running tco init.';

/**
 * The inbox folder `<log>/inbox/<deviceId>/` is named after the device id, so
 * it must be one safe path segment. The plugin caps ids at 64 characters.
 */
const DEVICE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export function isValidDeviceId(value: unknown): value is string {
  return typeof value === 'string' && DEVICE_ID_RE.test(value);
}

function isDirectory(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Why an absolute path is not a vault tco can use, or null when it is: the one rule validateObsidianVaultPath and doctor share. */
export function vaultPathProblem(absPath: string): { kind: 'missing' | 'not-obsidian'; message: string } | null {
  if (!isDirectory(absPath)) return { kind: 'missing', message: `Directory does not exist: ${absPath}` };
  if (!isDirectory(resolve(absPath, '.obsidian'))) {
    return { kind: 'not-obsidian', message: `Not an Obsidian vault (no .obsidian directory): ${absPath}` };
  }
  return null;
}

/** Where the vault path came from, in priority order. */
export type VaultPathSource = '--vault' | 'TCO_VAULT_PATH' | '~/.tcorc';

export class ConfigService {
  readonly configPath: string;
  /** Under a write plan, ~/.tcorc as the planned write left it; the file itself is never written. */
  private planned: Record<string, unknown> | null = null;

  constructor(private readonly plan: WritePlan | null = null) {
    this.configPath = join(homedir(), CONFIG_FILENAME);
  }

  /** Load config from ~/.tcorc */
  async loadConfig(): Promise<TcoConfig | null> {
    if (!existsSync(this.configPath)) return null;
    try {
      const content = await readFile(this.configPath, 'utf-8');
      const raw: unknown = JSON.parse(content);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
      const record = raw as Record<string, unknown>;
      const vaultPath = Object.hasOwn(record, 'vaultPath') &&
        typeof record.vaultPath === 'string' &&
        record.vaultPath.trim().length > 0
        ? record.vaultPath.trim()
        : null;
      return vaultPath ? { vaultPath } : null;
    } catch {
      return null;
    }
  }

  /** Save config to ~/.tcorc, keeping the keys it does not set (deviceId and others). */
  async saveConfig(config: TcoConfig): Promise<void> {
    // A broken file has nothing worth keeping; `tco init` is how it gets repaired.
    const existing = await this.readRaw().catch(() => ({}));
    await this.writeRaw({ ...existing, ...config });
  }

  /** The device id tco writes execution logs under, or null if none was issued yet. */
  async loadDeviceId(): Promise<string | null> {
    const raw = await this.readRaw();
    if (raw.deviceId === undefined) return null;
    if (!isValidDeviceId(raw.deviceId)) {
      throw new TcoError('io_error', `Invalid deviceId in ${this.configPath}: expected letters, digits, "-" or "_" (max 64).`);
    }
    return raw.deviceId;
  }

  /** Read the device id from ~/.tcorc, issuing and saving `tc-dev-tco-<uuid>` on first use. */
  async getOrCreateDeviceId(): Promise<string> {
    const existing = await this.loadDeviceId();
    if (existing) return existing;
    const deviceId = this.plan ? PLANNED_DEVICE_ID : `tc-dev-tco-${randomUUID()}`;
    await this.writeRaw({ ...(await this.readRaw()), deviceId });
    return deviceId;
  }

  private async readRaw(): Promise<Record<string, unknown>> {
    if (this.planned) return { ...this.planned };
    if (!existsSync(this.configPath)) return {};
    const content = await readFile(this.configPath, 'utf-8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      throw new TcoError('io_error', `${this.configPath} is not valid JSON. Fix or remove it, then retry.`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new TcoError('io_error', `${this.configPath} must contain a JSON object.`);
    }
    return parsed as Record<string, unknown>;
  }

  private async writeRaw(config: Record<string, unknown>): Promise<void> {
    const content = JSON.stringify(config, null, 2);
    if (this.plan) {
      if (this.plan.checkAccess && !(await canWriteInPlace(this.configPath))) throw permissionDenied(this.configPath);
      this.plan.record('write', this.configPath, content);
      this.planned = config;
      return;
    }
    await mkdir(dirname(this.configPath), { recursive: true });
    await writeFile(this.configPath, content, 'utf-8');
  }

  /**
   * Resolve vault path by priority:
   * 1. CLI --vault option
   * 2. TCO_VAULT_PATH environment variable
   * 3. ~/.tcorc config file
   */
  async resolveVaultPath(cliOption?: string): Promise<string> {
    const found = await this.findVaultPath(cliOption);
    if (found) return found.path;
    throw new TcoError('not_found', VAULT_NOT_CONFIGURED);
  }

  /** The vault path and where it came from, by the same priority as resolveVaultPath; null when none is set. */
  async findVaultPath(cliOption?: string): Promise<{ path: string; source: VaultPathSource } | null> {
    if (cliOption) return { path: cliOption, source: '--vault' };

    const envPath = process.env.TCO_VAULT_PATH;
    if (envPath) return { path: envPath, source: 'TCO_VAULT_PATH' };

    const config = await this.loadConfig();
    if (config?.vaultPath) return { path: config.vaultPath, source: '~/.tcorc' };

    return null;
  }

  /** Validate that path is an existing Obsidian vault and return absolute path */
  validateObsidianVaultPath(vaultPath: string): string {
    const resolved = resolve(vaultPath);
    const problem = vaultPathProblem(resolved);
    if (problem) {
      throw new TcoError(problem.kind === 'missing' ? 'not_found' : 'invalid_argument', problem.message);
    }
    return resolved;
  }
}
