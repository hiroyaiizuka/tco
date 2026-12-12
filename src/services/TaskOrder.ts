import type { DayState, TaskInstance } from '../types/index.js';
import { TcoError } from '../utils/tcoError.js';
import { timeToSeconds } from '../utils/date.js';
import { displayTitle } from '../utils/taskTitle.js';

/**
 * The board's order numbers, ported from the plugin's TaskOrderManager
 * (sortTaskInstancesByTimeOrder › applySavedOrders + ensureOrdersForSlot,
 * calculateSimpleOrder) and TaskMutationService.assignDuplicateOrder.
 */

type BoardState = 'done' | 'running' | 'idle';

/** Plugin TaskChuteView.normalizeState. */
export function boardState(state: TaskInstance['state']): BoardState {
  if (state === 'done') return 'done';
  if (state === 'running' || state === 'paused') return 'running';
  return 'idle';
}

/** Plugin TaskChuteView.getOrderKey: a duplicate is keyed by its instance, any other row by its task. */
export function orderKeyOf(inst: TaskInstance): string {
  const slot = inst.slotKey || 'none';
  if (inst.isDuplicate === true) return `${inst.instanceId}::${slot}`;
  return `${inst.task.taskId || inst.task.filePath}::${slot}`;
}

export function savedOrderOf(dayState: DayState, key: string): number | undefined {
  const order = Object.hasOwn(dayState.orders, key) ? dayState.orders[key] : undefined;
  if (Number.isFinite(order)) return order;
  const meta = dayState.ordersMeta && Object.hasOwn(dayState.ordersMeta, key) ? dayState.ordersMeta[key]?.order : undefined;
  return Number.isFinite(meta) ? meta : undefined;
}

interface Row {
  inst: TaskInstance;
  order?: number;
}

/** Seconds into the day of the row's start; the plugin compares the start moments. */
function startOf(row: Row): number | undefined {
  return timeToSeconds(row.inst.startTime);
}

/** Plugin TaskOrderManager.getScheduledMinutes. */
function scheduledMinutes(inst: TaskInstance): number | null {
  const value = inst.task.scheduledTime;
  if (typeof value !== 'string') return null;
  const [hours, minutes] = value.split(':');
  const h = Number.parseInt(hours ?? '', 10);
  const m = Number.parseInt(minutes ?? '', 10);
  if (Number.isNaN(h) || Number.isNaN(m)) return null;
  return h * 60 + m;
}

function createdOf(inst: TaskInstance): number | null {
  if (Number.isFinite(inst.createdMillis)) return inst.createdMillis!;
  return Number.isFinite(inst.task.createdMillis) ? inst.task.createdMillis! : null;
}

/** Plugin TaskOrderManager.ensureOrdersForSlot with forceDone, as every board sort runs it. */
function ensureOrdersForSlot(rows: Row[]): void {
  const done = rows.filter(row => boardState(row.inst.state) === 'done');
  const running = rows.filter(row => boardState(row.inst.state) === 'running');
  const idle = rows.filter(row => boardState(row.inst.state) === 'idle');

  let maxOrder = 0;
  let minOrder: number | null = null;
  const track = (value: number | undefined) => {
    if (typeof value === 'number' && Number.isFinite(value)) {
      maxOrder = Math.max(maxOrder, value);
      minOrder = minOrder === null ? value : Math.min(minOrder, value);
    }
  };
  const assign = (items: Row[], start: number, step: number) => {
    let cursor = start;
    for (const row of items) {
      row.order = cursor;
      track(cursor);
      cursor += step;
    }
  };

  assign([...done].sort((a, b) => (startOf(a) ?? Infinity) - (startOf(b) ?? Infinity)), 100, 100);

  running.forEach(row => track(row.order));
  const runningMissing = running.filter(row => row.order === undefined);
  if (runningMissing.length > 0) {
    runningMissing.sort((a, b) => (startOf(a) ?? 0) - (startOf(b) ?? 0));
    assign(runningMissing, maxOrder + 100, 100);
  }

  idle.forEach(row => track(row.order));
  const idleMissing = idle.filter(row => row.order === undefined);
  const unscheduled = idleMissing.filter(row => scheduledMinutes(row.inst) === null);
  const scheduled = idleMissing.filter(row => scheduledMinutes(row.inst) !== null);
  if (unscheduled.length > 0) {
    unscheduled.sort((a, b) => {
      const createdA = createdOf(a.inst) ?? Number.MIN_SAFE_INTEGER;
      const createdB = createdOf(b.inst) ?? Number.MIN_SAFE_INTEGER;
      if (createdA !== createdB) return createdA - createdB;
      const byTitle = displayTitle(a.inst.task).localeCompare(displayTitle(b.inst.task));
      if (byTitle !== 0) return byTitle;
      return a.inst.instanceId.localeCompare(b.inst.instanceId);
    });
    assign(unscheduled, minOrder !== null ? minOrder - 100 : 100, -100);
  }
  if (scheduled.length > 0) {
    scheduled.sort((a, b) => scheduledMinutes(a.inst)! - scheduledMinutes(b.inst)!);
    assign(scheduled, maxOrder + 100, 100);
  }
}

/** Plugin TaskOrderManager.normalizeOrdersForDrag. */
function normalizeForDrag(rows: Row[]): void {
  const sorted = [...rows].sort((a, b) => {
    const orderA = Number.isFinite(a.order) ? a.order! : Number.MAX_SAFE_INTEGER;
    const orderB = Number.isFinite(b.order) ? b.order! : Number.MAX_SAFE_INTEGER;
    if (orderA === orderB) return displayTitle(a.inst.task).localeCompare(displayTitle(b.inst.task));
    return orderA - orderB;
  });
  sorted.forEach((row, i) => {
    row.order = (i + 1) * 100;
  });
}

/** Plugin TaskOrderManager.calculateSimpleOrder: the order that puts a row at `targetIndex` among `peers`. */
function calculateSimpleOrder(targetIndex: number, peers: Row[]): number {
  if (peers.length === 0) return 100;
  const working = [...peers];
  if (working.some(row => !Number.isFinite(row.order))) normalizeForDrag(working);
  const sorted = working.sort((a, b) => a.order! - b.order!);
  const index = Math.min(Math.max(targetIndex, 0), sorted.length);
  if (index <= 0) return sorted[0].order! - 100;
  if (index >= sorted.length) return sorted[sorted.length - 1].order! + 100;

  const prev = sorted[index - 1].order!;
  const next = sorted[index].order!;
  if (next - prev <= 1) {
    normalizeForDrag(working);
    working.sort((a, b) => a.order! - b.order!);
    const normalizedPrev = working[index - 1]?.order ?? 0;
    return Math.floor((normalizedPrev + (working[index]?.order ?? normalizedPrev + 100)) / 2);
  }
  return Math.floor((prev + next) / 2);
}

/**
 * The orders to save for a duplicate of `source` placed in `duplicate.slotKey`:
 * the plugin's assignDuplicateOrder over the board's orders (saved ones, the rest
 * as ensureOrdersForSlot fills them in). Saved with the duplicate's order: the
 * source's when it has none saved, so a reload keeps the pair together (rows
 * without a saved order are placed around the saved ones, never between them),
 * and every row calculateSimpleOrder renumbered, which the plugin saves later.
 */
export function duplicateOrders(
  instances: TaskInstance[],
  dayState: DayState,
  slotKeys: string[],
  source: TaskInstance,
  duplicate: TaskInstance,
): Record<string, number> {
  const rows: Row[] = instances.map(inst => ({ inst, order: savedOrderOf(dayState, orderKeyOf(inst)) }));
  const sourceRow = rows.find(row => row.inst === source);
  if (!sourceRow) throw new TcoError('conflict', 'The source row is not on the board.');
  const sourceSaved = sourceRow.order;

  const bySlot = new Map<string, Row[]>();
  for (const row of rows) {
    const slot = row.inst.slotKey || 'none';
    bySlot.set(slot, [...(bySlot.get(slot) ?? []), row]);
  }
  // ensureOrdersAcrossSlots: only 'none' and the configured slots get orders.
  for (const slot of new Set(['none', ...slotKeys])) ensureOrdersForSlot(bySlot.get(slot) ?? []);

  const targetSlot = duplicate.slotKey || source.slotKey || 'none';
  const sourceSlot = source.slotKey || 'none';
  const peers = rows.filter(row =>
    (row.inst.slotKey || 'none') === targetSlot && boardState(row.inst.state) === boardState(source.state));
  const sortedPeers = [...peers].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const sourceIndex = targetSlot === sourceSlot ? sortedPeers.indexOf(sourceRow) : -1;
  const insertIndex = sourceIndex >= 0 ? sourceIndex + 1 : sortedPeers.length;

  const before = new Map(peers.map(row => [row, row.order]));
  const duplicateOrder = calculateSimpleOrder(insertIndex, peers);

  const orders: Record<string, number> = {};
  for (const row of peers) {
    if (row.order !== undefined && row.order !== before.get(row)) orders[orderKeyOf(row.inst)] = row.order;
  }
  if (sourceSaved === undefined && sourceRow.order !== undefined) orders[orderKeyOf(source)] = sourceRow.order;
  orders[orderKeyOf({ ...duplicate, slotKey: targetSlot })] = duplicateOrder;
  return orders;
}

/**
 * Write `orders` into a day with their ordersMeta (plugin TaskOrderManager.buildOrderMeta):
 * each key gets an updatedAt past now and past the one it had, so a merge keeps it.
 */
export function applyOrders(day: DayState, orders: Record<string, number>, now: Date): void {
  const meta = { ...day.ordersMeta };
  let cursor = now.getTime();
  for (const [key, order] of Object.entries(orders)) {
    const updatedAt = Math.max(cursor, (meta[key]?.updatedAt ?? -1) + 1);
    day.orders[key] = order;
    meta[key] = { order, updatedAt };
    cursor = updatedAt + 1;
  }
  day.ordersMeta = meta;
}
