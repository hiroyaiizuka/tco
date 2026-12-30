import type { DayState, MonthlyDayStateFile, HiddenRoutine, DeletedInstance, TaskLogEntry } from '../types/index.js';
import type { ExecutionLogService } from './ExecutionLogService.js';
import type { VaultService } from './VaultService.js';
import type { PathService } from './PathService.js';
import { DANGEROUS_KEYS, isValidDayKey, isValidMonthKey, safeFromEntries } from '../utils/security.js';
import { formatDate } from '../utils/date.js';
import { generateInstanceId } from '../utils/id.js';
import { text } from '../utils/logKeys.js';
import { isObject } from '../utils/object.js';
import { TcoError } from '../utils/tcoError.js';
import { isMissing } from '../utils/unreadable.js';
import { isUtf8 } from '../utils/utf8.js';

const DAY_STATE_VERSION = '1.0';

export type RunLog = Pick<ExecutionLogService, 'loadExecutionsForDate'>;

function createEmptyDayState(): DayState {
  return {
    hiddenRoutines: [],
    deletedInstances: [],
    duplicatedInstances: [],
    slotOverrides: {},
    orders: {},
  };
}

const DAY_KEYS_TCO_VALIDATES = new Set([
  'hiddenRoutines',
  'deletedInstances',
  'duplicatedInstances',
  'slotOverrides',
  'slotOverridesMeta',
  'orders',
  'ordersMeta',
]);
const MONTH_KEYS_TCO_VALIDATES = new Set(['days', 'metadata']);
const METADATA_KEYS_TCO_VALIDATES = new Set(['version', 'lastUpdated']);
const DAY_ARRAY_KEYS = ['hiddenRoutines', 'deletedInstances', 'duplicatedInstances'] as const;
const DAY_MAP_KEYS = ['slotOverrides', 'slotOverridesMeta', 'orders', 'ordersMeta', 'recipeProgress'] as const;

/** Why a parsed monthly state file does not have a valid DayState shape, or null when it does. */
export function findStateShapeProblem(state: unknown): string | null {
  if (!isObject(state)) return 'root must be a JSON object';
  if (Object.hasOwn(state, 'days')) {
    if (!isObject(state.days)) return 'days must be a JSON object';
    for (const [dayKey, dayValue] of Object.entries(state.days)) {
      if (DANGEROUS_KEYS.has(dayKey)) continue;
      if (!isValidDayKey(dayKey)) return `days.${dayKey} is not a valid date key (expected YYYY-MM-DD)`;
      if (!isObject(dayValue)) return `days.${dayKey} must be a JSON object`;
      for (const key of DAY_ARRAY_KEYS) {
        if (Object.hasOwn(dayValue, key) && !Array.isArray(dayValue[key])) {
          return `days.${dayKey}.${key} must be a JSON array`;
        }
      }
      if (Object.hasOwn(dayValue, 'comments') && dayValue.comments !== null && !Array.isArray(dayValue.comments)) {
        return `days.${dayKey}.comments must be a JSON array`;
      }
      for (const key of DAY_MAP_KEYS) {
        if (Object.hasOwn(dayValue, key) && !isObject(dayValue[key])) {
          return `days.${dayKey}.${key} must be a JSON object`;
        }
      }
    }
  }
  if (Object.hasOwn(state, 'metadata') && !isObject(state.metadata)) {
    return 'metadata must be a JSON object';
  }
  return null;
}

/**
 * Carry every key tco does not validate (comments, recipeProgress, keys the
 * plugin adds later) through unchanged, so writing the month back keeps them.
 */
function copyKeysOutside(
  source: Record<string, unknown>,
  validated: ReadonlySet<string>,
  target: Record<string, unknown>,
): void {
  if (Array.isArray(source)) return;
  for (const [key, value] of Object.entries(source)) {
    if (validated.has(key) || DANGEROUS_KEYS.has(key)) continue;
    target[key] = value;
  }
}

function cloneDayState(state: DayState): DayState {
  return JSON.parse(JSON.stringify(state)) as DayState;
}

export class DayStateService {
  private cache = new Map<string, MonthlyDayStateFile>();

  constructor(
    private readonly vault: VaultService,
    private readonly pathService: PathService,
  ) {}

  /** `<log>/YYYY-MM-state.json`. */
  getStatePath(monthKey: string): string {
    if (!isValidMonthKey(monthKey)) {
      throw new TcoError('invalid_argument', `Invalid month key format: "${monthKey}". Expected YYYY-MM.`);
    }
    return `${this.pathService.getLogDataPath()}/${monthKey}-state.json`;
  }

  private getMonthKey(dateStr: string): string {
    return dateStr.slice(0, 7);
  }

  /** Load DayState for a specific date (YYYY-MM-DD) */
  async loadDay(dateStr: string): Promise<DayState> {
    const monthKey = this.getMonthKey(dateStr);
    const month = await this.loadMonth(monthKey);
    if (!month.days[dateStr]) {
      month.days[dateStr] = createEmptyDayState();
    }
    return cloneDayState(month.days[dateStr]);
  }

  /**
   * The instanceIds of the duplicates registered on any day of any month: `tco move` before LEV-721 registered one that ran on
   * the day moved to, while its timer and run kept theirs. A month that cannot be read, or listed, names none, and `onUnreadable` is told.
   */
  async duplicateIdsOfAllMonths(onUnreadable?: (error: unknown) => void): Promise<Set<string>> {
    const entries = await this.vault.listEntries(this.pathService.getLogDataPath()).catch((error: unknown) => void onUnreadable?.(error)) ?? [];
    const monthKeys = entries.map(({ name }) => /^(.{7})-state\.json$/u.exec(name)?.[1] ?? '').filter(isValidMonthKey);
    const months = await Promise.all(monthKeys.map(monthKey => this.loadMonth(monthKey).catch((error: unknown) => onUnreadable?.(error))));
    return new Set(months.flatMap(month => Object.values(month?.days ?? {}))
      .flatMap(day => day.duplicatedInstances.map(entry => entry.instanceId)));
  }

  /** Save DayState for a specific date */
  async saveDay(dateStr: string, state: DayState): Promise<void> {
    const monthKey = this.getMonthKey(dateStr);
    const month = await this.loadMonth(monthKey);
    month.days[dateStr] = cloneDayState(state);
    month.metadata.lastUpdated = new Date().toISOString();
    await this.writeMonth(monthKey, month);
  }

  /** Update DayState with a mutator function */
  async updateDay(dateStr: string, mutator: (state: DayState) => DayState | void): Promise<DayState> {
    const monthKey = this.getMonthKey(dateStr);
    // Start from the file as it is now: the plugin may have saved since this month was cached.
    this.cache.delete(monthKey);
    const month = await this.loadMonth(monthKey);
    const current = month.days[dateStr] ?? createEmptyDayState();
    const working = cloneDayState(current);
    const result = (mutator(working) as DayState) || working;
    month.days[dateStr] = cloneDayState(result);
    month.metadata.lastUpdated = new Date().toISOString();
    await this.writeMonth(monthKey, month);
    return cloneDayState(month.days[dateStr]);
  }

  /**
   * Inspect a month's state file without caching or writing: returns `'present'` when it exists and has a valid shape,
   * `'missing'` only when it does not exist, and throws `io_error` when it cannot be read, parsed, or validated.
   */
  async inspectMonth(monthKey: string): Promise<'present' | 'missing'> {
    const parsed = await this.readMonthFile(this.getStatePath(monthKey));
    return parsed === null ? 'missing' : 'present';
  }

  /**
   * Make the plugin reload without writing back a stale month. A trailing LF
   * changes the raw content hash the plugin checks for its own writes, while
   * keeping every JSON value, including metadata.lastUpdated. The
   * plugin watches `*-state.json` and, 500 ms after a change it did not write,
   * reloads the board, which re-reads running-task.json and folds the inbox
   * (TaskChuteView.setupEventListeners / scheduleExternalStateChangeProcessing).
   *
   * The current month with no file yet gets the plugin's empty month: the
   * plugin reloads on the file's create as on its modify, and with no file at
   * all the board never learns of tco's write. The create never replaces a
   * file the plugin wrote in the meantime; that one is touched instead. An
   * earlier month with no file is poked through the current month. A file it
   * cannot read, parse or validate, or cannot create, is left alone: the write
   * tco poked for is already done, and the board picks it up on its next
   * reload. Returns whether it wrote.
   */
  async touchMonth(monthKey: string, now: Date): Promise<boolean> {
    const path = this.getStatePath(monthKey);
    let parsed: Record<string, unknown> | null;
    try {
      parsed = await this.readMonthFile(path);
    } catch {
      return false;
    }
    if (parsed === null) {
      // Any month's state file makes the view reload, so a month without one is
      // poked through the current month: an earlier month's file may only not
      // have synced here yet, and an empty one made now could win over it.
      const currentMonth = this.getMonthKey(formatDate(now));
      if (monthKey !== currentMonth) return this.touchMonth(currentMonth, now);
      const empty = this.normalizeMonthlyState({});
      empty.metadata.lastUpdated = now.toISOString();
      const created = await this.vault.createFile(path, JSON.stringify(empty, null, 2)).catch(() => undefined);
      if (created === undefined) return false;
      if (created) {
        this.cache.delete(monthKey);
        return true;
      }
      try {
        parsed = await this.readMonthFile(path);
      } catch {
        return false;
      }
      if (parsed === null) return false;
    }
    if (!isObject(parsed.metadata)) return false;
    try {
      return await this.vault.appendMonthNotification(path, async () => {
        const current = await this.readMonthFile(path).catch(() => null);
        return isObject(current?.metadata);
      });
    } finally {
      this.cache.delete(monthKey);
    }
  }

  /** When the entry was deleted; an entry from an older plugin has only `timestamp` (plugin: getEffectiveDeletedAt). */
  static deletedAtOf(entry: DeletedInstance): number {
    return entry.deletedAt ?? entry.timestamp ?? 0;
  }

  /**
   * The restoredAt the plugin stamps on a tombstone it brings back: past now,
   * past the previous restore, and past the deletion (or hide), so it stops
   * counting (deletedAt >= restoredAt) and the newer stamp wins when devices merge.
   */
  static restoredAtFor(takenOffAt: number | undefined, prevRestoredAt: number | undefined, nowMs: number): number {
    const base = takenOffAt ?? 0;
    return Math.max(prevRestoredAt ?? 0, nowMs, base > 0 ? base + 1 : nowMs);
  }

  /** An entry from an older plugin with no time at all (plugin: isLegacyDeletionEntry); a permanent one still hides its note. */
  static isLegacyDeletion(entry: DeletedInstance): boolean {
    return !(entry.restoredAt && entry.restoredAt > 0) && !(DayStateService.deletedAtOf(entry) > 0);
  }

  /** Check if a deleted instance is actually deleted (deletedAt >= restoredAt) */
  static isDeleted(entry: DeletedInstance): boolean {
    const deletedAt = DayStateService.deletedAtOf(entry);
    if (deletedAt === 0) return false;
    const restoredAt = entry.restoredAt ?? 0;
    return deletedAt >= restoredAt;
  }

  /** Whether a day's deletions remove this instance (see deletionMatches). */
  static isInstanceDeleted(
    dayState: DayState,
    path: string,
    instanceId: string,
    taskId: string | undefined,
    dateKey?: string,
  ): boolean {
    return dayState.deletedInstances.some(entry =>
      DayStateService.isInForce(entry) && DayStateService.deletionMatches(entry, path, instanceId, taskId, dateKey));
  }

  /** Whether a deletion entry still takes effect: deleted after its last restore, or from an older plugin with no time at all (plugin: isDeletedEntry || isLegacyDeletionEntry). */
  static isInForce(entry: DeletedInstance): boolean {
    return DayStateService.isDeleted(entry) || DayStateService.isLegacyDeletion(entry);
  }

  /** The plugin's instanceId for a note's row that has not run that day (TaskLoaderService.baseInstanceId). */
  static pluginRowId(path: string, dateKey: string): string {
    return `${path}_${dateKey}_base`;
  }

  /** Whether an entry names that row of a note. The plugin holds a note's path in NFC, whatever the disk does. */
  private static namesPluginRow(entry: Pick<HiddenRoutine, 'instanceId'>, path: string, dateKey: string): boolean {
    return text(entry.instanceId)?.normalize('NFC') === DayStateService.pluginRowId(path, dateKey).normalize('NFC');
  }

  /** giveFreeIds appends a 2 for each collision. Unlike the plain base id, this id does not belong to the place alone. */
  private static ownsNumberedRow(entry: DeletedInstance, path: string, dateKey: string, taskId?: string): boolean | undefined {
    const date = /_(\d{4}-\d{2}-\d{2})_base2+$/u.exec(text(entry.instanceId) ?? '')?.[1];
    if (date !== dateKey) return undefined;
    return entry.taskId ? entry.taskId === taskId : !!path && text(entry.path)?.normalize('NFC') === path.normalize('NFC');
  }

  /**
   * Whether an entry is a mark of the tco delete that took the task's own row off that day: one deletion leaves a mark
   * per row, `<taskId>::<date>` among them, all with its deletedAt (0: an older plugin's, with no time).
   */
  static markOfSameDeletion(day: DayState, taskId: string, dateKey: string): (entry: DeletedInstance) => boolean {
    const ownInstanceId = generateInstanceId(taskId, dateKey);
    const deletions = new Set(day.deletedInstances.filter(entry => entry.instanceId === ownInstanceId).map(DayStateService.deletedAtOf).filter(Boolean));
    return entry => entry.taskId === taskId && entry.deletionType === 'temporary' && deletions.has(DayStateService.deletedAtOf(entry));
  }

  /**
   * Whether an entry is a temporary deletion in force on the row the plugin gives the note at `path` that day. The id is
   * made of the place, and the plugin hides a row by the id alone: whose note was there then makes no difference to it.
   */
  static hidesPluginRow(entry: DeletedInstance, path: string, dateKey: string): boolean {
    return entry.deletionType === 'temporary' && DayStateService.isInForce(entry) && DayStateService.namesPluginRow(entry, path, dateKey);
  }

  /**
   * Whether a mark on that row, not known to be of `taskId` itself (undefined: it is, or it is on another row), may be
   * lifted for the note of `taskId` now at `path`, or for one about to be made there (no `taskId`). Not while a run of
   * another task is logged with the id: the deleted run would be back, and the board still has no row for the note then.
   * While the log cannot be read, only a mark that names no task is, for a note that is there already.
   */
  async marksToLift(path: string, dateKey: string, log: RunLog, taskId?: string): Promise<(entry: DeletedInstance) => boolean | undefined> {
    return DayStateService.marksToLiftWith(await log.loadExecutionsForDate(dateKey, { strict: true }).catch(() => undefined), path, dateKey, taskId);
  }

  /** marksToLift with the day's log read already (undefined: it cannot be). */
  static marksToLiftWith(executions: TaskLogEntry[] | undefined, path: string, dateKey: string, taskId?: string): (entry: DeletedInstance) => boolean | undefined {
    const runs = executions?.filter(({ instanceId }) => DayStateService.namesPluginRow({ instanceId }, path, dateKey));
    return entry => {
      if (taskId && entry.deletionType === 'temporary') {
        const own = DayStateService.ownsNumberedRow(entry, path, dateKey, taskId);
        if (own !== undefined) return own && !executions?.some(run => run.instanceId === entry.instanceId && run.taskId && run.taskId !== taskId);
      }
      if (!DayStateService.hidesPluginRow(entry, path, dateKey) || (taskId && entry.taskId === taskId)) return undefined;
      return runs ? !runs.some(run => !taskId || (run.taskId || entry.taskId || taskId) !== taskId) : !!taskId && !entry.taskId;
    };
  }

  /** Whether the day, as its file is now, hides any note at `path` from the plugin's board (isVisibleInstance); an older plugin's hide is the path itself. No while tco cannot read it. */
  async isPlaceHidden(path: string, dateKey: string): Promise<boolean> {
    this.clearCache();
    const day = await this.loadDay(dateKey).catch(createEmptyDayState);
    const isHere = (entry: { path?: string }): boolean => text(entry.path ?? entry)?.normalize('NFC') === path.normalize('NFC');
    return day.deletedInstances.some(entry => DayStateService.isInForce(entry) &&
      (DayStateService.namesPluginRow(entry, path, dateKey) || (entry.deletionType === 'permanent' && isHere(entry)))) ||
      day.hiddenRoutines.some(entry => DayStateService.isHidden(entry) && (entry.instanceId ? DayStateService.namesPluginRow(entry, path, dateKey) : isHere(entry)));
  }

  /**
   * Whether a deletion entry is about this instance: one naming the instance, or a
   * permanent deletion of the task or its note (plugin DayStateStoreService.isDeleted). A
   * temporary entry naming another instance (a duplicate, a run) is about that one only;
   * one naming no instance is about the whole task, as tco has always read it (the plugin
   * reads it as about nothing). Given the day, the task's own row (tco's `<taskId>::<date>`)
   * also answers to the plugin's `<path>_<date>_base`, unless the entry is of another task, whose note was there before.
   */
  static deletionMatches(
    entry: DeletedInstance,
    path: string,
    instanceId: string,
    taskId: string | undefined,
    dateKey?: string,
  ): boolean {
    if (entry.instanceId) {
      if (entry.instanceId === instanceId) return true;
      const isOwnRow = !!dateKey && instanceId === generateInstanceId(taskId || path, dateKey) && (!entry.taskId || entry.taskId === taskId);
      if (isOwnRow && (DayStateService.namesPluginRow(entry, path, dateKey) || DayStateService.ownsNumberedRow(entry, path, dateKey, taskId))) return true;
    } else if (entry.deletionType !== 'permanent') {
      return !!taskId && entry.taskId === taskId;
    }
    return entry.deletionType === 'permanent' && ((!!taskId && entry.taskId === taskId) || (!!path && entry.path === path));
  }

  /**
   * Whether a day's hides take this row of the note at `path` off: one naming an instance hides that one, one naming none (null, or no
   * `instanceId` at all, which the plugin does not count) every row. Given the day, the task's own row also answers to the plugin's
   * `<path>_<date>_base`, unless the entry is at another path: of a task whose note was here before, as in deletionMatches.
   */
  static isInstanceHidden(dayState: DayState, path: string, instanceId: string, dateKey?: string): boolean {
    return dayState.hiddenRoutines.some(entry => DayStateService.hidesRow(entry, path, instanceId, dateKey));
  }

  static hidesRow(entry: HiddenRoutine, path: string, instanceId: string, dateKey?: string): boolean {
    if (!DayStateService.isHidden(entry)) return false;
    if (entry.instanceId === instanceId) return true;
    if (text(entry.path)?.normalize('NFC') !== path.normalize('NFC')) return false;
    return entry.instanceId == null || (!!dateKey && DayStateService.namesPluginRow(entry, path, dateKey));
  }

  /** Hide every row of the routine at `path`, unless such a hide is in force already. */
  static hideRoutine(state: DayState, path: string, hiddenAt: number): void {
    if (state.hiddenRoutines.some(entry => entry.path === path && entry.instanceId === null && DayStateService.isHidden(entry))) return;
    state.hiddenRoutines.push({ path, instanceId: null, hiddenAt });
  }

  /** Lift the marks that keep the task's own row off the day, not a duplicate's, and tell whether there were any. `isLifted`: marksToLift's. */
  static bringRowBack(state: DayState, path: string, taskId: string, dateKey: string, nowMs: number, isLifted?: (entry: DeletedInstance) => boolean | undefined): boolean {
    const ownId = generateInstanceId(taskId, dateKey);
    const isOfSameDeletion = DayStateService.markOfSameDeletion(state, taskId, dateKey);
    const deleted = state.deletedInstances.filter(entry => DayStateService.isInForce(entry) &&
      (isLifted?.(entry) ?? (DayStateService.deletionMatches(entry, path, ownId, taskId, dateKey) || isOfSameDeletion(entry) ||
        (!entry.instanceId && !entry.taskId && entry.path === path))));
    const hidden = state.hiddenRoutines.filter(entry => DayStateService.hidesRow(entry, path, ownId, dateKey));
    for (const entry of deleted) entry.restoredAt = DayStateService.restoredAtFor(DayStateService.deletedAtOf(entry), entry.restoredAt, nowMs);
    for (const entry of hidden) entry.restoredAt = DayStateService.restoredAtFor(entry.hiddenAt, entry.restoredAt, nowMs);
    return deleted.length + hidden.length > 0;
  }

  /** Check if a hidden routine is actually hidden */
  static isHidden(entry: HiddenRoutine): boolean {
    const hiddenAt = entry.hiddenAt ?? 0;
    const restoredAt = entry.restoredAt ?? 0;
    if (hiddenAt === 0) return restoredAt === 0;
    return hiddenAt >= restoredAt;
  }

  /**
   * Read and validate a monthly state file; returns null only when no file exists there (ENOENT / ENOTDIR).
   * Unreadable files (directories, permission errors, invalid UTF-8), invalid JSON, and invalid shapes throw io_error.
   */
  private async readMonthFile(path: string): Promise<Record<string, unknown> | null> {
    let bytes: Buffer;
    try {
      bytes = await this.vault.readFileBytes(path);
    } catch (err) {
      if (isMissing(err)) return null;
      if (err instanceof TcoError) throw err;
      const reason = err instanceof Error ? err.message : String(err);
      throw new TcoError('io_error', `Day state file cannot be read: ${path} (${reason})`);
    }
    if (!isUtf8(bytes)) {
      throw new TcoError('io_error', `Day state file cannot be read: ${path} (not valid UTF-8)`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(bytes.toString('utf-8')) as unknown;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new TcoError('io_error', `Failed to parse day state file: ${path}. ${reason}`);
    }
    const problem = findStateShapeProblem(parsed);
    if (problem) {
      throw new TcoError('io_error', `Day state file has an invalid shape: ${path} (${problem})`);
    }
    return parsed as Record<string, unknown>;
  }

  private async loadMonth(monthKey: string): Promise<MonthlyDayStateFile> {
    if (this.cache.has(monthKey)) return this.cache.get(monthKey)!;

    const path = this.getStatePath(monthKey);
    const parsed = await this.readMonthFile(path);
    const monthly = this.normalizeMonthlyState(parsed ?? {});

    this.cache.set(monthKey, monthly);
    return monthly;
  }

  private async writeMonth(monthKey: string, month: MonthlyDayStateFile): Promise<void> {
    const path = this.getStatePath(monthKey);
    const payload = JSON.stringify(month, null, 2);
    await this.vault.writeFile(path, payload);
    this.cache.set(monthKey, month);
  }

  private normalizeMonthlyState(state: unknown): MonthlyDayStateFile {
    const normalized: MonthlyDayStateFile = {
      days: {},
      metadata: { version: DAY_STATE_VERSION, lastUpdated: new Date().toISOString() },
    };

    if (state && typeof state === 'object') {
      const record = state as { days?: Record<string, unknown>; metadata?: Record<string, unknown> };
      copyKeysOutside(state as Record<string, unknown>, MONTH_KEYS_TCO_VALIDATES, normalized);
      if (record.days && typeof record.days === 'object') {
        for (const [key, value] of Object.entries(record.days)) {
          if (!isValidDayKey(key)) continue;
          normalized.days[key] = this.normalizeDayState(value);
        }
      }
      if (record.metadata && typeof record.metadata === 'object') {
        const meta = record.metadata as { version?: unknown; lastUpdated?: unknown };
        if (typeof meta.version === 'string') normalized.metadata.version = meta.version;
        if (typeof meta.lastUpdated === 'string') normalized.metadata.lastUpdated = meta.lastUpdated;
        copyKeysOutside(record.metadata, METADATA_KEYS_TCO_VALIDATES, normalized.metadata);
      }
    }

    return normalized;
  }

  private normalizeDayState(value: unknown): DayState {
    const day = createEmptyDayState();
    if (!value || typeof value !== 'object') return day;

    const record = value as Record<string, unknown>;

    if (Array.isArray(record.hiddenRoutines)) {
      day.hiddenRoutines = record.hiddenRoutines.filter(Boolean) as HiddenRoutine[];
    }
    if (Array.isArray(record.deletedInstances)) {
      day.deletedInstances = record.deletedInstances.filter(Boolean) as DeletedInstance[];
    }
    if (Array.isArray(record.duplicatedInstances)) {
      day.duplicatedInstances = record.duplicatedInstances.filter(Boolean) as DayState['duplicatedInstances'];
    }
    if (record.slotOverrides && typeof record.slotOverrides === 'object') {
      day.slotOverrides = safeFromEntries(
        Object.entries(record.slotOverrides as Record<string, unknown>)
          .filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
      );
    }
    if (record.slotOverridesMeta && typeof record.slotOverridesMeta === 'object') {
      const entries = Object.entries(record.slotOverridesMeta as Record<string, unknown>)
        .filter(([, val]) => {
          if (!val || typeof val !== 'object') return false;
          const m = val as { slotKey?: unknown; updatedAt?: unknown };
          return typeof m.slotKey === 'string' && typeof m.updatedAt === 'number';
        });
      if (entries.length > 0) {
        day.slotOverridesMeta = safeFromEntries(
          entries.map(([key, val]) => {
            const m = val as { slotKey: string; updatedAt: number };
            return [key, { slotKey: m.slotKey, updatedAt: m.updatedAt }] as [string, { slotKey: string; updatedAt: number }];
          }),
        );
      }
    }
    if (record.orders && typeof record.orders === 'object') {
      day.orders = safeFromEntries(
        Object.entries(record.orders as Record<string, unknown>)
          .filter((entry): entry is [string, number] => typeof entry[1] === 'number'),
      );
    }
    if (record.ordersMeta && typeof record.ordersMeta === 'object') {
      const entries = Object.entries(record.ordersMeta as Record<string, unknown>)
        .filter(([, val]) => {
          if (!val || typeof val !== 'object') return false;
          const m = val as { order?: unknown; updatedAt?: unknown };
          return typeof m.order === 'number' && typeof m.updatedAt === 'number';
        });
      if (entries.length > 0) {
        day.ordersMeta = safeFromEntries(
          entries.map(([key, val]) => {
            const m = val as { order: number; updatedAt: number };
            return [key, { order: m.order, updatedAt: m.updatedAt }] as [string, { order: number; updatedAt: number }];
          }),
        );
      }
    }

    copyKeysOutside(record, DAY_KEYS_TCO_VALIDATES, day);

    return day;
  }

  clearCache(): void {
    this.cache.clear();
  }
}
