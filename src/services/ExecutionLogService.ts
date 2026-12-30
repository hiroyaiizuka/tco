import { randomBytes } from 'node:crypto';
import { posix } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { ExecutionLogDeltaRecord, TaskLogEntry } from '../types/index.js';
import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import { computeExecutionInstanceKey, text } from '../utils/logKeys.js';
import { isValidDayKey, isValidMonthKey } from '../utils/security.js';
import { TcoError } from '../utils/tcoError.js';
import { isValidDeviceId, type ConfigService } from './ConfigService.js';
import { isObject } from '../utils/object.js';
import { isMissing } from '../utils/unreadable.js';

const INBOX_FOLDER = 'inbox';
const DELTA_SCHEMA_VERSION = 1;
const REREAD_DELAY_MS = 300;
type ReadMode = 'strict' | 'lenient' | 'stop';

/** 8 random characters of [0-9a-z], like the plugin's Math.random().toString(36).slice(2, 10). */
function randomBase36(length: number): string {
  const alphabet = '0123456789abcdefghijklmnopqrstuvwxyz';
  return Array.from(randomBytes(length), byte => alphabet[byte % alphabet.length]).join('');
}

/**
 * Lay the delta lines of tco's inbox that the plugin has not folded yet over
 * the snapshot's executions for one day, the way the plugin's LogReconciler
 * applies an inbox: an upsert merges into the entry with the same
 * computeExecutionInstanceKey (or is added), a delete removes it, and for one
 * key the later recordedAt wins. Snapshot entries are kept as they are, one
 * per execution, even when two share a key.
 */
export function mergeExecutions(
  snapshotEntries: TaskLogEntry[],
  unfoldedRecords: ExecutionLogDeltaRecord[],
  dateKey: string,
): DayExecutions {
  const entries = [...snapshotEntries];
  let changed = false;
  const relevant = unfoldedRecords
    .filter(record => record.dateKey === dateKey && (record.op === 'upsert' || record.op === 'delete'))
    .filter(record => isObject(record.payload))
    .map((record, index) => ({ record, index }))
    .sort((a, b) => (a.record.recordedAt ?? '').localeCompare(b.record.recordedAt ?? '') || a.index - b.index)
    .map(({ record }) => record);

  for (const record of relevant) {
    const entry: TaskLogEntry = {
      ...record.payload,
      entryId: record.payload.entryId ?? record.entryId,
      deviceId: record.payload.deviceId ?? record.deviceId,
      recordedAt: record.payload.recordedAt ?? record.recordedAt,
    };
    // The plugin skips entries without an instanceId (LogReconciler.applyRecordsToSnapshot).
    if (typeof entry.instanceId !== 'string' || entry.instanceId.trim().length === 0) continue;

    const key = computeExecutionInstanceKey(entry);
    const index = entries.findIndex(existing => computeExecutionInstanceKey(existing) === key);
    const existing = index >= 0 ? entries[index] : undefined;
    if (existing && (entry.recordedAt ?? '') < (existing.recordedAt ?? '')) continue;
    if (record.op === 'delete') {
      if (index < 0) continue;
      entries.splice(index, 1);
    } else if (existing) {
      entries[index] = { ...existing, ...entry };
    } else {
      entries.push(entry);
    }
    changed = true;
  }
  return { entries, changed };
}

/** The lines the plugin has not folded: those past the snapshot's cursor for that device (all of them if the cursor overshoots, as the plugin then replays). */
export function unfoldedRecords(records: unknown[], cursor: number): ExecutionLogDeltaRecord[] {
  const start = cursor > 0 && cursor <= records.length ? cursor : 0;
  return records.slice(start).filter(isObject) as unknown as ExecutionLogDeltaRecord[];
}

/**
 * The log entry a done row of `tco list` was built from: the same instanceId
 * and the same times (a legacy entry without an instanceId is listed under the
 * id a tco run has, so the id alone may name the wrong one). `sharingId` counts
 * every entry with that instanceId: a line addressed by instanceId (an upsert
 * or a delete) reaches only the first of them.
 */
export function entryOfRow(
  entries: TaskLogEntry[],
  row: { instanceId: string; startTime?: string; stopTime?: string },
): { entry: TaskLogEntry | undefined; sharingId: number } {
  const sameId = entries.filter(entry => text(entry.instanceId) === row.instanceId);
  const entry = sameId.find(candidate => text(candidate.startTime) === row.startTime && text(candidate.stopTime) === row.stopTime);
  return { entry, sharingId: sameId.length };
}

/**
 * The recordedAt for a line that must win over an entry recorded at `stored`.
 * The plugin and tco keep the entry whose recordedAt sorts last as a string,
 * so stay past the stored one even when this clock is behind it (the next
 * whole second also sorts past a stored value without milliseconds).
 */
export function recordedAfter(stored: string | undefined, now: Date): Date {
  if (!stored || now.toISOString() > stored) return now;
  const parsed = Date.parse(stored);
  const next = new Date(Math.floor(parsed / 1000) * 1000 + 1000);
  if (!Number.isFinite(parsed) || next.toISOString() <= stored) {
    throw new TcoError('conflict', `The execution's recordedAt "${stored}" sorts after now; the change would not take effect. Make it in Obsidian.`);
  }
  return next;
}

/**
 * One month of the execution log as tco reads it: the plugin's snapshot
 * `YYYY-MM-tasks.json` (null when there is none) and the lines of tco's own
 * inbox that the plugin has not folded into it yet.
 */
export interface MonthLog {
  snapshot: Record<string, unknown> | null;
  unfolded: ExecutionLogDeltaRecord[];
}

export interface DayExecutions {
  entries: TaskLogEntry[];
  /** Whether a line of tco's inbox changed them: the days the plugin recomputes the summary of when it folds (LogReconciler mutatedDates). */
  changed: boolean;
}

/** The snapshot's executions of one day, with tco's unfolded lines laid over them. */
export function executionsOf(month: MonthLog, dateKey: string): DayExecutions {
  const executions = month.snapshot?.taskExecutions;
  const entries = isObject(executions) ? executions[dateKey] : undefined;
  const snapshotEntries = Array.isArray(entries) ? entries.filter(isObject) as TaskLogEntry[] : [];
  return mergeExecutions(snapshotEntries, month.unfolded, dateKey);
}

/**
 * The execution log: the plugin's monthly snapshot `<log>/YYYY-MM-tasks.json`
 * and the per-device inbox `<log>/inbox/<deviceId>/YYYY-MM.jsonl`.
 *
 * tco never writes the snapshot (the plugin owns it and its revision). A stop
 * appends one delta line to tco's own inbox; the plugin folds it into the
 * snapshot the next time it reconciles.
 */
export class ExecutionLogService {
  constructor(
    private readonly vault: VaultService,
    private readonly pathService: PathService,
    private readonly config: Pick<ConfigService, 'configPath' | 'loadDeviceId'>,
  ) {}

  /**
   * The executions of one day: the snapshot, plus the lines in tco's own inbox
   * past the snapshot's processedCursor, which the plugin has not folded yet
   * (nobody folds them while Obsidian is closed). Folded lines are not read
   * again, so a deletion or edit made in Obsidian stays.
   * A missing or unreadable file counts as empty, as in the plugin's loadTodayExecutions. With `strict` it throws as in
   * loadMonth, and so does a snapshot whose executions of the day are there but are not a list.
   */
  async loadExecutionsForDate(dateKey: string, options: { strict?: boolean } = {}): Promise<TaskLogEntry[]> {
    const month = await this.loadMonth(dateKey.slice(0, 7), options);
    return this.entriesForDate(month, dateKey, options.strict === true);
  }

  /** Only a verified moved row or tco duplicate may skip an unreadable snapshot. Still check every complete inbox record. */
  async loadExecutionsForStop(dateKey: string, verifiedId: boolean): Promise<TaskLogEntry[]> {
    const month = await this.readMonth(dateKey.slice(0, 7), 'stop', !verifiedId);
    return this.entriesForDate(month, dateKey, !verifiedId);
  }

  private entriesForDate(month: MonthLog, dateKey: string, strict: boolean): TaskLogEntry[] {
    const executions = month.snapshot?.taskExecutions ?? {};
    if (strict && !(isObject(executions) && Array.isArray(executions[dateKey] ?? []))) {
      throw new TcoError('io_error', `Execution log snapshot is broken: ${this.getSnapshotPath(dateKey.slice(0, 7))} (the executions of ${dateKey} are not a list)`);
    }
    return executionsOf(month, dateKey).entries;
  }

  /**
   * One month's snapshot and tco's unfolded inbox lines. With `strict`, a
   * snapshot that cannot be read or parsed (one cut short as JSON is read once more after a moment), an inbox that
   * cannot be read or whose last line does not parse (read once more after a moment too), or a ~/.tcorc that does not
   * say which inbox is tco's, throws an error naming the file instead of counting as empty. Only a file that is not
   * there is empty then: one in a folder tco may not search, of which existsSync says "not there", throws too.
   */
  async loadMonth(monthKey: string, options: { strict?: boolean } = {}): Promise<MonthLog> {
    return this.readMonth(monthKey, options.strict === true ? 'strict' : 'lenient');
  }

  private async readMonth(monthKey: string, mode: ReadMode, strictSnapshot = mode !== 'lenient'): Promise<MonthLog> {
    if (!isValidMonthKey(monthKey)) throw new TcoError('invalid_argument', `Invalid month key: "${monthKey}"`);
    const snapshot = await this.readSnapshot(monthKey, strictSnapshot);
    const deviceId = await this.deviceId(mode !== 'lenient');
    if (!deviceId) return { snapshot, unfolded: [] };
    const records = await this.readDeltaLines(this.getDeltaPath(deviceId, monthKey), mode);
    return { snapshot, unfolded: unfoldedRecords(records, this.cursorOf(snapshot, deviceId)) };
  }

  /**
   * This device's inbox for a month as the plugin counts it: the lines that
   * parse, the snapshot's processedCursor for the device, and how many lines
   * past it the plugin has not folded yet. Throws when the inbox cannot be read.
   */
  async inboxStatus(deviceId: string, monthKey: string): Promise<{
    folder: string; path: string; lines: number; processedCursor: number; unfoldedLines: number;
  }> {
    const path = this.getDeltaPath(deviceId, monthKey);
    const records = await this.readDeltaLines(path, 'strict');
    const processedCursor = this.cursorOf(await this.readSnapshot(monthKey, false), deviceId);
    return {
      folder: posix.dirname(path),
      path,
      lines: records.length,
      processedCursor,
      unfoldedLines: unfoldedRecords(records, processedCursor).length,
    };
  }

  /** Append one upsert line for a finished execution to tco's inbox; returns the line written. */
  async appendUpsert(deviceId: string, dateKey: string, payload: TaskLogEntry, now: Date): Promise<ExecutionLogDeltaRecord> {
    return this.append('upsert', deviceId, dateKey, payload, now);
  }

  /**
   * Append one delete line that takes an execution off the log, as the
   * plugin's ExecutionLogService.removeTaskLogForInstanceOnDate does: the
   * payload is only `{ instanceId, taskId, taskPath }`, and LogReconciler
   * removes the entry with that instanceId on `dateKey`.
   */
  async appendDelete(
    deviceId: string,
    dateKey: string,
    target: { instanceId: string; taskId?: string; taskPath?: string },
    now: Date,
  ): Promise<ExecutionLogDeltaRecord> {
    const payload: TaskLogEntry = { instanceId: target.instanceId };
    if (target.taskId) payload.taskId = target.taskId;
    if (target.taskPath) payload.taskPath = target.taskPath;
    return this.append('delete', deviceId, dateKey, payload, now);
  }

  private async append(
    op: 'upsert' | 'delete',
    deviceId: string,
    dateKey: string,
    payload: TaskLogEntry,
    now: Date,
  ): Promise<ExecutionLogDeltaRecord> {
    if (!isValidDeviceId(deviceId)) throw new TcoError('invalid_argument', `Invalid deviceId: "${deviceId}"`);
    if (!isValidDayKey(dateKey)) throw new TcoError('invalid_argument', `Invalid date key: "${dateKey}"`);
    const monthKey = dateKey.slice(0, 7);
    const record: ExecutionLogDeltaRecord = {
      schemaVersion: DELTA_SCHEMA_VERSION,
      op,
      entryId: `${deviceId}:${now.getTime().toString(36)}:${randomBase36(8)}`,
      deviceId,
      monthKey,
      dateKey,
      recordedAt: now.toISOString(),
      payload: { ...payload },
    };
    const path = this.getDeltaPath(deviceId, monthKey);
    // A last line cut short (crash, sync conflict) has no newline; start on a fresh line so ours still parses.
    const existing = this.vault.fileExists(path) ? await this.vault.readFile(path) : '';
    const separator = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
    await this.vault.appendFile(path, `${separator}${JSON.stringify(record)}\n`);
    return record;
  }

  getDeltaPath(deviceId: string, monthKey: string): string {
    if (!isValidDeviceId(deviceId)) throw new TcoError('invalid_argument', `Invalid deviceId: "${deviceId}"`);
    if (!isValidMonthKey(monthKey)) throw new TcoError('invalid_argument', `Invalid month key: "${monthKey}"`);
    return `${this.pathService.getLogDataPath()}/${INBOX_FOLDER}/${deviceId}/${monthKey}.jsonl`;
  }

  /** The plugin's monthly snapshot `<log>/YYYY-MM-tasks.json`. */
  getSnapshotPath(monthKey: string): string {
    return `${this.pathService.getLogDataPath()}/${monthKey}-tasks.json`;
  }

  private async readSnapshot(monthKey: string, strict: boolean): Promise<Record<string, unknown> | null> {
    const path = this.getSnapshotPath(monthKey);
    const first = await this.parseSnapshot(path);
    if (!('reason' in first)) return first.snapshot;
    if (!strict) return null;
    // The plugin or a sync may be writing the file over; a moment later it reads whole.
    const second = first.halfWritten ? await wait(REREAD_DELAY_MS).then(() => this.parseSnapshot(path)) : first;
    if ('snapshot' in second && second.snapshot) return second.snapshot;
    // Gone after it was there broken (the plugin moves a broken month aside to rebuild it) is not "no log yet".
    const reason = 'reason' in second ? second.reason : `${first.reason}; then it was gone`;
    throw new TcoError('io_error', `Execution log snapshot is broken: ${path} (${reason})`);
  }

  /**
   * The snapshot as a JSON object, null when there is no file, or why it cannot be read as one: `halfWritten` when
   * it is not whole JSON, as a file read while it is written over.
   */
  private async parseSnapshot(path: string): Promise<{ snapshot: Record<string, unknown> | null } | { reason: string; halfWritten: boolean }> {
    try {
      const parsed: unknown = JSON.parse(await this.vault.readFile(path));
      return isObject(parsed) ? { snapshot: parsed } : { reason: 'not a JSON object', halfWritten: false };
    } catch (err) {
      if (isMissing(err)) return { snapshot: null };
      return { reason: err instanceof Error ? err.message : String(err), halfWritten: err instanceof SyntaxError };
    }
  }

  /** How many of this device's lines the plugin has folded into the snapshot (meta.processedCursor). */
  private cursorOf(snapshot: Record<string, unknown> | null, deviceId: string): number {
    const meta = snapshot?.meta;
    const cursors = isObject(meta) ? meta.processedCursor : undefined;
    const cursor = isObject(cursors) ? cursors[deviceId] : undefined;
    return typeof cursor === 'number' && Number.isInteger(cursor) && cursor > 0 ? cursor : 0;
  }

  /**
   * tco's device id, null when none was issued yet. A broken ~/.tcorc hides tco's inbox unless the read is strict;
   * then it is read once more after a moment, as tco may be writing it over in place (`tco init`, a first deviceId).
   */
  private async deviceId(strict: boolean): Promise<string | null> {
    const load = (): Promise<{ deviceId: string | null } | { error: unknown }> =>
      this.config.loadDeviceId().then(deviceId => ({ deviceId }), (error: unknown) => ({ error }));
    const first = await load();
    if ('deviceId' in first) return first.deviceId;
    if (!strict) return null;
    const second = await wait(REREAD_DELAY_MS).then(load);
    if ('deviceId' in second) return second.deviceId;
    const reason = second.error instanceof Error ? second.error.message : String(second.error);
    throw new TcoError('io_error', `Execution log inbox cannot be read: ${this.config.configPath} (${reason})`);
  }

  /**
   * Every line that parses as JSON, counted the way the plugin counts its cursor. With `strict`, a last line that does
   * not parse is read once more after a moment, as a tco may be adding it, and throws when it still does not: the
   * plugin skips it as well, so the run it held is not anywhere else.
   */
  private async readDeltaLines(path: string, mode: ReadMode): Promise<unknown[]> {
    const first = await this.parseDeltaLines(path, mode !== 'lenient');
    if (mode === 'lenient' || first.cut === undefined) return first.records;
    const second = await wait(REREAD_DELAY_MS).then(() => this.parseDeltaLines(path, true));
    if (!second.missing && (second.cut === undefined || mode === 'stop')) return second.records;
    const reason = second.cut ?? `${first.cut}; then it was gone`;
    // A broken last line may also be whole up to its newline (NULs, a bad merge), so the words fit both.
    throw new TcoError('io_error', `Execution log inbox cannot be read: ${path} (the last line is cut short or broken: ${reason})`);
  }

  private async parseDeltaLines(path: string, strict: boolean): Promise<{ records: unknown[]; cut?: string; missing?: true }> {
    let content: string;
    try {
      content = await this.vault.readFile(path);
    } catch (err) {
      if (isMissing(err)) return { records: [], missing: true };
      if (!strict) return { records: [] };
      const reason = err instanceof Error ? err.message : String(err);
      throw new TcoError('io_error', `Execution log inbox cannot be read: ${path} (${reason})`);
    }
    const lines = content.split(/\r?\n/).filter(line => line.trim().length > 0);
    const records: unknown[] = [];
    let cut: string | undefined;
    lines.forEach((line, index) => {
      try {
        records.push(JSON.parse(line));
      } catch (err) {
        // The plugin skips a line it cannot parse; so does tco.
        if (index === lines.length - 1) cut = err instanceof Error ? err.message : String(err);
      }
    });
    return { records, cut };
  }
}
