import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const out = process.argv[2];
const comparison = process.argv[3];
assert.ok(['snapshot', 'tlc'].includes(comparison));
console.log('comparison', comparison);
// TLC and TLA-ts at a4ffc052, Actions 50880921296. These fingerprints
// describe the contract. The product comparison remains a separate gate.
const snapshots = {
  ScopedStop: { generated: 3538, distinct: 1394, digest: '4872df000a5f9a6c2f628b5c0e0c4abfffd50b55db97aeac18b1ef9cdde6af11' },
  WaitLedger: { generated: 619, distinct: 296, digest: '0f5971a20287e9d66de236a241239d02c8dce31c48158a95bb0a6ec0f78296a4' },
};
const paths = {
  disabled: 'Initial ReadTimers ReadRuns Send ReadBack',
  wrongTimer: 'Initial ReadTimers ReadRuns Send Resolve Inspect Claim Exit SaveB WrongTimer',
  retarget: 'Initial ReadTimers ReadRuns Send Resolve Inspect Claim Exit Select Commit StartB SaveLog FinalInspect',
  reserve: 'Initial ReadTimers ReadRuns Send Resolve Inspect Claim Exit Select Commit StartB SaveLog FinalInspect',
  overwrite: 'Initial ReadTimers ReadRuns Send Resolve Inspect Claim Exit Select Commit SaveB SaveLog',
  swallow: 'Initial ReadTimers ReadRuns Send Resolve Inspect Claim Select FailIO VerifyReply',
  trust: 'Initial ReadTimers ReadRuns Send Resolve Inspect Claim Select Commit SaveLog FinalInspect VerifyReply',
  forget: 'Initial ReadTimers ReadRuns Send Resolve Inspect Claim Exit Select FailIO Retry RetryCommit VerifyReply ReadBack',
  noWatch: 'Initial ReadTimers ReadRuns Exit Send Resolve VerifyReply ReadBack',
  noLog: 'Initial ReadTimers ReadRuns Exit RetireA RecordEnd SaveDay Send Resolve VerifyReply ReadBack',
  replaceDay: 'Initial ReadTimers ReadRuns Exit SaveB RetireA RecordEnd SaveDay',
  omitRestore: 'Initial ReadTimers ReadRuns Send Resolve Inspect Claim Select Inherit Commit',
  omitRetryRestore: 'Initial ReadTimers ReadRuns Send Resolve Inspect Claim Exit Select FailIO Retry Inherit RetryCommit',
  legacy: 'Initial Report ReadWait',
  sameStatus: 'Initial CliExit WriteLog ReadWait',
  mix: 'Initial CliExit StartNext',
};
const read = file => readFileSync(file, 'utf8');
const rows = file => read(join(out, file)).split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line));
const literal = x => typeof x === 'boolean' ? String(x).toUpperCase() : JSON.stringify(x);
const set = values => '{' + [...values].sort().map(literal).join(',') + '}';

function contains(graph, test, fields) {
  assert.ok(graph.some(state => Object.entries(fields).every(([key, value]) =>
    state[key] === (Array.isArray(value) ? set(value) : literal(value)))), test + ': ' + JSON.stringify(fields));
}

function matchStops(graph) {
  const inputs = rows('fixed.log');
  assert.equal(inputs.length, 15);
  for (const row of inputs) {
    const end = row.trace.at(-1);
    if (row.test === 'turn') assert.deepEqual(row.left, [['iA', row.calls[1].timerStartedAt]]);
    const left = row.left.map(([id, when]) => Date.parse(when) === 3000 ? 'iB' : id);
    contains(graph, row.test, {
      pc: 'end', owner: end.owner, run: row.statusRun, bSaved: end.persistedB,
      inherited: row.test === 'turn' ? 'turn' : '-',
      sent: row.calls.length === 2 ? 'A:iA:startA' : '-', result: row.result,
      logged: row.logs[0] ?? '-', signal: row.stopped[0] ?? '-', reservation: row.reservations[0] ?? '-', left,
    });
  }
  const bridge = rows('fixed-ledger.log');
  const stops = bridge.filter(row => row.calls);
  assert.equal(stops.length, 10);
  for (const op of stops) {
    const wait = bridge.find(row => row.test === op.test && row.step === 'stop');
    const [a, b] = wait.ledger;
    contains(graph, op.test, {
      pc: 'end', run: 'A', owner: b ? 'B' : a.cliEndedAt ? '-' : 'A',
      watch: op.test === 'afterExit' ? 'complete' : '-', inherited: '-',
      signal: wait.stopped.length ? 'A' : '-', logged: op.logs[0]?.[0] ?? '-',
      sent: 'A:iA:startA', result: op.result, left: op.left.map(([id]) => id),
    });
  }
  console.log('matched scoped stops', inputs.length, 'and ledger stops', stops.length);
}

function matchRaces(graph) {
  const inputs = rows('races.log').filter(row => row.calls && !row.fault);
  assert.deepEqual(inputs.map(row => row.test), ['inherit', 'reserve', 'afterExitB', 'beforeRetire']);
  const failures = [];
  for (const row of inputs) {
    const earlySave = row.test === 'beforeRetire';
    const watch = earlySave || row.test === 'afterExitB';
    const reserved = row.test === 'reserve';
    if (!watch) assert.deepEqual(row.left, [['iA', row.calls[1].timerStartedAt]]);
    const fields = {
      pc: 'end', run: 'A', owner: reserved ? 'pending' : earlySave ? '-' : 'B', sent: 'A:iA:startA',
      inherited: watch ? '-' : reserved ? 'reserve' : 'write', watch: watch ? 'complete' : '-',
      signal: '-', reservation: '-', claim: '-', logged: row.logs[0]?.[0] ?? '-',
      bSaved: !!row.savedB, left: row.left.map(([id]) => id), result: row.result,
    };
    try {
      contains(graph, row.test, fields);
      console.log('matched', row.test);
    } catch (error) {
      console.log('mismatch', row.test, JSON.stringify(fields));
      failures.push(error);
    }
  }
  if (failures.length) throw new AggregateError(failures, 'Timer observations outside the contract');
}

function matchWaits(graph) {
  const inputs = rows('fixed-ledger.log').filter(row => row.ledger);
  assert.equal(inputs.length, 49);
  for (const { test, step, ledger: [a, b], stopped, kind, run } of inputs) {
    contains(graph, test + '/' + step, {
      kind: a.endsWithProcess ? 'session' : a.mode === 'terminal' ? 'ordinary' : 'conversation',
      marker: !!a.endsWithProcess, recorded: !!a.cliEndedAt, shell: !!a.endedAt, state: a.log ?? '-',
      stopped: stopped.length > 0, report: !!run.outcome, successor: !!b, bEnded: !!b?.cliEndedAt,
      newer: run.newRunId ? 'B' : '-', outcome: kind === 'timed-out' ? 'waiting' : kind,
      warning: run.warnings?.[0].code ?? '-',
    });
  }
  console.log('matched ledger reads', inputs.length);
}

function states(text, fields) {
  return text.split(/^State \d+:.*$/m).slice(1).map(block => {
    const entries = [...block.matchAll(/^\/\\ (\w+) = (.+)$/gm)].map(([, k, v]) => [k, v.replaceAll(' ', '')]);
    assert.deepEqual(entries.map(([key]) => key).sort(), fields, block);
    return Object.fromEntries(entries.sort());
  });
}

function check(engine, model, fields, fault, properties, finding) {
  const name = [model, fault, finding ?? 'full', engine].join('-');
  const config = 'CONSTANT Fault = ' + literal(fault) + '\nINIT Init\nNEXT Next\nINVARIANT ' + properties + '\n';
  writeFileSync(join(out, name + '.cfg'), config);
  const command = engine === 'tlc' ? ['java', '-XX:+UseParallelGC', '-cp', 'tla2tools.jar', 'tlc2.TLC']
    : [process.execPath, 'node_modules/tla/dist/cli.js'];
  const args = [...command.slice(1), '-workers', '1', '-config', join(out, name + '.cfg')];
  const dump = name + '.dump';
  if (!finding) args.push('-dump', dump);
  const run = spawnSync(command[0], [...args, model + '.tla'], { timeout: 90000, encoding: 'utf8' });
  if (run.error) throw run.error;
  const log = run.stdout + run.stderr;
  writeFileSync(join(out, name + '.log'), log);
  const errors = log.split('\n').filter(line => line.startsWith('Error:'));
  const counts = [...log.matchAll(/^([\d,]+) states generated, ([\d,]+) distinct states found, ([\d,]+) states left on queue\.$/gm)];
  console.log(name, run.status, log.slice(-410));
  assert.equal(counts.length, 1);
  const [generated, distinct, queue] = counts[0].slice(1).map(s => Number(s.replaceAll(',', '')));
  assert.ok(generated >= distinct && distinct > 0);
  if (finding) {
    assert.equal(run.status, 12);
    assert.deepEqual(errors, ['Error: Invariant ' + finding + ' is violated.', 'Error: The behavior up to this point is:']);
    const trace = states(log, fields);
    const actions = [...log.matchAll(/^State \d+: <(\w+)/gm)].map(m => m[1]);
    assert.equal(trace.length, actions.length);
    assert.ok(trace.length > 1);
    console.log('shortest', name, actions.join(' '));
    return actions.join(' ');
  }
  assert.equal(run.status, 0);
  assert.deepEqual(errors, []);
  assert.equal(queue, 0);
  assert.match(log, /Model checking completed\. No error has been found\./);
  const graph = states(read(dump), fields);
  assert.equal(graph.length, distinct);
  const canonical = graph.map(state => JSON.stringify(state)).sort();
  assert.equal(new Set(canonical).size, distinct);
  const digest = createHash('sha256').update(canonical.join('\n')).digest('hex');
  console.log('complete', name, generated, distinct, queue, digest);
  if (engine === 'ts') graphs.set(model, graph);
  return { generated, distinct, digest };
}

function explore(model, invariants, faults) {
  const fields = read(model + '.tla').match(/^VARIABLES ([\s\S]*?)\n\n/m)[1].split(/,\s*/).sort();
  for (const [fault, finding] of [...Object.entries(faults), ['fixed', undefined]]) {
    const run = engine => check(engine, model, fields, fault, finding ?? invariants, finding);
    const result = run('ts');
    if (comparison === 'tlc') assert.deepEqual(run('tlc'), result);
    assert.deepEqual(result, finding ? paths[fault] : snapshots[model]);
  }
}
const graphs = new Map();
explore('ScopedStop',
  'StopA ProtectRun ProtectReservation ProtectTimer KeepSavedB Honest Natural Deferred KeepInherited WatchEnd', {
    disabled: 'StopA', wrongTimer: 'ProtectTimer', retarget: 'ProtectRun', reserve: 'ProtectReservation',
    overwrite: 'KeepSavedB', swallow: 'Honest', trust: 'Honest', forget: 'Deferred',
    noWatch: 'WatchEnd', noLog: 'WatchEnd', replaceDay: 'KeepSavedB',
    omitRestore: 'KeepInherited', omitRetryRestore: 'KeepInherited',
  });
explore('WaitLedger', 'NoEarly NoHang Separate Ordinary Conversation LogPending LogSettled', {
  legacy: 'NoEarly', sameStatus: 'NoHang', mix: 'Separate',
});
console.log('completed both state graphs');
matchStops(graphs.get('ScopedStop'));
matchWaits(graphs.get('WaitLedger'));
matchRaces(graphs.get('ScopedStop'));
console.log('verified both finite models');
