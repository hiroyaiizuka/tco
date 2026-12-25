import { setTimeout as wait } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import type { RunningTaskRecord } from '../types/index.js';
import type { VaultFileSnapshot, VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import { TcoError } from '../utils/tcoError.js';
import { isMissing } from '../utils/unreadable.js';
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
 * How often `add` and `removeRecords` read the file and try to write over it. Of the writers that read the same file one gets
 * to write, so each failed try is another writer's success, and none of 10 at once runs out of tries.
 */
export const TRIES = 10;

/** How often takeBack reads the file again when another writer changed it in between. */
const TAKE_BACK_TRIES = 3;

/** How long until the file is read once more when it was empty, not whole JSON, or gone though it was there before. */
const REREAD_DELAY_MS = 300;

/**
 * The file is empty or not whole JSON: what a reader sees while Obsidian or a sync writes it over in place, for tco
 * and the plugin leave at least `[]`. So it says nothing about which timers run, and may be whole a moment later.
 * `ifItStays`: how to mend a file that stays so. The plugin's save writes the timers on its screen, those of the open
 * day, and what it can read in the file: none of an unsettled one.
 */
class UnsettledFileError extends TcoError {
  constructor(private readonly problem: string, private readonly ifItStays: string) {
    super('io_error', `${problem}. ${adviceOn(ifItStays)}`);
  }

  /** The same, met when the command had written `saved` already: its timer is still there, and running it again may write over that. */
  withTimerLeft(saved: string): TcoError {
    return new TcoError('io_error', `${this.problem}, ${TIMER_LEFT}${saved} ` +
      `Do not run the command again before you have checked "tco today" and "tco log <date>". ${adviceOn(this.ifItStays)}`);
  }
}

const adviceOn = (ifItStays: string): string =>
  `Another program may be writing it right now. Do not remove it: look with "tco today" in a moment. ${ifItStays}`;

const TIMER_LEFT = 'so tco took no timer out of it: the timer may still be running.';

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
  /** The file was there when this command last looked: missing now, it may only be on its way back (a sync replaces it so). */
  private wasThere = false;

  constructor(
    private readonly vault: VaultService,
    private readonly pathService: PathService,
  ) {}

  /** `<log>/running-task.json`. */
  get dataPath(): string {
    return `${this.pathService.getLogDataPath()}/running-task.json`;
  }

  /**
   * The records of a day's rows (TaskLoaderService.loadDay), as listForDate. The plugin's loadForDate reads a file it
   * cannot read as none; tco would then take a running row for a done or an idle one, and write by that.
   */
  async loadForDate(dateKey: string): Promise<RunningTaskRecord[]> {
    return this.listForDate(dateKey);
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
      'no timer was started, and the note is as it was. Start the task again.', async (entries = []) => {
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
    return this.update<TakenBack>(TAKE_BACK_TRIES, `${this.dataPath} kept changing while tco was updating it`, async entries => {
      if (!entries) return { result: 'gone' };
      const own = entries.findIndex(entry => isRunningTaskRecord(entry) &&
        entry.date === added.date && entry.startTime === added.startTime &&
        entry.instanceId === added.instanceId && entry.taskId === added.taskId);
      if (own >= 0) return { entries: entries.filter((_entry, index) => index !== own), result: 'taken-back' };
      const other = await findRunning(entries.filter(isRunningTaskRecord));
      return { result: other ? { other } : 'gone' };
    });
  }

  /**
   * Remove exactly these records (same date, startTime, taskPath and instanceId), read before; returns how many went.
   * A `conflict`, with nothing written, when none is there but the same start still is, under another path or date.
   * `saved`: what the command wrote before this, for the error, also when the file cannot be read by now.
   */
  async removeRecords(records: RunningTaskRecord[], saved = ''): Promise<number> {
    const gaveUp = `${this.dataPath} kept changing, ${TIMER_LEFT}${saved}`;
    return this.update(TRIES, gaveUp, async (entries = []) => {
      const kept = entries.filter(entry => !(isRunningTaskRecord(entry) && records.some(record =>
        entry.date === record.date && entry.startTime === record.startTime &&
        entry.taskPath === record.taskPath && entry.instanceId === record.instanceId)));
      const removed = entries.length - kept.length;
      if (removed > 0) return { entries: kept, result: removed };
      // Only an id names the start: timers without one may be other tasks' that began at the same moment.
      const changed = entries.some(entry => isRunningTaskRecord(entry) &&
        typeof entry.instanceId === 'string' && entry.instanceId !== '' &&
        records.some(record => entry.instanceId === record.instanceId && entry.startTime === record.startTime));
      if (changed) throw new TcoError('conflict', gaveUp);
      return { result: 0 };
    }).catch((err: unknown) => {
      throw err instanceof UnsettledFileError ? err.withTimerLeft(saved) : err;
    });
  }

  /** Put these timers, as read before, in a time slot, as the plugin's updateTimer: nothing else changes. A `conflict`, with nothing written, when one is not as it was. */
  async setSlot(records: RunningTaskRecord[], slotKey: string): Promise<void> {
    const gaveUp = `${this.dataPath} changed while tco was moving a timer to another time slot, so tco left the timer as it is. Look at "tco today", then move it again.`;
    await this.update(TRIES, gaveUp, async (entries = []) => {
      const own = entries.filter(entry => records.some(record => isDeepStrictEqual(entry, record)));
      if (own.length < records.length) throw new TcoError('conflict', gaveUp);
      return { entries: entries.map(entry => (own.includes(entry) ? { ...entry as RunningTaskRecord, slotKey } : entry)), result: undefined };
    });
  }

  /**
   * The one way tco writes the file, one tco at a time on this machine (timersLock.ts): read it, let `change` say what
   * to write over the entries in it (undefined: no file), and read it again when it is not as read any more. A
   * `conflict` with `gaveUp` after `tries`.
   */
  private async update<T>(tries: number, gaveUp: string, change: (entries?: unknown[]) => Promise<Change<T>>): Promise<T> {
    return withTimersLock(this.vault, this.pathService.getLogDataPath(), async () => {
      for (let left = tries; left > 0; left -= 1) {
        const read = await this.readSettled(() => this.vault.readFileWithSnapshot(this.dataPath));
        const { entries, result } = await change(read?.entries);
        if (!entries || await this.writeOver(read?.file ?? null, entries)) return result;
      }
      throw new TcoError('conflict', gaveUp);
    });
  }

  /** Write the entries over the file as read (`null`: not there); false, writing nothing, when it changed since. */
  private async writeOver(read: VaultFileSnapshot | null, entries: unknown[]): Promise<boolean> {
    try {
      await this.vault.writeFileIfUnchanged(this.dataPath, JSON.stringify(entries, null, 2), read);
      this.wasThere = true;
      return true;
    } catch (err) {
      if (err instanceof TcoError && err.code === 'conflict') return false;
      throw err;
    }
  }

  /**
   * Every entry in the file, none when it is missing. Anything but a JSON array throws, an empty file too, so no
   * command goes by timers tco could not read.
   */
  private async readEntries(): Promise<unknown[]> {
    this.wasThere ||= this.vault.fileExists(this.dataPath);
    if (!this.wasThere) return [];
    return (await this.readSettled(async () => ({ content: await this.vault.readFile(this.dataPath) })))?.entries ?? [];
  }

  /**
   * The file as it is now, or null when it is not there; read once more after a moment when it was unsettled, or gone
   * though it was there before. Unsettled and then gone, it is as unsettled as it was. Any other failure throws: timers
   * tco cannot read are not none.
   */
  private async readSettled<F extends { content: string }>(read: () => Promise<F>): Promise<{ file: F; entries: unknown[] } | null> {
    const look = async (): Promise<{ file: F; entries: unknown[] } | null> => {
      const file = await read().catch((err: unknown) => {
        if (isMissing(err)) return null;
        throw err;
      });
      return file && { file, entries: this.parseEntries(file.content) };
    };
    let unsettled: UnsettledFileError | undefined;
    let found = await look().catch((err: unknown) => {
      if (!(err instanceof UnsettledFileError)) throw err;
      unsettled = err;
      return null;
    });
    if (!found && (unsettled || this.wasThere)) {
      await wait(REREAD_DELAY_MS);
      found = await look();
      if (!found && unsettled) throw unsettled;
    }
    this.wasThere = found !== null;
    return found;
  }

  private parseEntries(raw: string): unknown[] {
    if (raw.trim().length === 0) {
      throw new UnsettledFileError(`${this.dataPath} is empty`, 'If it stays empty, starting a TaskChute task in Obsidian writes it anew, ' +
        'but timers that ran before may not come back: check what was running.');
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new UnsettledFileError(`Failed to parse ${this.dataPath}: ${err instanceof Error ? err.message : String(err)}`,
        'If it stays so, look at what is in it first: starting a TaskChute task in Obsidian writes it anew, ' +
        'without the timers of other days that are in it.');
    }
    if (!Array.isArray(parsed)) {
      throw new TcoError('io_error', `${this.dataPath} must contain a JSON array.`);
    }
    return parsed as unknown[];
  }
}
