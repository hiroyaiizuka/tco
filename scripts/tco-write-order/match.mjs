import assert from 'node:assert/strict';
import { isDeepStrictEqual as equal } from 'node:util';
import { revisions } from './plugin.mjs';
import { monthChecks, monthOrders } from './month.mjs';
import { stopChecks, stopOrders } from './stop.mjs';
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
  has({ pc: 'written', disk: present(row.after), payload: present(row.payload) },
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
    receipt: state.receipt,
  });
  if (row.retry) has({ pc: 'failed', ...observed(row.partial) }, row.order === 'edit' ? 'after' : row.order);
  const end = observed(row.final);
  has({ pc: 'end', ...end }, row.order, end.logged && end.copies === 'one' && !end.running &&
    end.other === (row.order !== 'normal') && end.edited === (row.order === 'edit') && end.receipt === 'none');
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
  Touch: { id: '01', match: touch, checks: monthChecks, control: 'first', orders: monthOrders,
    counts: { normal: 7, fault: 6, unfixed: 30, current: 38 },
    paths: { fault: 'SaveFirst ReadMonth Rename', unfixed: 'ReadMonth PluginSave Rename' } },
  Stop: { id: '05', match: stop, checks: stopChecks, control: 'normal', orders: stopOrders,
    counts: { normal: 5, fault: 4, unfixed: 25, current: 34 },
    paths: { fault: 'Upsert Copy Remove', unfixed: 'Upsert Copy TimerConflict StartOther Upsert Copy Remove' } },
  Move: { id: '06', match: move, checks: moveChecks, control: 'undo', orders: { current: ['normal', 'undo', 'refuse'] },
    counts: { normal: 10, fault: 10, current: 18 },
    paths: { fault: 'ToMonth FromMonth Append Conflict UndoFrom UndoTo' } },
};

/** The current code lost or repeated a record, which its model never does. Every other mismatch is a plain assertion. */
export class Violation extends assert.AssertionError {
  constructor(names, routes) {
    super({ message: 'Lost or repeated record ' + names.join(' ') });
    this.routes = routes;
  }
}

export function match(spec, label, graph, rows, verdict) {
  const orders = spec.orders[label] ?? [spec.control];
  assert.equal(graph.filter(s => s.pc === 'start').length, 1);
  assert.deepEqual(graph.filter(s => s.pc === 'end').map(s => s.order).sort(), [...orders].sort());
  const wanted = orders.flatMap(order => {
    const route = { fault: 'fault', restore: 'restore', unfixed: 'unfixed/' + order }[label] ?? order;
    const places = spec.id !== '01' ? [spec.id] : order === 'unreadable' ? ['01/tco'] : revisions.map(rev => '01/' + rev);
    return places.map(place => ({ name: place + '/' + route, order }));
  });
  const observed = new Set();
  const routes = [];
  const violations = [];
  for (const { name, order } of wanted) {
    const matches = rows.filter(r => r.name === name);
    assert.equal(matches.length, 1, 'Missing or repeated ' + name);
    const [row] = matches;
    assert.equal(row.order, order);
    const checks = spec.checks(row);
    const checkpoints = [];
    // Replay reported this route, and its saved values say so again here.
    const broken = !['fault', 'unfixed'].includes(label) && checks.modelOk === false &&
      Object.entries(checks).every(([key, value]) => equal(row[key], value));
    spec.match(row, (fields, order = row.order, expected = true) => {
      const states = graph.filter(s => s.order === order && Object.entries(fields).every(([k, v]) => s[k] === v));
      if (broken) {
        checkpoints.push({ order, pc: fields.pc, kept: states.length === 1 ? states[0].kept : null, observed: expected });
        return;
      }
      assert.equal(states.length, 1, name + ' unmatched or ambiguous ' + JSON.stringify({ order, ...fields }));
      const [state] = states;
      assert.equal(state.kept, expected, name + ' Keep at ' + fields.pc);
      observed.add(state);
      checkpoints.push({ order, pc: fields.pc, kept: state.kept });
    });
    if (broken) {
      assert(checkpoints.some(point => !point.observed && point.kept !== false), name + ' no disagreement with Keep');
      violations.push(name);
      routes.push({ name, checkpoints, ...checks });
      continue;
    }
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
  if (violations.length) throw new Violation(violations, routes);
  return routes;
}
