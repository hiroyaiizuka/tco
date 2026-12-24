import assert from 'node:assert/strict';
import { Violation } from './match.mjs';
import { revisions } from './plugin.mjs';
import { monthOrders } from './month.mjs';
import { stopChecks, stopOrders } from './stop.mjs';

export function checkControls(id, label, rows, compare) {
  const failures = [];
  function reject(name, field, mutate, violation = false) {
    const copy = structuredClone(rows);
    const row = copy.find(item => item.name === name);
    assert(row, name);
    mutate(row);
    const label = name + ' ' + field;
    try {
      compare(copy);
      failures.push(label);
    } catch (error) {
      if (!(error instanceof assert.AssertionError) || !error.message.includes(name)) throw error;
      // Only a real loss is a violation. Changed evidence never is.
      assert.equal(error instanceof Violation, violation, label);
      console.log('REJECTED', label);
    }
  }
  const flip = row => { row.ok = !row.ok; };
  // What the code without the fix really saved, filed as the current code's: a lost fix must be a violation.
  function rejectUnfixed(name) {
    const old = name.replace(/[^/]+$/, 'unfixed/$&');
    const row = rows.find(item => item.name === old);
    assert(row, old);
    reject(name, 'without the fix', current => Object.assign(current, structuredClone(row), { name }), true);
    reject(name, 'unreported loss', current => Object.assign(current, structuredClone(row), { name, ok: true }));
  }
  function rejectReport(order, label, change) {
    reject('05/' + order, label, row => {
      row.first.error = change(row.first.error);
      const checks = stopChecks(row);
      assert.equal(checks.report.ok, false, label);
      assert.equal(checks.detailsOk, false, label);
    });
  }
  if (label === 'unfixed') {
    const lost = id === '01' ? revisions.map(sha => '01/' + sha + '/unfixed/between') : ['05/unfixed/after'];
    for (const name of lost) reject(name, 'false pass', flip);
  } else if (id === '01') {
    for (const sha of revisions) {
      const prefix = '01/' + sha + '/';
      for (const order of ['create', 'last']) {
        for (const key of ['beforeNotify', 'afterNotify']) {
          reject(prefix + order, key, row => { row[key] = row.saved; });
        }
        reject(prefix + order, 'missing save', row => { row.saved = []; });
      }
      for (const order of monthOrders.lost) rejectUnfixed(prefix + order);
      reject(prefix + 'first', 'false failure', flip);
    }
  } else if (id === '05') {
    for (const order of ['before', 'blocked', 'after']) {
      rejectReport(order, 'false report', () =>
        'The timer is stopped. No execution log was saved. The project note does not have the comment.');
    }
    rejectReport('blocked', 'missing log', text => text.replace(' The run is in the execution log already, with any comment.', ''));
    rejectReport('blocked', 'missing timer', text => text.slice(text.indexOf('The run is')));
    for (const order of stopOrders.lost) rejectUnfixed('05/' + order);
    reject('05/blocked', 'false failure', flip);
  } else reject('06/refuse', 'false failure', flip);
  compare(rows);
  assert.deepEqual(failures, [], 'Accepted invalid evidence');
  console.log('RESTORED', id, label);
}
