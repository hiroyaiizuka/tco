import { access, chmod, chown, mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { constants, existsSync, realpathSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { constants as osConstants, homedir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { TcoConfig } from '../types/index.js';
import { PLANNED_DEVICE_ID, type WritePlan } from '../utils/writePlan.js';
import { canWriteInPlace, permissionDenied } from '../utils/writable.js';
import { withFileLock, type LockTiming } from '../utils/fileLock.js';
import { TcoError } from '../utils/tcoError.js';
import { isMissing, UnreadableError } from '../utils/unreadable.js';
import { isObject } from '../utils/object.js';
import { isUtf8 } from '../utils/utf8.js';
import { PathService } from './PathService.js';
import { SETTINGS_PATH, SettingsService } from './SettingsService.js';
import { VaultService } from './VaultService.js';

const CONFIG_FILENAME = '.tcorc';

export const VAULT_NOT_CONFIGURED = 'Vault path not configured. Run `tco init` or set --vault / TCO_VAULT_PATH.';

/** Which deviceId a ~/.tcorc fixed by hand gets. No other message says so: one cut short is still valid, and tco would silently start a new inbox. */
const WHICH_DEVICE_ID = 'Keep the file\'s deviceId only if it is this computer\'s and not cut short (if whole, a folder under inbox/ in the TaskChute ' +
  'log folder of a vault it wrote to has that very name). Otherwise use this computer\'s tco folder name there: ' +
  'tc-dev-tco-... or one set by hand, not the plugin\'s tc-dev-... (some may be other computers\'). ' +
  'If none, leave deviceId out.';

/** Ends every error about a ~/.tcorc tco cannot use: without its deviceId, tco no longer reads the inbox it wrote. */
const KEEP_BROKEN_TCORC = `It may hold the deviceId of tco's inbox: fix it rather than removing it or running tco init. ${WHICH_DEVICE_ID}`;

/** Put after such an error where it is why no vault path is known. Commands that read or write the run log need the deviceId too. */
export const NAME_VAULT_MEANWHILE = 'Until then, --vault or TCO_VAULT_PATH works only for commands that do not use the run log, such as tco add.';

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

/**
 * The other item tco writes. Its value ends at its quote, or at the end of its line when the quote is missing (unless it
 * has a brace or a bracket there, which may open another object or an array).
 */
const VAULT_ITEM_RE = /"vaultPath"\s*:\s*"(?:[^"\r\n]*"|[^"\r\n{[]*(?=[\r\n]|$))/;

/** How long another tco may take to fill the ~/.tcorc it writes over, which reads as empty until then. */
const REREAD_DELAY_MS = 300;
const MAX_READS = 3;

/** The errors after which ~/.tcorc is written in place: it is not there yet, or tco may not put another file in its place. */
const WRITE_IN_PLACE = ['ENOENT', 'EACCES', 'EPERM', 'EBUSY', 'EROFS'];

/** What chown and chmod answer on a file system without owners or modes. Only from them: a write that fails so may fail in place too. */
const NO_OWNER_OR_MODE = ['EINVAL', 'ENOTSUP', 'ENOSYS'];

/** What a failed write in place may have left there, and what is as it was before any write. */
const CUT_SHORT = 'It may be empty or cut short now.';
const NOT_WRITTEN = 'Nothing was written.';

const FIX_CAUSE = 'fix the cause (a full disk or a missing permission, for example), then';
/** What to do next. tco stop, review and reset ask for the first deviceId: told again later, they may act on another run. */
const INIT_AGAIN = `${FIX_CAUSE} run the command again.`;
const LOOK_FIRST = `${FIX_CAUSE} do not repeat the command as it is: see what is recorded now with "tco today" and "tco log <date>", and decide from that.`;

/**
 * For the lock beside ~/.tcorc. It is held for milliseconds (tco init: up to about a second, while it reads a broken file
 * again), so one that stays the same for 2 seconds was left by a tco that was killed.
 */
const LOCK_TIMING: LockTiming = { waitMs: 5_000, pollMs: 20, staleMs: 2_000 };

const textOf = (bytes: Buffer): string => bytes.toString('utf-8').replace(/^\uFEFF/, '');

/**
 * The deviceId that a ~/.tcorc which is not a JSON object still shows. `found`: the text names one, once, as tco's own
 * item, and all the rest is what tco writes: a vaultPath, a `{` at the head, and `}`, commas and blanks. `unclear`: it may
 * name one in any other way (beside a comment, a git conflict or an unknown item, it may be another computer's). `unseen`:
 * the text itself cannot be read (not UTF-8, or NULs as in UTF-16), so that it names none says nothing. `none`: there is none.
 */
function deviceIdLeftIn(bytes: Buffer): { left: 'found'; deviceId: string } | { left: 'unclear' | 'unseen' | 'none' } {
  const text = textOf(bytes);
  if (!text.includes('deviceId') && !text.includes(ISSUED_ID_PREFIX)) {
    return { left: isUtf8(bytes) && !text.includes('\0') ? 'none' : 'unseen' };
  }
  // The vaultPath goes first: one whose quote is missing on the line of the deviceId takes that item's quote with it.
  const withoutVault = text.replace(VAULT_ITEM_RE, ',');
  const item = withoutVault.match(ISSUED_ITEM_RE);
  if (!item) return { left: 'unclear' };
  // Each item leaves a comma, so that a `{` after one of them is not taken for the one at the head.
  const rest = withoutVault.replace(item[0], ',').trimStart().replace(/^\{/, '');
  return /^[\s},]*$/.test(rest) ? { left: 'found', deviceId: item[1] } : { left: 'unclear' };
}

/** What a message says of the inboxes tco issued ids for in a vault (`<log>/inbox/tc-dev-tco-...`), and whether there may be one. */
async function tcoInboxesIn(vaultPath: string): Promise<{ said: string; any: boolean }> {
  try {
    const vault = new VaultService(vaultPath);
    const settingsService = new SettingsService(vault);
    const settings = await settingsService.loadSettings();
    settingsService.assertRead();
    const inbox = `${new PathService(settings, vault).getLogDataPath()}/inbox`;
    const names = (await vault.listEntries(inbox) ?? [])
      .filter(({ name, folder }) => folder && name.startsWith(ISSUED_ID_PREFIX) && isValidDeviceId(name))
      .map(({ name }) => name)
      .sort();
    return names.length > 0
      ? { said: `${inbox}/ has ${names.join(', ')}`, any: true }
      : { said: `${inbox}/ has no tc-dev-tco-... folder`, any: false };
  } catch (err) {
    const why = err instanceof UnreadableError ? `cannot read ${SETTINGS_PATH}` : (err as Error).message;
    return { said: `the inbox folders could not be checked (${why})`, any: true };
  }
}

/** Why tco init stops at a ~/.tcorc whose deviceId is not certain, and what to do next. */
function uncertain(left: 'unclear' | 'unseen', problem: string, inboxes: string): TcoError {
  const [why, next] = left === 'unclear'
    ? ['It may name a deviceId, but tco cannot tell which to keep',
        'fix it by hand as {"vaultPath": "...", "deviceId": "..."}, then retry.']
    : ['It is not UTF-8 text, so tco cannot see a deviceId in it',
        'save it as UTF-8 in an editor, or rewrite it as {"vaultPath": "...", "deviceId": "..."}, then retry.'];
  return new TcoError('io_error', `${problem} ${why}; nothing was written. In this vault, ${inboxes}. Next: ${next} ${WHICH_DEVICE_ID}`);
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
    if ('record' in current && current.record.deviceId !== undefined) return this.saveOver(current, config);
    // Another tco may be issuing the first deviceId, which a write of what was read before would drop. A file that is not a
    // JSON object is read again in saveOver, which keeps the deviceId that was in it now even if it is gone by then.
    return this.withLock(async () => this.saveOver('bytes' in current ? current : await this.read(), config));
  }

  private async saveOver(current: Awaited<ReturnType<ConfigService['read']>>, config: TcoConfig): Promise<string | null> {
    /** Once read, it is written even if the file is emptied or removed before tco writes. */
    let deviceId: string | undefined;
    for (let reads = 1; 'bytes' in current; reads++) {
      const { bytes, problem } = current;
      const found = deviceIdLeftIn(bytes);
      let notice: string | null = null;
      if (found.left === 'found') {
        deviceId = found.deviceId;
      } else {
        const inboxes = await tcoInboxesIn(config.vaultPath);
        if (found.left !== 'none') throw uncertain(found.left, problem, inboxes.said);
        if (!deviceId && inboxes.any) {
          notice = `Note: ${problem} No deviceId is left in it, so tco will start a new inbox. In this vault, ${inboxes.said}. ` +
            `If a folder there is this computer's, add its name to ${this.configPath} as "deviceId", or tco will not read it.`;
        }
        await wait(REREAD_DELAY_MS);
      }
      // Another tco may have written the file meanwhile: only the bytes this was decided on are written over.
      const now = await this.read();
      if ('bytes' in now && now.bytes.equals(bytes)) {
        await this.writeRaw({ ...config, ...(deviceId && { deviceId }) }, INIT_AGAIN);
        return notice;
      }
      if (reads === MAX_READS) {
        throw new TcoError('io_error', `${this.configPath} keeps changing while tco reads it; nothing was written. ` +
          'Next: run tco init again once nothing else writes it.');
      }
      current = now;
    }
    const kept = deviceId && current.record.deviceId === undefined ? { deviceId } : {};
    await this.writeRaw({ ...current.record, ...config, ...kept }, INIT_AGAIN);
    return null;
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
    // A file that cannot be used may be one that another tco is making right now: under the lock, it is read again.
    const existing = await this.loadDeviceId().catch(() => null);
    if (existing) return existing;
    return this.withLock(async () => {
      const issued = await this.loadDeviceId();
      if (issued) return issued;
      const deviceId = this.plan ? PLANNED_DEVICE_ID : `${ISSUED_ID_PREFIX}${randomUUID()}`;
      await this.writeRaw({ ...(await this.readRaw()), deviceId }, LOOK_FIRST);
      return deviceId;
    });
  }

  /**
   * Runs `write`, which reads ~/.tcorc and writes it, while no other tco on this computer does. A lock that cannot be had
   * never stops the command: `write` then runs without it. A dry run writes nothing, so it takes none.
   */
  private async withLock<T>(write: () => Promise<T>): Promise<T> {
    if (this.plan) return write();
    let running: Promise<T> | undefined;
    // `running` tells what `write` did from what the lock did: letting go of it may fail too, once all is written.
    await withFileLock(`${this.configPath}.lock`, () => running = write(), LOCK_TIMING).catch(() => undefined);
    return running ?? write();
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
      throw new TcoError('io_error', `${this.configPath} cannot be read (${(err as Error).message}). It may hold the deviceId of tco's inbox, so do not remove it. ` +
        'Next: make it a file you may read (look at the permissions of the file and of its folder), then run the command again.', { cause: err });
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(textOf(bytes));
    } catch {
      return { bytes, problem: `${this.configPath} is not valid JSON.` };
    }
    return isObject(parsed) ? { record: parsed } : { bytes, problem: `${this.configPath} must contain a JSON object.` };
  }

  /** Writes `config` to ~/.tcorc, or throws an error that says what is there now and ends with `next`. */
  private async writeRaw(config: Record<string, unknown>, next: string): Promise<void> {
    const content = JSON.stringify(config, null, 2);
    const failed = (err: Error, now: string): TcoError =>
      new TcoError('io_error', `${this.configPath} could not be written (${err.message}). ${now} Next: ${next}`, { cause: err });
    const ifThere = 'If it is there, do not remove it: it may hold the deviceId of tco\'s inbox.';
    if (this.plan) {
      if (this.plan.checkAccess && !(await canWriteInPlace(this.configPath))) {
        throw failed(permissionDenied(this.configPath), `${NOT_WRITTEN} ${ifThere}`);
      }
      this.plan.record('write', this.configPath, content);
      this.planned = config;
      return;
    }
    const replaced = await this.replaceWith(content).catch((err: Error) => {
      throw failed(err, 'It is unchanged and may hold the deviceId of tco\'s inbox, so do not remove it.');
    });
    if (replaced) return;
    try {
      await mkdir(dirname(this.configPath), { recursive: true });
      // In place is how it was always written, so tco may write just where it could, and canWriteInPlace above says where.
      await writeFile(this.configPath, content, 'utf-8');
    } catch (err) {
      // Only an open that succeeds empties the file.
      const untouched = ['mkdir', 'open'].includes((err as NodeJS.ErrnoException).syscall ?? '');
      throw failed(err as Error, `${untouched ? NOT_WRITTEN : CUT_SHORT} ${ifThere}`);
    }
  }

  /**
   * Writes a temp file beside ~/.tcorc (beside its target when it is a link), then renames it over it, so that a tco killed
   * midway or a full disk leaves the old one whole. False when that cannot be done or would change what the file is: its
   * owner, or its other names (hard links). Any other error is thrown: writing in place would empty the file first.
   */
  private async replaceWith(content: string): Promise<boolean> {
    let tmpPath: string | undefined;
    try {
      const target = realpathSync(this.configPath);
      await access(target, constants.W_OK);
      const existing = await stat(target);
      if (!existing.isFile() || existing.nlink > 1) return false;
      const made = tmpPath = join(dirname(target), `${CONFIG_FILENAME}.tmp-${randomUUID()}`);
      await writeFile(made, content, { encoding: 'utf-8', flag: 'wx', mode: 0o600 });
      await chown(made, existing.uid, existing.gid).then(() => chmod(made, existing.mode & 0o7777)).catch((err: NodeJS.ErrnoException) => {
        // On macOS EOPNOTSUPP is a number apart from ENOTSUP's, and Node has no name for it.
        const unsupported = NO_OWNER_OR_MODE.includes(err.code ?? '') || err.errno === -osConstants.errno.EOPNOTSUPP;
        throw unsupported ? permissionDenied(target) : err;
      });
      await rename(made, target);
      return true;
    } catch (err) {
      if (tmpPath) await unlink(tmpPath).catch(() => undefined);
      if (WRITE_IN_PLACE.includes((err as NodeJS.ErrnoException).code ?? '')) return false;
      throw err;
    }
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
