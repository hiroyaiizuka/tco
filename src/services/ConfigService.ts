import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import type { TcoConfig } from '../types/index.js';

const CONFIG_FILENAME = '.tcorc';

/**
 * The inbox folder `<log>/inbox/<deviceId>/` is named after the device id, so
 * it must be one safe path segment. The plugin caps ids at 64 characters.
 */
const DEVICE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export function isValidDeviceId(value: unknown): value is string {
  return typeof value === 'string' && DEVICE_ID_RE.test(value);
}

export class ConfigService {
  private configPath: string;

  constructor() {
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
      throw new Error(`Invalid deviceId in ${this.configPath}: expected letters, digits, "-" or "_" (max 64).`);
    }
    return raw.deviceId;
  }

  /** Read the device id from ~/.tcorc, issuing and saving `tc-dev-tco-<uuid>` on first use. */
  async getOrCreateDeviceId(): Promise<string> {
    const existing = await this.loadDeviceId();
    if (existing) return existing;
    const deviceId = `tc-dev-tco-${randomUUID()}`;
    await this.writeRaw({ ...(await this.readRaw()), deviceId });
    return deviceId;
  }

  private async readRaw(): Promise<Record<string, unknown>> {
    if (!existsSync(this.configPath)) return {};
    const content = await readFile(this.configPath, 'utf-8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      throw new Error(`${this.configPath} is not valid JSON. Fix or remove it, then retry.`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`${this.configPath} must contain a JSON object.`);
    }
    return parsed as Record<string, unknown>;
  }

  private async writeRaw(config: Record<string, unknown>): Promise<void> {
    await mkdir(dirname(this.configPath), { recursive: true });
    await writeFile(this.configPath, JSON.stringify(config, null, 2), 'utf-8');
  }

  /**
   * Resolve vault path by priority:
   * 1. CLI --vault option
   * 2. TCO_VAULT_PATH environment variable
   * 3. ~/.tcorc config file
   */
  async resolveVaultPath(cliOption?: string): Promise<string> {
    if (cliOption) return cliOption;

    const envPath = process.env.TCO_VAULT_PATH;
    if (envPath) return envPath;

    const config = await this.loadConfig();
    if (config?.vaultPath) return config.vaultPath;

    throw new Error(
      'Vault path not configured. Run `tco init` or set --vault / TCO_VAULT_PATH.',
    );
  }

  /** Validate that path is an existing Obsidian vault and return absolute path */
  validateObsidianVaultPath(vaultPath: string): string {
    const resolved = resolve(vaultPath);
    if (!existsSync(resolved)) {
      throw new Error(`Directory does not exist: ${resolved}`);
    }
    if (!statSync(resolved).isDirectory()) {
      throw new Error(`Directory does not exist: ${resolved}`);
    }

    const obsidianPath = resolve(resolved, '.obsidian');
    if (!existsSync(obsidianPath)) {
      throw new Error(`Not an Obsidian vault (no .obsidian directory): ${resolved}`);
    }
    if (!statSync(obsidianPath).isDirectory()) {
      throw new Error(`Not an Obsidian vault (no .obsidian directory): ${resolved}`);
    }
    return resolved;
  }
}
