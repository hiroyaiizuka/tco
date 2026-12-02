import { randomBytes } from 'node:crypto';
import type { ExecutionLogDeltaRecord, TaskLogEntry } from '../types/index.js';
import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import { computeExecutionInstanceKey } from '../utils/logKeys.js';
import { isValidDayKey, isValidMonthKey } from '../utils/security.js';
import { isValidDeviceId } from './ConfigService.js';

const INBOX_FOLDER = 'inbox';
const DELTA_SCHEMA_VERSION = 1;

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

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
): TaskLogEntry[] {
  const entries = [...snapshotEntries];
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
      if (index >= 0) entries.splice(index, 1);
    } else if (existing) {
      entries[index] = { ...existing, ...entry };
    } else {
      entries.push(entry);
    }
  }
  return entries;
}

/** The lines the plugin has not folded: those past the snapshot's cursor for that device (all of them if the cursor overshoots, as the plugin then replays). */
export function unfoldedRecords(records: unknown[], cursor: number): ExecutionLogDeltaRecord[] {
  const start = cursor > 0 && cursor <= records.length ? cursor : 0;
  return records.slice(start).filter(isObject) as unknown as ExecutionLogDeltaRecord[];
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
    throw new Error(`The execution's recordedAt "${stored}" sorts after now; the change would not take effect. Make it in Obsidian.`);
  }
  return next;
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
    const monthKey = dateKey.slice(0, 7);
    const snapshot = await this.readSnapshot(monthKey);
    const entries = snapshot ? this.entriesOf(snapshot, dateKey) : [];
    const deviceId = await this.loadDeviceId();
    if (!deviceId) return entries;
    const records = await this.readDeltaLines(this.getDeltaPath(deviceId, monthKey));
    return mergeExecutions(entries, unfoldedRecords(records, this.cursorOf(snapshot, deviceId)), dateKey);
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
    if (!isValidDeviceId(deviceId)) throw new Error(`Invalid deviceId: "${deviceId}"`);
    if (!isValidDayKey(dateKey)) throw new Error(`Invalid date key: "${dateKey}"`);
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
    if (!isValidDeviceId(deviceId)) throw new Error(`Invalid deviceId: "${deviceId}"`);
    if (!isValidMonthKey(monthKey)) throw new Error(`Invalid month key: "${monthKey}"`);
    return `${this.pathService.getLogDataPath()}/${INBOX_FOLDER}/${deviceId}/${monthKey}.jsonl`;
  }

  private async readSnapshot(monthKey: string): Promise<Record<string, unknown> | null> {
    const path = `${this.pathService.getLogDataPath()}/${monthKey}-tasks.json`;
    try {
      if (!this.vault.fileExists(path)) return null;
      const parsed: unknown = JSON.parse(await this.vault.readFile(path));
      return isObject(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  private entriesOf(snapshot: Record<string, unknown>, dateKey: string): TaskLogEntry[] {
    const executions = snapshot.taskExecutions;
    const entries = isObject(executions) ? executions[dateKey] : undefined;
    return Array.isArray(entries) ? entries.filter(isObject) as TaskLogEntry[] : [];
  }

  /** How many of this device's lines the plugin has folded into the snapshot (meta.processedCursor). */
  private cursorOf(snapshot: Record<string, unknown> | null, deviceId: string): number {
    const meta = snapshot?.meta;
    const cursors = isObject(meta) ? meta.processedCursor : undefined;
    const cursor = isObject(cursors) ? cursors[deviceId] : undefined;
    return typeof cursor === 'number' && Number.isInteger(cursor) && cursor > 0 ? cursor : 0;
  }

  /** Every line that parses as JSON, counted the way the plugin counts its cursor. */
  private async readDeltaLines(path: string): Promise<unknown[]> {
    try {
      if (!this.vault.fileExists(path)) return [];
      const lines = (await this.vault.readFile(path)).split(/\r?\n/).filter(line => line.trim().length > 0);
      const records: unknown[] = [];
      for (const line of lines) {
        try {
          records.push(JSON.parse(line));
        } catch {
          // The plugin skips a line it cannot parse; so does tco.
        }
      }
      return records;
    } catch {
      return [];
    }
  }
}
