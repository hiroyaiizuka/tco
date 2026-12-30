import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

// Project the observed effects onto the five invariants in the pinned #80 model.
const [out] = process.argv.slice(2);
const read = name => readFileSync(name, 'utf8');
const source = read('StopTimer.tla');
const properties = read('StopTimer.cfg').split('INVARIANT ')[1].trim();
const rows = name => read(join(out, name + '.log')).trim().split('\n').map(line => JSON.parse(line));
const tuple = values => '<<' + values.map(v => JSON.stringify(v)).join(',') + '>>';
const set = values => '{' + values.map(v => JSON.stringify(v)).join(',') + '}';
function state(row, step) {
  const { owner, saved, done, stopped, persistedB, result } = step;
  return [
    'pc = "' + (result ? 'end' : 'request') + '"',
    'owner = "' + owner + '"', 'saved = ' + set(saved), 'visible = {}',
    'bDay = "' + (persistedB ? 'same' : '-') + '"',
    'statusTimers = {"iA"}', 'statusRun = "' + row.statusRun + '"',
    'sent = ' + tuple(row.calls.length === 2 ? ['tc-task-demo', 'A'] : []),
    'before = {}', 'runsBefore = "-"', 'view = "-"', 'onScreen = {}', 'offScreen = {}',
    'todo = {}', 'inst = "-"', 'done = ' + set(done), 'requests = ' + tuple(stopped),
    'after = {}', 'reply = {}', 'result = ' + JSON.stringify(result ?? '-'),
  ].map(field => field.replace(' = ', "' = ")).join(' /\\ ');
}

function check(name, cases, violation) {
  assert.ok(cases.length > 0);
  const inputs = new Set(cases.flatMap(row => {
    assert.ok(row.trace.at(-1).result);
    return row.trace.map(step => '(' + state(row, step) + ')');
  }));
  const model = source.replace(/=+\s*$/, '') + '\nObserved == IF pc = "statusTimers" THEN (\n  ' +
    [...inputs].join('\n  \\/ ') + '\n) ELSE UNCHANGED vars\n====\n';
  writeFileSync('StopTimer.tla', model);
  writeFileSync('Observed.cfg', 'CONSTANT Mode = "guard"\nINIT Init\nNEXT Observed\nINVARIANT ' + (violation ?? properties) + '\n');
  const run = spawnSync(process.execPath, ['node_modules/tla/dist/cli.js', '-workers', '1', '-config', 'Observed.cfg', 'StopTimer.tla'], { encoding: 'utf8', timeout: 60000 });
  const log = run.stdout + run.stderr;
  writeFileSync(join(out, name + '.txt'), log);
  const errors = log.split('\n').filter(line => line.startsWith('Error:'));
  console.log(name, cases.length, run.status, errors, log.slice(-420));
  assert.equal(run.status, violation ? 12 : 0);
  if (violation) {
    assert.deepEqual(errors, ['Error: Invariant ' + violation + ' is violated.', 'Error: The behavior up to this point is:']);
  } else {
    assert.deepEqual(errors, []);
    assert.match(log, /Model checking completed\. No error has been found\./);
    const count = log.match(/ (\d+) distinct states found, 0 states left on queue\./);
    assert.equal(Number(count?.[1]), inputs.size + 2); // #80 Init has two screen states.
  }
}
const control = rows('legacy');
for (const [test, property] of [['timerOnly', 'ProtectTimer'], ['noTimerB', 'ProtectRun'], ['lost', 'KeepSavedB']]) {
  check(test, control.filter(row => row.test === test), property);
}
const fixed = rows('fixed');
assert.deepEqual(fixed.map(row => row.test), control.map(row => row.test));
// In #80 A at work owns iA, so a later timer on the row of a stopping A has no state there: replay.mjs asserts it.
check('verified', fixed.filter(row => row.test !== 'replayed'));
