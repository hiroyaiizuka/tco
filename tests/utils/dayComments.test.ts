import { dayComments, instanceComments, normalizeDayComments } from '../../src/utils/dayComments';

describe('day comments, read as the plugin reads them', () => {
  it('drops unusable entries and keeps the newer write of a duplicated id', () => {
    const comments = normalizeDayComments([
      null,
      { id: '', at: 1, text: 'no id' },
      { id: 'a', at: 'x', text: 'bad at' },
      { id: 'b', at: 1, text: 'old', updatedAt: 1 },
      { id: 'b', at: 1, text: 'new', updatedAt: 2 },
      { id: 'c', at: 5, text: 'no updatedAt', instanceId: '  ' },
    ]);

    expect(comments).toEqual([
      { id: 'b', at: 1, text: 'new', updatedAt: 2 },
      { id: 'c', at: 5, text: 'no updatedAt', updatedAt: 5 },
    ]);
    expect(normalizeDayComments({ not: 'an array' })).toEqual([]);
  });

  it('shows the day or one instance, oldest first, without deleted ones', () => {
    const comments = normalizeDayComments([
      { id: 'd2', at: 20, text: 'day later', updatedAt: 20 },
      { id: 'd1', at: 10, text: 'day', updatedAt: 10 },
      { id: 'i1', at: 15, text: 'task', instanceId: 'inst', updatedAt: 15 },
      { id: 'i2', at: 16, text: 'gone', instanceId: 'inst', updatedAt: 17, deletedAt: 17 },
    ]);

    expect(dayComments(comments).map(comment => comment.id)).toEqual(['d1', 'd2']);
    expect(instanceComments(comments, 'inst').map(comment => comment.id)).toEqual(['i1']);
    expect(instanceComments(comments, 'other')).toEqual([]);
    expect(instanceComments(comments, undefined)).toEqual([]);
    expect(instanceComments(comments, '')).toEqual([]);
  });
});
