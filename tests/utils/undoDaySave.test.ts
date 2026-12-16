import type { DayState } from '../../src/types';
import { undoDaySave } from '../../src/utils/undoDaySave';

const day = (more: Partial<DayState> = {}): DayState =>
  ({ hiddenRoutines: [], deletedInstances: [], duplicatedInstances: [], slotOverrides: {}, orders: {}, ...more });
const duplicate = (instanceId: string): DayState['duplicatedInstances'][number] => ({ instanceId, originalPath: 'a.md' });
const deleted = (taskId: string, restoredAt?: number): DayState['deletedInstances'][number] =>
  ({ taskId, deletionType: 'temporary', deletedAt: 1, ...(restoredAt === undefined ? {} : { restoredAt }) });

describe('undoDaySave', () => {
  const before = day({
    deletedInstances: [deleted('a'), deleted('b')], duplicatedInstances: [duplicate('mine')],
    slotOverrides: { a: 'none', b: 'none' }, orders: { a: 1 },
  });
  const after = day({
    deletedInstances: [deleted('a', 2), deleted('b')],
    slotOverrides: { b: 'none' }, slotOverridesMeta: { c: { slotKey: 'none', updatedAt: 1 } }, orders: { a: 2, c: 3 },
  });
  const save = { dateKey: '2026-02-26', before, after };

  it('gives the day as it was when nobody else saved it', () => {
    expect(undoDaySave(after, save)).toEqual(before);
  });

  it('takes back only the changes of that save, and keeps what others added, took off and changed since', () => {
    const theirs = { path: 'theirs.md', instanceId: null };
    const now = day({
      ...after, hiddenRoutines: [theirs], deletedInstances: [deleted('a', 2)], duplicatedInstances: [duplicate('theirs')],
      slotOverrides: { b: '8:00-12:00' }, orders: { a: 9, c: 3, d: 4 }, comments: [],
    });

    expect(undoDaySave(now, save)).toEqual(day({
      hiddenRoutines: [theirs], deletedInstances: [deleted('a')], duplicatedInstances: [duplicate('theirs'), duplicate('mine')],
      slotOverrides: { a: 'none', b: '8:00-12:00' }, slotOverridesMeta: {}, orders: { a: 9, d: 4 }, comments: [],
    }));
  });

  it('fails when others changed an entry the save added', () => {
    expect(() => undoDaySave(day({ ...after, deletedInstances: [deleted('a', 3), deleted('b')] }), save))
      .toThrow('another writer changed what tco saved there');
  });
});
