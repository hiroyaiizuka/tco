import assert from 'node:assert/strict';
import { git, product } from './sandbox.mjs';
import { revisions, loadPlugin } from './plugin.mjs';
import { monthCase, fault } from './month.mjs';
import { stopCase, stopFault } from './stop.mjs';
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
    if (broken) assert(!row.ok, 'undetected fault');
    else if (!row.ok) {
      console.error('VIOLATION', name);
      failed = Math.max(failed, 1);
    }
  } catch (error) {
    console.error('INCOMPLETE', name, error);
    failed = 2;
  }
}
await check('01/tco', () => monthCase(tco, null, 'unreadable'));
for (const revision of revisions) {
  let plugin;
  try { plugin = loadPlugin(repo, revision); }
  catch (error) { console.error('INCOMPLETE', revision, error); failed = 2; continue; }
  for (const order of ['first', 'between', 'reopen', 'last', 'new', 'create']) {
    await check('01/' + revision + '/' + order, () => monthCase(tco, plugin, order));
  }
  await check('01/' + revision + '/fault', () => monthCase(product(fault), plugin, 'first'), true);
  await check('01/' + revision + '/restore', () => monthCase(tco, plugin, 'first'));
}
for (const order of ['normal', 'before', 'blocked', 'after', 'edit']) {
  await check('05/' + order, () => stopCase(tco, order));
}
await check('05/fault', () => stopCase(product(stopFault), 'normal'), true);
await check('05/restore', () => stopCase(tco, 'normal'));
for (const order of ['normal', 'undo', 'refuse']) {
  await check('06/' + order, () => moveCase(tco, order));
}
await check('06/fault', () => moveCase(product(moveFault), 'undo'), true);
await check('06/restore', () => moveCase(tco, 'undo'));
process.exitCode = failed;
