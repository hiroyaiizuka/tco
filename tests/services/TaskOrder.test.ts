import type { DayState, TaskInstance } from '../../src/types';
import { duplicateOrders, orderKeyOf } from '../../src/services/TaskOrder';

function row(name: string, state: TaskInstance['state'], extra: Partial<TaskInstance> = {}, scheduledTime?: string): TaskInstance {
  return {
    task: { filePath: `TaskChute/Task/${name}.md`, frontmatter: {}, name, taskId: `tc-task-${name}`, scheduledTime },
    instanceId: `tc-task-${name}::2026-02-26`,
    state,
    slotKey: '8:00-12:00',
    date: '2026-02-26',
    ...extra,
  };
}

function dayState(orders: Record<string, number>): DayState {
  return { hiddenRoutines: [], deletedInstances: [], duplicatedInstances: [], slotOverrides: {}, orders };
}

function duplicateOf(source: TaskInstance, slotKey = source.slotKey): TaskInstance {
  return { ...source, instanceId: `${source.instanceId}::dup-x`, state: 'idle', slotKey, isDuplicate: true };
}

describe('orderKeyOf (plugin TaskChuteView.getOrderKey)', () => {
  it('keys a duplicate by its instance and any other row by its task', () => {
    const own = row('a', 'idle');
    expect(orderKeyOf(own)).toBe('tc-task-a::8:00-12:00');
    expect(orderKeyOf(duplicateOf(own))).toBe('tc-task-a::2026-02-26::dup-x::8:00-12:00');
  });
});

describe('duplicateOrders (plugin assignDuplicateOrder)', () => {
  it('takes the midpoint between the source and the next row of the same state', () => {
    const a = row('a', 'idle');
    const b = row('b', 'idle');
    const orders = duplicateOrders([a, b], dayState({ 'tc-task-a::8:00-12:00': 100, 'tc-task-b::8:00-12:00': 300 }), a, duplicateOf(a));

    expect(orders).toEqual({ 'tc-task-a::2026-02-26::dup-x::8:00-12:00': 200 });
  });

  it('renumbers the peers when no whole number is left between them, as calculateSimpleOrder does', () => {
    const a = row('a', 'idle');
    const b = row('b', 'idle');
    const orders = duplicateOrders([a, b], dayState({ 'tc-task-a::8:00-12:00': 100, 'tc-task-b::8:00-12:00': 101 }), a, duplicateOf(a));

    expect(orders['tc-task-a::2026-02-26::dup-x::8:00-12:00']).toBe(150);
  });

  it('numbers done rows by start time, whatever orders were saved for them', () => {
    const early = row('early', 'done', { startTime: '08:10:00' });
    const late = row('late', 'done', { startTime: '09:10:00' });
    const saved = dayState({ 'tc-task-early::8:00-12:00': 900, 'tc-task-late::8:00-12:00': 5 });

    expect(duplicateOrders([late, early], saved, early, duplicateOf(early))).toEqual({
      'tc-task-early::2026-02-26::dup-x::8:00-12:00': 150,
    });
  });

  it('puts unscheduled idle rows without an order above the saved ones', () => {
    const saved = row('saved', 'idle');
    const fresh = row('fresh', 'idle', { createdMillis: 5 });
    const orders = duplicateOrders([saved, fresh], dayState({ 'tc-task-saved::8:00-12:00': 100 }), fresh, duplicateOf(fresh));

    // ensureOrdersForSlot gives `fresh` minOrder - 100 = 0; the duplicate goes between it and `saved`.
    expect(orders).toEqual({ 'tc-task-fresh::8:00-12:00': 0, 'tc-task-fresh::2026-02-26::dup-x::8:00-12:00': 50 });
  });

  it('appends to the end of another slot', () => {
    const a = row('a', 'idle');
    const other = row('other', 'idle', { slotKey: '12:00-16:00' });
    const saved = dayState({ 'tc-task-a::8:00-12:00': 100, 'tc-task-other::12:00-16:00': 700 });

    expect(duplicateOrders([a, other], saved, a, duplicateOf(a, '12:00-16:00'))).toEqual({
      'tc-task-a::2026-02-26::dup-x::12:00-16:00': 800,
    });
  });
});
