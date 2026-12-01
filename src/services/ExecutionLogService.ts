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
 * Lay the delta lines tco wrote over the snapshot's executions for one day,
 * the way the plugin's LogReconciler folds an inbox: an execution is keyed by
 * computeExecutionInstanceKey, an upsert merges into the entry with the same
 * key, a delete removes it, and for one key the later recordedAt wins. A line
 * the plugin already folded finds its own copy in the snapshot and changes
 * nothing, so it does not matter which lines were folded.
 */
export function mergeExecutions(
  snapshotEntries: TaskLogEntry[],
  records: ExecutionLogDeltaRecord[],
  dateKey: string,
): TaskLogEntry[] {
  const byKey = new Map<string, TaskLogEntry>();
  for (const entry of snapshotEntries) {
    byKey.set(computeExecutionInstanceKey(entry), entry);
  }

  const relevant = records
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
    const existing = byKey.get(key);
    const isNewer = !existing || (entry.recordedAt ?? '') >= (existing.recordedAt ?? '');
    if (!isNewer) continue;
    if (record.op === 'delete') {
      byKey.delete(key);
    } else {
      byKey.set(key, { ...existing, ...entry });
    }
  }
  return [...byKey.values()];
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
   * the plugin has not folded yet (nobody folds them while Obsidian is closed).
   * A missing or unreadable file counts as empty, as in the plugin's loadTodayExecutions.
   */
  async loadExecutionsForDate(dateKey: string): Promise<TaskLogEntry[]> {
    const monthKey = dateKey.slice(0, 7);
    const snapshot = await this.readSnapshotEntries(monthKey, dateKey);
    const deviceId = await this.loadDeviceId();
    const records = deviceId ? await this.readDeltaRecords(this.getDeltaPath(deviceId, monthKey)) : [];
    return mergeExecutions(snapshot, records, dateKey);
  }

  /** Append one upsert line for a finished execution to tco's inbox; returns the line written. */
  async appendUpsert(deviceId: string, dateKey: string, payload: TaskLogEntry, now: Date): Promise<ExecutionLogDeltaRecord> {
    if (!isValidDeviceId(deviceId)) throw new Error(`Invalid deviceId: "${deviceId}"`);
    if (!isValidDayKey(dateKey)) throw new Error(`Invalid date key: "${dateKey}"`);
    const monthKey = dateKey.slice(0, 7);
    const record: ExecutionLogDeltaRecord = {
      schemaVersion: DELTA_SCHEMA_VERSION,
      op: 'upsert',
      entryId: `${deviceId}:${now.getTime().toString(36)}:${randomBase36(8)}`,
      deviceId,
      monthKey,
      dateKey,
      recordedAt: now.toISOString(),
      payload: { ...payload },
    };
    await this.vault.appendFile(this.getDeltaPath(deviceId, monthKey), `${JSON.stringify(record)}\n`);
    return record;
  }

  getDeltaPath(deviceId: string, monthKey: string): string {
    if (!isValidDeviceId(deviceId)) throw new Error(`Invalid deviceId: "${deviceId}"`);
    if (!isValidMonthKey(monthKey)) throw new Error(`Invalid month key: "${monthKey}"`);
    return `${this.pathService.getLogDataPath()}/${INBOX_FOLDER}/${deviceId}/${monthKey}.jsonl`;
  }

  private async readSnapshotEntries(monthKey: string, dateKey: string): Promise<TaskLogEntry[]> {
    const path = `${this.pathService.getLogDataPath()}/${monthKey}-tasks.json`;
    try {
      if (!this.vault.fileExists(path)) return [];
      const parsed: unknown = JSON.parse(await this.vault.readFile(path));
      if (!isObject(parsed) || !isObject(parsed.taskExecutions)) return [];
      const entries = parsed.taskExecutions[dateKey];
      return Array.isArray(entries) ? entries.filter(isObject) as TaskLogEntry[] : [];
    } catch {
      return [];
    }
  }

  private async readDeltaRecords(path: string): Promise<ExecutionLogDeltaRecord[]> {
    try {
      if (!this.vault.fileExists(path)) return [];
      const lines = (await this.vault.readFile(path)).split(/\r?\n/).filter(line => line.trim().length > 0);
      const records: ExecutionLogDeltaRecord[] = [];
      for (const line of lines) {
        try {
          const parsed: unknown = JSON.parse(line);
          if (isObject(parsed)) records.push(parsed as unknown as ExecutionLogDeltaRecord);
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
