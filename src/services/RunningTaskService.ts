import type { RunningTaskRecord } from '../types/index.js';
import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import { TcoError } from '../utils/tcoError.js';

/** Same shape check as the plugin's RunningTasksService.isRunningTaskRecord. */
export function isRunningTaskRecord(value: unknown): value is RunningTaskRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return typeof record.date === 'string' &&
    typeof record.taskTitle === 'string' &&
    typeof record.taskPath === 'string' &&
    typeof record.startTime === 'string';
}

/** How often takeBack reads the file again when another writer changed it in between. */
const TAKE_BACK_TRIES = 3;

/**
 * `<log>/running-task.json`: the array of timers that are running now. The
 * plugin restores them on every reload (RunningTasksService.restoreForDate).
 *
 * Every write re-reads the file right before writing and keeps every entry it
 * does not touch as it was, including entries tco does not understand.
 */
export class RunningTaskService {
  constructor(
    private readonly vault: VaultService,
    private readonly pathService: PathService,
  ) {}

  /** `<log>/running-task.json`. */
  get dataPath(): string {
    return `${this.pathService.getLogDataPath()}/running-task.json`;
  }

  /** Records for one board date. A missing or broken file reads as none, as in the plugin's loadForDate. */
  async loadForDate(dateKey: string): Promise<RunningTaskRecord[]> {
    return this.listForDate(dateKey).catch(() => []);
  }

  /** Records for one board date; throws when the file exists but is not a JSON array. */
  async listForDate(dateKey: string): Promise<RunningTaskRecord[]> {
    return (await this.listAll()).filter(record => record.date === dateKey);
  }

  /** Every record on every date; throws when the file exists but is not a JSON array. */
  async listAll(): Promise<RunningTaskRecord[]> {
    return (await this.readEntries()).filter(isRunningTaskRecord);
  }

  /** Append one record. */
  async add(record: RunningTaskRecord): Promise<void> {
    const entries = await this.readEntries();
    entries.push(record);
    await this.vault.writeFile(this.dataPath, JSON.stringify(entries, null, 2));
  }

  /**
   * Take back the record `add` wrote: one entry of that very start, whatever path and title it has by now (Obsidian
   * rewrites both when the note is renamed), and only over the file as read, so what others save meanwhile stays.
   * Returns false, writing nothing, when no such entry is there any more.
   */
  async takeBack(added: RunningTaskRecord): Promise<boolean> {
    for (let tries = 0; tries < TAKE_BACK_TRIES; tries += 1) {
      if (!this.vault.fileExists(this.dataPath)) return false;
      const read = await this.vault.readFileWithSnapshot(this.dataPath);
      const entries = this.parseEntries(read.content);
      const own = entries.findIndex(entry => isRunningTaskRecord(entry) &&
        entry.date === added.date && entry.startTime === added.startTime &&
        entry.instanceId === added.instanceId && entry.taskId === added.taskId);
      if (own < 0) return false;
      const kept = entries.filter((_entry, index) => index !== own);
      try {
        await this.vault.writeFileIfUnchanged(this.dataPath, JSON.stringify(kept, null, 2), read);
        return true;
      } catch (err) {
        if (!(err instanceof TcoError && err.code === 'conflict')) throw err;
      }
    }
    throw new TcoError('conflict', `${this.dataPath} kept changing while tco was updating it`);
  }

  /** Remove the entries `match` selects; returns how many went. */
  async remove(match: (record: RunningTaskRecord) => boolean): Promise<number> {
    const entries = await this.readEntries();
    const kept = entries.filter(entry => !(isRunningTaskRecord(entry) && match(entry)));
    const removed = entries.length - kept.length;
    if (removed > 0) {
      await this.vault.writeFile(this.dataPath, JSON.stringify(kept, null, 2));
    }
    return removed;
  }

  /** Remove exactly these records (same date, startTime, taskPath and instanceId), read before; returns how many went. */
  async removeRecords(records: RunningTaskRecord[]): Promise<number> {
    return this.remove(candidate => records.some(record =>
      candidate.date === record.date &&
      candidate.startTime === record.startTime &&
      candidate.taskPath === record.taskPath &&
      candidate.instanceId === record.instanceId));
  }

  /**
   * Every entry in the file. Missing or empty is an empty array; anything that
   * is not a JSON array throws, so a write never replaces a file tco cannot read.
   */
  private async readEntries(): Promise<unknown[]> {
    if (!this.vault.fileExists(this.dataPath)) return [];
    return this.parseEntries(await this.vault.readFile(this.dataPath));
  }

  private parseEntries(raw: string): unknown[] {
    if (raw.trim().length === 0) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new TcoError('io_error', `Failed to parse ${this.dataPath}: ${reason}. Fix or remove the file, then retry.`);
    }
    if (!Array.isArray(parsed)) {
      throw new TcoError('io_error', `${this.dataPath} must contain a JSON array.`);
    }
    return parsed as unknown[];
  }
}
