import type { RunningTaskRecord } from '../types/index.js';
import type { VaultFileSnapshot, VaultService } from './VaultService.js';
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

/**
 * How often `add` reads the file and tries to write over it. Of the starts that read the same file one gets to write,
 * so each failed try is another writer's success, and none of 10 tasks started at once runs out of tries.
 */
const ADD_TRIES = 10;

/** How often takeBack reads the file again when another writer changed it in between. */
const TAKE_BACK_TRIES = 3;

/** Picks, from the records in the file, the timer that runs already for the row being started. */
export type FindRunning = (records: RunningTaskRecord[]) => Promise<RunningTaskRecord | undefined>;

/**
 * What became of the timer `add` wrote: `taken-back` removed now; `gone` not in the file any more, nor any other for
 * the row; `other` not in the file any more, but this one for the row is.
 */
export type TakenBack = 'taken-back' | 'gone' | { other: RunningTaskRecord };

/**
 * `<log>/running-task.json`: the array of timers that are running now. The
 * plugin restores them on every reload (RunningTasksService.restoreForDate).
 *
 * Every write re-reads the file right before writing and keeps every entry it
 * does not touch as it was, including entries tco does not understand. `add`
 * and `takeBack` also write only over the file as they read it; `remove` does not.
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

  /**
   * Append one record, only over the file as read, unless the timer is running already: each time the file is read,
   * the first time too, `findRunning` looks for it, and the one it finds is returned with nothing written.
   */
  async add(record: RunningTaskRecord, findRunning: FindRunning): Promise<RunningTaskRecord | undefined> {
    for (let tries = 0; tries < ADD_TRIES; tries += 1) {
      const read = await this.readSnapshot();
      const entries = read ? this.parseEntries(read.content) : [];
      const running = await findRunning(entries.filter(isRunningTaskRecord));
      if (running) return running;
      if (await this.writeOver(read, [...entries, record])) return undefined;
    }
    throw new TcoError('conflict', `${this.dataPath} kept changing while tco was starting ${record.taskId}, so nothing was written: ` +
      'no timer was started, and the note is as it was. Start the task again.');
  }

  /**
   * Take back the record `add` wrote: one entry of that very start, whatever path and title it has by now (Obsidian
   * rewrites both when the note is renamed), and only over the file as read, so what others save meanwhile stays.
   * Throws when it cannot tell whether the entry is there.
   */
  async takeBack(added: RunningTaskRecord, findRunning: FindRunning): Promise<TakenBack> {
    for (let tries = 0; tries < TAKE_BACK_TRIES; tries += 1) {
      const read = await this.readSnapshot();
      if (!read) return 'gone';
      // tco and the plugin leave at least `[]`: an empty file is one that another program is writing right now.
      if (read.content.trim().length === 0) throw new TcoError('io_error', `${this.dataPath} is empty`);
      const entries = this.parseEntries(read.content);
      const own = entries.findIndex(entry => isRunningTaskRecord(entry) &&
        entry.date === added.date && entry.startTime === added.startTime &&
        entry.instanceId === added.instanceId && entry.taskId === added.taskId);
      if (own < 0) {
        const other = await findRunning(entries.filter(isRunningTaskRecord));
        return other ? { other } : 'gone';
      }
      if (await this.writeOver(read, entries.filter((_entry, index) => index !== own))) return 'taken-back';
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

  /** The file as it is now, or null when it is not there. Any other failure throws: timers tco cannot read are not none. */
  private async readSnapshot(): Promise<VaultFileSnapshot | null> {
    try {
      return await this.vault.readFileWithSnapshot(this.dataPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  /** Write the entries over the file as read (`null`: not there); false, writing nothing, when it changed since. */
  private async writeOver(read: VaultFileSnapshot | null, entries: unknown[]): Promise<boolean> {
    try {
      await this.vault.writeFileIfUnchanged(this.dataPath, JSON.stringify(entries, null, 2), read);
      return true;
    } catch (err) {
      if (err instanceof TcoError && err.code === 'conflict') return false;
      throw err;
    }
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
