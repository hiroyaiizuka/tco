import assert from 'node:assert/strict';
import { isDeepStrictEqual as equal } from 'node:util';
import { revisions } from './plugin.mjs';

function touch(row, has) {
  if (!row.comment) {
    assert.equal(row.touch, false);
    assert.deepEqual(row.events, ['tco.read']);
    return has({ pc: 'end', disk: false, fresh: false, live: false });
  }
  const present = list => equal(list, [row.comment]);
  const late = ['create', 'last'].includes(row.order);
  assert(row.events.includes('debounce:500') && row.events.includes('reload'));
  assert.equal(present(row.before), !late);
  has({ pc: 'written', disk: present(row.after), payload: present(row.payload) },
    row.order === 'reopen' ? 'between' : row.order);
  has({ pc: 'end', disk: present(row.final), live: present(row.live), fresh: present(row.reopened) });
}

function stop(row, has) {
  const observed = state => ({
    copies: ['zero', 'one', 'two'][state.copies],
    logged: state.logs.length === 1 && state.logs[0].instanceId === row.start.instanceId,
    running: state.timers.some(t => t.instanceId === row.start.instanceId),
    other: state.timers.some(t => equal(t, row.newTimer)),
    edited: state.note.includes('手で追記した行'),
  });
  if (row.retry) has({ pc: 'failed', ...observed(row.partial) }, row.order === 'edit' ? 'after' : row.order);
  has({ pc: 'end', ...observed(row.final) });
}

function move(row, has) {
  function observed(state) {
    return {
      src: equal(state.from, row.initial.from),
      dst: !state.to.duplicatedInstances.length ? 'empty' :
        equal(state.to, row.initial.from) ? 'copies' : 'edited',
      note: state.target === row.initial.target ? 'from' : 'to',
      peer: equal(state.comments, row.peer.comments),
    };
  }
  has({ pc: 'moved', ...observed(row.committed) }, 'normal');
  if (row.retry) has({ pc: 'retry', ...observed(row.partial),
    result: row.first.error.includes('Nothing was moved') ? 'undone' : 'partial' });
  const result = row.retry ?? row.first;
  has({ pc: 'end', ...observed(row.final), result: result.success && row.final.target === result.movedDate?.to ? 'ok' : 'wrong' });
}

export const specs = {
  Touch: { id: '01', count: 30, control: 6, orders: ['first', 'between', 'reopen', 'last', 'new', 'create', 'unreadable'],
    match: touch, fault: 'SaveFirst ReadMonth Rename' },
  Stop: { id: '05', count: 25, control: 4, orders: ['normal', 'before', 'blocked', 'after', 'edit'],
    match: stop, fault: 'Upsert Copy Remove' },
  Move: { id: '06', count: 18, control: 10, orders: ['normal', 'undo', 'refuse'],
    match: move, fault: 'ToMonth FromMonth Append Conflict UndoFrom UndoTo' },
};

export function match(spec, label, graph, rows, verdict) {
  const current = label === 'current';
  const control = spec.id === '06' ? 'undo' : spec.orders[0];
  const orders = current ? spec.orders : [control];
  assert.equal(graph.filter(s => s.pc === 'start').length, 1);
  assert.deepEqual(graph.filter(s => s.pc === 'end').map(s => s.order).sort(), [...orders].sort());
  const names = orders.flatMap(order => {
    if (order === 'unreadable') return ['01/tco'];
    const name = current || label === 'normal' ? order : label;
    return spec.id === '01' ? revisions.map(rev => '01/' + rev + '/' + name) : [spec.id + '/' + name];
  });
  let violation = false;
  for (const name of names) {
    const matches = rows.filter(r => r.name === name);
    assert.equal(matches.length, 1, 'Missing or repeated ' + name);
    const [row] = matches;
    assert.equal(row.order, current ? (name === '01/tco' ? 'unreadable' : name.split('/').at(-1)) : control);
    assert.equal(typeof row.ok, 'boolean');
    if (!row.ok) violation = true;
    spec.match(row, (fields, order = row.order) => {
      assert(graph.some(s => s.order === order && Object.entries(fields).every(([k, v]) => s[k] === v)),
        name + ' unmatched ' + JSON.stringify({ order, ...fields }));
    });
  }
  assert.equal(verdict.status, violation ? 'violation' : 'pass', 'replay / model decision');
  console.log('MATCH', label, names.join(' '));
}
