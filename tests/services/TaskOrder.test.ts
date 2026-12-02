import type { DayState, TaskInstance } from '../../src/types';
import { duplicateOrders, orderKeyOf } from '../../src/services/TaskOrder';

const SLOTS = ['0:00-8:00', '8:00-12:00', '12:00-16:00', '16:00-0:00'];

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
  return { ...source, instanceId: `${source.task.taskId}_2026-02-26_dup-x`, state: 'idle', slotKey, isDuplicate: true };
}

const DUP = 'tc-task-a_2026-02-26_dup-x';

describe('orderKeyOf (plugin TaskChuteView.getOrderKey)', () => {
  it('keys a duplicate by its instance and any other row by its task', () => {
    const own = row('a', 'idle');
    expect(orderKeyOf(own)).toBe('tc-task-a::8:00-12:00');
    expect(orderKeyOf(duplicateOf(own))).toBe(`${DUP}::8:00-12:00`);
  });
});

describe('duplicateOrders (plugin assignDuplicateOrder)', () => {
  it('takes the midpoint between the source and the next row of the same state', () => {
    const a = row('a', 'idle');
    const b = row('b', 'idle');
    const saved = dayState({ 'tc-task-a::8:00-12:00': 100, 'tc-task-b::8:00-12:00': 300 });

    expect(duplicateOrders([a, b], saved, SLOTS, a, duplicateOf(a))).toEqual({ [`${DUP}::8:00-12:00`]: 200 });
  });

  it('renumbers the peers when no whole number is left between them, as calculateSimpleOrder does', () => {
    const a = row('a', 'idle');
    const b = row('b', 'idle');
    const saved = dayState({ 'tc-task-a::8:00-12:00': 100, 'tc-task-b::8:00-12:00': 101 });

    // The plugin saves the renumbered rows on its next save; without `b`, a reload would put the duplicate first.
    expect(duplicateOrders([a, b], saved, SLOTS, a, duplicateOf(a))).toEqual({
      'tc-task-b::8:00-12:00': 200,
      [`${DUP}::8:00-12:00`]: 150,
    });
  });

  it('numbers done rows by start time, whatever orders were saved for them', () => {
    const early = row('early', 'done', { startTime: '08:10:00' });
    const late = row('late', 'done', { startTime: '09:10:00' });
    const saved = dayState({ 'tc-task-early::8:00-12:00': 900, 'tc-task-late::8:00-12:00': 5 });

    expect(duplicateOrders([late, early], saved, SLOTS, early, duplicateOf(early))).toEqual({
      'tc-task-early_2026-02-26_dup-x::8:00-12:00': 150,
    });
  });

  it('puts unscheduled idle rows without an order above the saved ones', () => {
    const saved = row('saved', 'idle');
    const fresh = row('fresh', 'idle', { createdMillis: 5 });
    const orders = duplicateOrders([saved, fresh], dayState({ 'tc-task-saved::8:00-12:00': 100 }), SLOTS, fresh, duplicateOf(fresh));

    // ensureOrdersForSlot gives `fresh` minOrder - 100 = 0; the duplicate goes between it and `saved`.
    expect(orders).toEqual({ 'tc-task-fresh::8:00-12:00': 0, 'tc-task-fresh_2026-02-26_dup-x::8:00-12:00': 50 });
  });

  it('breaks a tie of created times by the shown title, as TaskOrderManager.getTaskTitle does', () => {
    const titled = (name: string, title: string): TaskInstance => {
      const base = row(name, 'idle', { createdMillis: 5 });
      return { ...base, task: { ...base.task, frontmatter: { title } } };
    };
    const a = titled('a', 'Zeta');
    const b = titled('b', 'Alpha');
    const orders = duplicateOrders([a, b], dayState({}), SLOTS, a, duplicateOf(a));

    // Sorted Alpha (b), Zeta (a): b gets 100 and a 0, counting down; by file name a would get 100.
    expect(orders).toEqual({ 'tc-task-a::8:00-12:00': 0, [`${DUP}::8:00-12:00`]: 50 });
  });

  it('appends to the end of another slot', () => {
    const a = row('a', 'idle');
    const other = row('other', 'idle', { slotKey: '12:00-16:00' });
    const saved = dayState({ 'tc-task-a::8:00-12:00': 100, 'tc-task-other::12:00-16:00': 700 });

    expect(duplicateOrders([a, other], saved, SLOTS, a, duplicateOf(a, '12:00-16:00'))).toEqual({
      [`${DUP}::12:00-16:00`]: 800,
    });
  });

  it('gives no order to rows of a slot that is not configured, as ensureOrdersAcrossSlots skips them', () => {
    const a = row('a', 'idle', { slotKey: '9:00-13:00' });
    const b = row('b', 'idle', { slotKey: '9:00-13:00' }, '10:00');

    // Unordered peers are numbered by calculateSimpleOrder's seed (100, 200 by name).
    expect(duplicateOrders([a, b], dayState({}), SLOTS, a, duplicateOf(a))).toEqual({
      'tc-task-a::9:00-13:00': 100,
      'tc-task-b::9:00-13:00': 200,
      [`${DUP}::9:00-13:00`]: 150,
    });
  });
});
