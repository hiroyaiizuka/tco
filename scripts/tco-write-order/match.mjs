import assert from 'node:assert/strict';
import { isDeepStrictEqual as equal } from 'node:util';
import { revisions } from './plugin.mjs';
import { monthChecks } from './month.mjs';
import { stopChecks } from './stop.mjs';
import { moveChecks } from './move.mjs';

function touch(row, has) {
  if (!row.comment) {
    assert.equal(row.touch, false);
    assert.deepEqual(row.events, ['tco.read']);
    return has({ pc: 'end', disk: false, fresh: false, live: false });
  }
  const present = list => {
    assert(equal(list, []) || equal(list, [row.comment]), row.name + ' invalid comment evidence');
    return list.length === 1;
  };
  const late = ['create', 'last'].includes(row.order);
  const notify = ['sample.beforeNotify', row.order === 'create' ? 'notify.create' : 'notify.modify',
    'debounce:500', 'merge:' + row.month, 'reload', 'sample.afterNotify'];
  const append = [row.order === 'new' ? 'plugin.create' : 'plugin.modify', 'plugin.persisted'];
  assert.deepEqual(row.events.filter(event => !event.startsWith('tco.') && event !== 'EEXIST'),
    late ? [...notify, ...append] : [...append, ...notify], row.name + ' notification order');
  if (row.order !== 'create') assert.equal(present(row.before), !late, row.name);
  const written = row.order === 'reopen' ? 'between' : row.order;
  has({ pc: 'written', disk: present(row.after), payload: row.order === 'create' ? false : present(row.payload) },
    written, late || present(row.after));
  const before = { pc: row.order === 'reopen' ? 'opened' : 'written', disk: present(row.beforeNotify) };
  const after = { pc: late ? 'late' : 'merged', disk: present(row.afterNotify) };
  if (late) {
    assert.equal(row.beforeNotifyLive, null, row.name);
    assert.equal(row.afterNotifyLive, null, row.name);
  } else {
    before.live = present(row.beforeNotifyLive);
    after.live = present(row.afterNotifyLive);
  }
  has(before, row.order, !before.live || before.disk);
  has(after, row.order, !after.live || after.disk);
  if (late) has({ pc: 'merged', disk: present(row.saved), live: present(row.live) });
  const end = { pc: 'end', disk: present(row.final), live: present(row.live), fresh: present(row.reopened) };
  has(end, row.order, end.disk && end.live && end.fresh);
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
  const end = observed(row.final);
  has({ pc: 'end', ...end }, row.order, end.logged && end.copies === 'one' && !end.running &&
    end.other === (row.order !== 'normal') && end.edited === (row.order === 'edit'));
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
  if (row.retry) {
    const retry = observed(row.partial);
    const undone = row.first.error.includes('Nothing was moved');
    has({ pc: 'retry', ...retry, result: undone ? 'undone' : 'partial' }, row.order,
      retry.peer && retry.src && retry.note === 'from' && retry.dst === (undone ? 'empty' : 'edited'));
  }
  const result = row.retry ?? row.first;
  const end = observed(row.final);
  const ok = result.success && row.final.target === result.movedDate?.to;
  has({ pc: 'end', ...end, result: ok ? 'ok' : 'wrong' }, row.order,
    ok && end.peer && !end.src && end.note === 'to' && end.dst === (row.order === 'refuse' ? 'edited' : 'copies'));
}

export const specs = {
  Touch: { id: '01', count: 30, control: 6, orders: ['first', 'between', 'reopen', 'last', 'new', 'create', 'unreadable'],
    match: touch, checks: monthChecks, fault: 'SaveFirst ReadMonth Rename' },
  Stop: { id: '05', count: 25, control: 4, orders: ['normal', 'before', 'blocked', 'after', 'edit'],
    match: stop, checks: stopChecks, fault: 'Upsert Copy Remove' },
  Move: { id: '06', count: 18, control: 10, orders: ['normal', 'undo', 'refuse'],
    match: move, checks: moveChecks, fault: 'ToMonth FromMonth Append Conflict UndoFrom UndoTo' },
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
  const observed = new Set();
  const routes = [];
  for (const name of names) {
    const matches = rows.filter(r => r.name === name);
    assert.equal(matches.length, 1, 'Missing or repeated ' + name);
    const [row] = matches;
    assert.equal(row.order, current ? (name === '01/tco' ? 'unreadable' : name.split('/').at(-1)) : control);
    const checks = spec.checks(row);
    const checkpoints = [];
    spec.match(row, (fields, order = row.order, expected = true) => {
      const states = graph.filter(s => s.order === order && Object.entries(fields).every(([k, v]) => s[k] === v));
      assert.equal(states.length, 1, name + ' unmatched or ambiguous ' + JSON.stringify({ order, ...fields }));
      const [state] = states;
      assert.equal(state.kept, expected, name + ' Keep at ' + fields.pc);
      observed.add(state);
      checkpoints.push({ order, pc: fields.pc, kept: state.kept });
    });
    const kept = checkpoints.every(point => point.kept);
    assert.equal(checks.modelOk, kept, name + ' Keep / observed state');
    for (const [key, value] of Object.entries(checks)) {
      assert.deepEqual(row[key], value, name + ' inconsistent ' + key);
    }
    assert.equal(row.ok, kept && row.detailsOk, name + ' route decision');
    routes.push({ name, checkpoints, ...checks });
  }
  assert(graph.every(state => state.kept || observed.has(state)), 'Unmatched invariant violation');
  assert.equal(verdict.status, graph.every(state => state.kept) ? 'pass' : 'violation');
  return routes;
}
