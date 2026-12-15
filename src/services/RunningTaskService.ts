import type { RunningTaskRecord } from '../types/index.js';
import type { VaultFileSnapshot, VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import { formatTimeHMS } from '../utils/date.js';
import { TcoError } from '../utils/tcoError.js';
import { withTimersLock } from './timersLock.js';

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
 * Whether two reads of the file show one timer. Its instanceId and its start name it: Obsidian may change the path and
 * title (the note is renamed) or the date (the timer is moved to another day) in between. An instanceId that is missing,
 * empty or no text names none, as in the plugin: then it is the one of the same date and path. Never another task's.
 */
function isSameTimer(a: RunningTaskRecord, b: RunningTaskRecord): boolean {
  if (a.startTime !== b.startTime || a.instanceId !== b.instanceId) return false;
  if (a.taskId && b.taskId && a.taskId !== b.taskId) return false;
  const named = typeof a.instanceId === 'string' && a.instanceId !== '';
  return named || (a.date === b.date && a.taskPath === b.taskPath);
}

/**
 * How often `add` and `removeRecords` read the file and try to write over it. Of the writers that read the same file one gets
 * to write, so each failed try is another writer's success, and none of 10 at once runs out of tries.
 */
const TRIES = 10;

/** How often takeBack reads the file again when another writer changed it in between. */
const TAKE_BACK_TRIES = 3;

/** What a read of the file comes to: `entries` to write over it, if any, and the `result` once they are written. */
interface Change<T> {
  entries?: unknown[];
  result: T;
}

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
 * Every write goes through `update`: it reads the file, keeps every entry it
 * does not touch as it was, including entries tco does not understand, and
 * writes only over the file as read.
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
    return this.update(TRIES, `${this.dataPath} kept changing while tco was starting ${record.taskId}, so nothing was written: ` +
      'no timer was started, and the note is as it was. Start the task again.', async read => {
      const entries = read ? this.parseEntries(read.content) : [];
      const running = await findRunning(entries.filter(isRunningTaskRecord));
      return running ? { result: running } : { entries: [...entries, record], result: undefined };
    });
  }

  /**
   * Take back the record `add` wrote: one entry of that very start, whatever path and title it has by now (Obsidian
   * rewrites both when the note is renamed), and only over the file as read, so what others save meanwhile stays.
   * Throws when it cannot tell whether the entry is there.
   */
  async takeBack(added: RunningTaskRecord, findRunning: FindRunning): Promise<TakenBack> {
    return this.update<TakenBack>(TAKE_BACK_TRIES, `${this.dataPath} kept changing while tco was updating it`, async read => {
      if (!read) return { result: 'gone' };
      // tco and the plugin leave at least `[]`: an empty file is one that another program is writing right now.
      if (read.content.trim().length === 0) throw new TcoError('io_error', `${this.dataPath} is empty`);
      const entries = this.parseEntries(read.content);
      const own = entries.findIndex(entry => isRunningTaskRecord(entry) &&
        entry.date === added.date && entry.startTime === added.startTime &&
        entry.instanceId === added.instanceId && entry.taskId === added.taskId);
      if (own >= 0) return { entries: entries.filter((_entry, index) => index !== own), result: 'taken-back' };
      const other = await findRunning(entries.filter(isRunningTaskRecord));
      return { result: other ? { other } : 'gone' };
    });
  }

  /**
   * Remove exactly these records, read before and shown as one row of the list; returns how many went. `saved` is what
   * the command wrote before this, for the error. Another start or stop may come before the command is run again, which
   * would then undo that one: so the error names the start of the timer it was about, as the list shows it.
   */
  async removeRecords(records: RunningTaskRecord[], saved = ''): Promise<number> {
    const shown = records.at(-1);
    if (!shown) return 0;
    return this.update(TRIES, `${this.dataPath} kept changing, so tco took no timer out of it. ${saved}Only if "tco list ${shown.date} --json" ` +
      `still shows the task running with startTime ${formatTimeHMS(new Date(shown.startTime))}, run the same command again.`, async read => {
      const entries = read ? this.parseEntries(read.content) : [];
      const kept = entries.filter(entry => !(isRunningTaskRecord(entry) && records.some(record => isSameTimer(entry, record))));
      const removed = entries.length - kept.length;
      return removed > 0 ? { entries: kept, result: removed } : { result: 0 };
    });
  }

  /**
   * The one way tco writes the file, one tco at a time on this machine (timersLock.ts): read it, let `change` say what
   * to write over it, and read it again when it is not as read any more. A `conflict` with `gaveUp` after `tries`.
   */
  private async update<T>(tries: number, gaveUp: string, change: (read: VaultFileSnapshot | null) => Promise<Change<T>>): Promise<T> {
    return withTimersLock(this.vault, this.pathService.getLogDataPath(), async () => {
      for (let left = tries; left > 0; left -= 1) {
        const read = await this.readSnapshot();
        const { entries, result } = await change(read);
        if (!entries || await this.writeOver(read, entries)) return result;
      }
      throw new TcoError('conflict', gaveUp);
    });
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
