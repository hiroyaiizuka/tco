import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import type { TcoConfig } from '../types/index.js';
import { PLANNED_DEVICE_ID, type WritePlan } from '../utils/writePlan.js';
import { canWriteInPlace, permissionDenied } from '../utils/writable.js';
import { TcoError } from '../utils/tcoError.js';
import { isMissing } from '../utils/unreadable.js';
import { isObject } from '../utils/object.js';
import { isUtf8 } from '../utils/utf8.js';
import { PathService } from './PathService.js';
import { SettingsService } from './SettingsService.js';
import { VaultService } from './VaultService.js';

const CONFIG_FILENAME = '.tcorc';

export const VAULT_NOT_CONFIGURED = 'Vault path not configured. Run `tco init` or set --vault / TCO_VAULT_PATH.';

/** Ends every error about a ~/.tcorc tco cannot use: without its deviceId, tco no longer reads the inbox it wrote. */
const KEEP_BROKEN_TCORC = 'It holds the deviceId of tco\'s inbox: fix it rather than removing it or running tco init. ' +
  'The deviceId is the name of its tc-dev-tco-... folder under inbox/ in the vault\'s TaskChute log folder.';

/** Put after such an error where it is why no vault path is known. */
export const NAME_VAULT_MEANWHILE = 'Until then, name the vault with --vault or TCO_VAULT_PATH.';

/**
 * The inbox folder `<log>/inbox/<deviceId>/` is named after the device id, so
 * it must be one safe path segment. The plugin caps ids at 64 characters.
 */
const DEVICE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export function isValidDeviceId(value: unknown): value is string {
  return typeof value === 'string' && DEVICE_ID_RE.test(value);
}

const ISSUED_ID_PREFIX = 'tc-dev-tco-';

/** The item as tco writes it, with an id getOrCreateDeviceId issues: the prefix and one whole randomUUID(). */
const ISSUED_ITEM_RE = /"deviceId"\s*:\s*"(tc-dev-tco-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})"/;

const textOf = (bytes: Buffer): string => bytes.toString('utf-8').replace(/^\uFEFF/, '');

/** How many objects are open at the end of `text`, leaving out the braces in its strings. */
function openObjects(text: string): number {
  const bare = text.replace(/"(?:[^"\\]|\\.)*"/g, '');
  return bare.split('{').length - bare.split('}').length;
}

/**
 * The deviceId that a ~/.tcorc which is not a JSON object still shows. `found`: the text names one, once, as tco's own
 * item (not one inside another object). `unclear`: it names one in any other way. `unseen`: the text itself cannot be
 * read (not UTF-8, or NULs as in UTF-16), so that it names none says nothing. `none`: there is none.
 */
function deviceIdLeftIn(bytes: Buffer): { left: 'found'; deviceId: string } | { left: 'unclear' | 'unseen' | 'none' } {
  const text = textOf(bytes);
  const keys = text.split('deviceId').length - 1;
  const ids = text.split(ISSUED_ID_PREFIX).length - 1;
  if (keys + ids === 0) return { left: isUtf8(bytes) && !text.includes('\0') ? 'none' : 'unseen' };
  const item = ISSUED_ITEM_RE.exec(text);
  return item && keys === 1 && ids === 1 && openObjects(text.slice(0, item.index)) <= 1
    ? { left: 'found', deviceId: item[1] }
    : { left: 'unclear' };
}

/** What a message says of the inboxes tco wrote in a vault (`<log>/inbox/tc-dev-tco-...`); null when there is none. */
async function tcoInboxesIn(vaultPath: string): Promise<string | null> {
  try {
    const vault = new VaultService(vaultPath);
    const settings = await new SettingsService(vault).loadSettings();
    const inbox = `${new PathService(settings, vault).getLogDataPath()}/inbox`;
    const names = (await vault.listEntries(inbox) ?? [])
      .filter(({ name, folder }) => folder && name.startsWith(ISSUED_ID_PREFIX) && isValidDeviceId(name))
      .map(({ name }) => name)
      .sort();
    return names.length > 0 ? `${inbox}/ has ${names.join(', ')}` : null;
  } catch (err) {
    return `the inbox folders cannot be listed (${(err as Error).message})`;
  }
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

  /** Load config from ~/.tcorc; null when it names no vault, and when it cannot be used (resolveVaultPath says which). */
  async loadConfig(): Promise<TcoConfig | null> {
    const raw = await this.readRaw().catch(() => null);
    const vaultPath = typeof raw?.vaultPath === 'string' ? raw.vaultPath.trim() : '';
    return vaultPath ? { vaultPath } : null;
  }

  /**
   * Save config to ~/.tcorc, keeping the keys it does not set (deviceId and others). A file that is not a JSON object is
   * written anew with the deviceId its text still shows, and left as it is, with an error, when that is not certain.
   * Returns a line for the user when it held none while the vault has inboxes that this computer's tco may have written.
   */
  async saveConfig(config: TcoConfig): Promise<string | null> {
    const current = await this.read();
    if ('record' in current) {
      await this.writeRaw({ ...current.record, ...config });
      return null;
    }
    const found = deviceIdLeftIn(current.bytes);
    if (found.left === 'found') {
      await this.writeRaw({ ...config, deviceId: found.deviceId });
      return null;
    }
    const inboxes = await tcoInboxesIn(config.vaultPath);
    if (found.left !== 'none') {
      const why = found.left === 'unclear'
        ? 'It names a deviceId, but tco cannot tell for certain which'
        : 'It is not plain UTF-8 text, so tco cannot tell whether it holds a deviceId';
      throw new TcoError('io_error', `${current.problem} ${why}; nothing was written. ` +
        'Fix it by hand as {"vaultPath": "...", "deviceId": "tc-dev-tco-..."}, then retry. The deviceId is the name of the folder that ' +
        `this computer's tco writes under inbox/ in the vault's TaskChute log folder. In this vault, ${inboxes ?? 'there is none'}.`);
    }
    await this.writeRaw({ ...config });
    return inboxes && `Note: ${current.problem} No deviceId is left in it, so tco will start a new inbox. In this vault, ${inboxes}. ` +
      `If this computer's tco wrote one of them, add its name to ${this.configPath} as "deviceId", or tco will not read it.`;
  }

  /** The device id tco writes execution logs under, or null if none was issued yet. */
  async loadDeviceId(): Promise<string | null> {
    const raw = await this.readRaw();
    if (raw.deviceId === undefined) return null;
    if (!isValidDeviceId(raw.deviceId)) {
      throw new TcoError('io_error', `Invalid deviceId in ${this.configPath}: expected letters, digits, "-" or "_" (max 64). ${KEEP_BROKEN_TCORC}`);
    }
    return raw.deviceId;
  }

  /** Read the device id from ~/.tcorc, issuing and saving `tc-dev-tco-<uuid>` on first use. */
  async getOrCreateDeviceId(): Promise<string> {
    const existing = await this.loadDeviceId();
    if (existing) return existing;
    const deviceId = this.plan ? PLANNED_DEVICE_ID : `${ISSUED_ID_PREFIX}${randomUUID()}`;
    await this.writeRaw({ ...(await this.readRaw()), deviceId });
    return deviceId;
  }

  private async readRaw(): Promise<Record<string, unknown>> {
    const current = await this.read();
    if ('record' in current) return current.record;
    throw new TcoError('io_error', `${current.problem} ${KEEP_BROKEN_TCORC}`);
  }

  /** ~/.tcorc as a JSON object (an empty one when there is no file), or its bytes and why they are not one. Throws when it cannot be read. */
  private async read(): Promise<{ record: Record<string, unknown> } | { bytes: Buffer; problem: string }> {
    if (this.planned) return { record: { ...this.planned } };
    let bytes: Buffer;
    try {
      bytes = await readFile(this.configPath);
    } catch (err) {
      if (isMissing(err)) return { record: {} };
      throw new TcoError('io_error', `${this.configPath} cannot be read (${(err as Error).message}). ${KEEP_BROKEN_TCORC}`, { cause: err });
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(textOf(bytes));
    } catch {
      return { bytes, problem: `${this.configPath} is not valid JSON.` };
    }
    return isObject(parsed) ? { record: parsed } : { bytes, problem: `${this.configPath} must contain a JSON object.` };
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
    const why = await this.readRaw().then(() => VAULT_NOT_CONFIGURED, (err: Error) => `${err.message} ${NAME_VAULT_MEANWHILE}`);
    throw new TcoError('not_found', why);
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
