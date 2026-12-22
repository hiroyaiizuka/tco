import assert from 'node:assert/strict';
import { revisions } from './plugin.mjs';
import { stopChecks } from './stop.mjs';

export function checkControls(id, rows, compare) {
  const failures = [];
  function reject(name, field, mutate) {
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
      console.log('REJECTED', label);
    }
  }
  const flip = row => { row.ok = !row.ok; };
  function rejectReport(order, label, change) {
    reject('05/' + order, label, row => {
      row.first.error = change(row.first.error);
      const checks = stopChecks(row);
      assert.equal(checks.report.ok, false, label);
      assert.equal(checks.detailsOk, false, label);
    });
  }
  if (id === '01') {
    for (const sha of revisions) {
      const prefix = '01/' + sha + '/';
      for (const order of ['create', 'last']) {
        for (const key of ['beforeNotify', 'afterNotify']) {
          reject(prefix + order, key, row => { row[key] = row.saved; });
        }
        reject(prefix + order, 'missing save', row => { row.saved = []; });
      }
      reject(prefix + 'between', 'false pass', flip);
      reject(prefix + 'first', 'false failure', flip);
    }
  }
  if (id === '05') {
    for (const order of ['before', 'blocked', 'after']) {
      rejectReport(order, 'false report', () =>
        'The timer is stopped. No execution log was saved. The project note does not have the comment.');
    }
    rejectReport('blocked', 'missing log', text => text.replace(' The run is in the execution log already, with any comment.', ''));
    rejectReport('blocked', 'missing timer', text => text.slice(text.indexOf('The run is')));
    reject('05/after', 'false pass', flip);
    reject('05/blocked', 'false failure', flip);
  }
  if (id === '06') reject('06/refuse', 'false failure', flip);
  compare(rows);
  assert.deepEqual(failures, [], 'Accepted invalid evidence');
  console.log('RESTORED', id);
}
