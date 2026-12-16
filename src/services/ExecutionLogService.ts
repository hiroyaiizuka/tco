import { randomBytes } from 'node:crypto';
import { posix } from 'node:path';
import type { ExecutionLogDeltaRecord, TaskLogEntry } from '../types/index.js';
import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import { computeExecutionInstanceKey, text } from '../utils/logKeys.js';
import { isValidDayKey, isValidMonthKey } from '../utils/security.js';
import { TcoError } from '../utils/tcoError.js';
import { isValidDeviceId } from './ConfigService.js';
import { isObject } from '../utils/object.js';
import { isMissing } from '../utils/unreadable.js';

const INBOX_FOLDER = 'inbox';
/** Where the plugin reads lines: its older versions wrote them to `.inbox`. */
const INBOX_FOLDERS = [INBOX_FOLDER, '.inbox'];
const DELTA_SCHEMA_VERSION = 1;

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

/** Every line of an inbox that parses as JSON, counted the way the plugin counts its cursor: it skips the others, and so does tco. */
function parseDeltaLines(inbox: string): unknown[] {
  return inbox.split(/\r?\n/).filter(line => line.trim().length > 0).flatMap(line => {
    try {
      return [JSON.parse(line) as unknown];
    } catch {
      return [];
    }
  });
}

/** An upsert or a delete of one execution: a line of an inbox, or the entry of the snapshot. */
type Operation = Pick<ExecutionLogDeltaRecord, 'op' | 'payload'> & Partial<ExecutionLogDeltaRecord>;

const stringOf = (value: unknown): string => (typeof value === 'string' ? value : '');

/** The lines of an inbox about one instance on one day. Any op but `summary` and `delete` is an upsert, as in the plugin. */
function operationsOn(inbox: string, dateKey: string, instanceId: string): Operation[] {
  return (parseDeltaLines(inbox).filter(isObject) as unknown as Operation[]).filter(line =>
    line.dateKey === dateKey && line.op !== 'summary' && isObject(line.payload) && text(line.payload.instanceId) === instanceId);
}

/** Port of the plugin's LogReconciler.compareIdentityOperationOrder: the later one sorts last, a delete after its equals. */
function compareOperations(a: Operation, b: Operation): number {
  for (const key of ['recordedAt', 'deviceId', 'entryId'] as const) {
    const [left, right] = [stringOf(a[key]), stringOf(b[key])];
    if (left !== right) return left < right ? -1 : 1;
  }
  return Number(a.op === 'delete') - Number(b.op === 'delete');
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
    private readonly loadDeviceId: () => Promise<string | null>,
  ) {}

  /**
   * The executions of one day: the snapshot, plus the lines in tco's own inbox
   * past the snapshot's processedCursor, which the plugin has not folded yet
   * (nobody folds them while Obsidian is closed). Folded lines are not read
   * again, so a deletion or edit made in Obsidian stays.
   * A missing or unreadable file counts as empty, as in the plugin's loadTodayExecutions.
   */
  async loadExecutionsForDate(dateKey: string): Promise<TaskLogEntry[]> {
    return executionsOf(await this.loadMonth(dateKey.slice(0, 7)), dateKey).entries;
  }

  /**
   * One month's snapshot and tco's unfolded inbox lines. With `strict`, a
   * snapshot that cannot be read or parsed, or an inbox that cannot be read,
   * throws an error naming the file instead of counting as empty.
   */
  async loadMonth(monthKey: string, options: { strict?: boolean } = {}): Promise<MonthLog> {
    if (!isValidMonthKey(monthKey)) throw new TcoError('invalid_argument', `Invalid month key: "${monthKey}"`);
    const snapshot = await this.readSnapshot(monthKey, options.strict === true);
    const deviceId = await this.loadDeviceId();
    if (!deviceId) return { snapshot, unfolded: [] };
    const records = await this.readDeltaLines(this.getDeltaPath(deviceId, monthKey), options.strict === true);
    return { snapshot, unfolded: unfoldedRecords(records, this.cursorOf(snapshot, deviceId)) };
  }

  /**
   * What the log has of a run (its instanceId and start) before tco stops it: an earlier stop logged it and left the
   * timer. Nothing more is read, and there is nothing, while tco's own inbox has no line of the run. Else the lines of
   * every device and the entry of the snapshot are laid over each other in the plugin's order, whatever its cursors
   * say; a delete, or another start, drops what came before it. One of them that cannot be read throws: it may be the
   * last word.
   */
  async loggedRun(deviceId: string, dateKey: string, run: { instanceId: string; startTime: string }): Promise<TaskLogEntry | undefined> {
    const monthKey = dateKey.slice(0, 7);
    const path = this.getDeltaPath(deviceId, monthKey);
    const isOfRun = ({ op, payload }: Operation): boolean => op !== 'delete' && text(payload.startTime) === run.startTime;
    const operations = operationsOn(this.vault.fileExists(path) ? await this.vault.readFile(path) : '', dateKey, run.instanceId);
    if (!operations.some(isOfRun)) return undefined;
    try {
      for (const inbox of INBOX_FOLDERS.map(folder => `${this.pathService.getLogDataPath()}/${folder}`)) {
        for (const device of await this.vault.listFolders(inbox)) {
          const other = `${inbox}/${device}/${monthKey}.jsonl`;
          if (other !== path) operations.push(...operationsOn(await this.readIfThere(other), dateKey, run.instanceId));
        }
      }
      operations.sort(compareOperations);
      const stored = await this.storedEntry(monthKey, dateKey, run.instanceId);
      if (stored) {
        const at = stringOf(stored.recordedAt);
        const isLater = ({ op, recordedAt }: Operation): boolean => stringOf(recordedAt) > at || (stringOf(recordedAt) === at && op === 'delete');
        const later = operations.findIndex(isLater);
        operations.splice(later < 0 ? operations.length : later, 0, { op: 'upsert', payload: stored });
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new TcoError('io_error', `${reason} An earlier stop logged this run, and tco cannot see the comment and levels it has there: nothing was written, and the timer is still running.`);
    }
    return operations.reduce<TaskLogEntry | undefined>(
      (logged, operation) => (isOfRun(operation) ? { ...logged, ...operation.payload } : undefined),
      undefined,
    );
  }

  /** The snapshot's entry of an instance on a day. Executions that are there, but not as the plugin writes them, throw. */
  private async storedEntry(monthKey: string, dateKey: string, instanceId: string): Promise<TaskLogEntry | undefined> {
    const executions = (await this.readSnapshot(monthKey, true))?.taskExecutions ?? {};
    const entries = isObject(executions) ? executions[dateKey] ?? [] : undefined;
    if (!Array.isArray(entries)) {
      throw new Error(`Execution log snapshot is broken: ${this.getSnapshotPath(monthKey)} (no list of executions on ${dateKey})`);
    }
    return (entries.filter(isObject) as TaskLogEntry[]).find(entry => text(entry.instanceId) === instanceId);
  }

  private async readIfThere(path: string): Promise<string> {
    return this.vault.readFile(path).catch((err: unknown) => {
      if (isMissing(err)) return '';
      throw err;
    });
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
    const records = await this.readDeltaLines(path, true);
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
    try {
      if (!this.vault.fileExists(path)) return null;
      const parsed: unknown = JSON.parse(await this.vault.readFile(path));
      if (isObject(parsed)) return parsed;
      if (strict) throw new Error('not a JSON object');
      return null;
    } catch (err) {
      if (!strict) return null;
      const reason = err instanceof Error ? err.message : String(err);
      throw new TcoError('io_error', `Execution log snapshot is broken: ${path} (${reason})`);
    }
  }

  /** How many of this device's lines the plugin has folded into the snapshot (meta.processedCursor). */
  private cursorOf(snapshot: Record<string, unknown> | null, deviceId: string): number {
    const meta = snapshot?.meta;
    const cursors = isObject(meta) ? meta.processedCursor : undefined;
    const cursor = isObject(cursors) ? cursors[deviceId] : undefined;
    return typeof cursor === 'number' && Number.isInteger(cursor) && cursor > 0 ? cursor : 0;
  }

  private async readDeltaLines(path: string, strict = false): Promise<unknown[]> {
    try {
      return this.vault.fileExists(path) ? parseDeltaLines(await this.vault.readFile(path)) : [];
    } catch (err) {
      if (!strict) return [];
      const reason = err instanceof Error ? err.message : String(err);
      throw new TcoError('io_error', `Execution log inbox cannot be read: ${path} (${reason})`);
    }
  }
}
