import assert from 'node:assert/strict';
import { git, product } from './sandbox.mjs';
import { revisions, loadPlugin } from './plugin.mjs';
import { monthCase, monthFault, monthOrders, monthUnfixed } from './month.mjs';
import { stopCase, stopFault, stopOrders, stopUnfixed } from './stop.mjs';
import { moveCase, moveFault } from './move.mjs';

const head = git('.', 'rev-parse', 'HEAD');
const repo = process.argv[2];
let failed = 0;
const tco = product();
async function check(name, run, broken = false) {
  try {
    const row = await run();
    console.log(JSON.stringify({ head, name, ...row }));
    assert.equal(typeof row.ok, 'boolean');
    if (broken) assert.equal(row.modelOk, false, 'undetected fault');
    else if (!row.ok) {
      console.error('VIOLATION', name);
      failed = Math.max(failed, 1);
    }
  } catch (error) {
    console.error('INCOMPLETE', name, error);
    failed = 2;
  }
}
// The same code without each fix, on every route. Only the routes the fix is for may lose or repeat a comment.
// Built inside check: when a fix is gone from the source, its own routes still report what the code did.
function without(fault) {
  let built;
  return () => (built ??= product(fault));
}
const monthOld = without(monthUnfixed);
const stopOld = without(stopUnfixed);
await check('01/tco/unreadable', () => monthCase(tco, null, 'unreadable'));
await check('01/tco/unfixed/unreadable', () => monthCase(monthOld(), null, 'unreadable', true));
for (const revision of revisions) {
  let plugin;
  try { plugin = loadPlugin(repo, revision); }
  catch (error) { console.error('INCOMPLETE', revision, error); failed = 2; continue; }
  for (const order of monthOrders.current.filter(name => name !== 'unreadable')) {
    await check('01/' + revision + '/' + order, () => monthCase(tco, plugin, order));
  }
  for (const order of monthOrders.unfixed.filter(name => name !== 'unreadable')) {
    await check('01/' + revision + '/unfixed/' + order, () => monthCase(monthOld(), plugin, order, true),
      monthOrders.lost.includes(order));
  }
  await check('01/' + revision + '/fault', () => monthCase(product(monthFault), plugin, 'first', true), true);
  await check('01/' + revision + '/restore', () => monthCase(tco, plugin, 'first'));
}
for (const order of stopOrders.current) await check('05/' + order, () => stopCase(tco, order));
for (const order of stopOrders.unfixed) {
  await check('05/unfixed/' + order, () => stopCase(stopOld(), order), stopOrders.lost.includes(order));
}
await check('05/fault', () => stopCase(product(stopFault), 'normal'), true);
await check('05/restore', () => stopCase(tco, 'normal'));
for (const order of ['normal', 'undo', 'refuse']) {
  await check('06/' + order, () => moveCase(tco, order));
}
await check('06/fault', () => moveCase(product(moveFault), 'undo'), true);
await check('06/restore', () => moveCase(tco, 'undo'));
// Node exits with 1 when it crashes, so a violation leaves here as 3 and run.sh turns it into 1.
process.exitCode = failed === 1 ? 3 : failed;
