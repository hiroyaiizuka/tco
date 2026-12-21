import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const out = process.argv[2];
const read = path => readFileSync(path, 'utf8');
const base = read('StopTimer.cfg');
const all = 'StopA RejectConflict ProtectTimer ProtectRun';
const jobs = [
  ['disabled', all, 'StopA'],
  ['bypass', all, 'RejectConflict'],
  ['current', all, 'ProtectTimer'],
  ['current', 'StopA RejectConflict ProtectRun', 'ProtectRun'],
  ['guard', all],
  ['current', 'StopA RejectConflict'],
];

function states(text) {
  return text.split(/^State \d+:.*$/m).slice(1).map(block => {
    const entries = [...block.matchAll(/^\/\\ (\w+) = (.+)$/gm)]
      .map(([, name, value]) => [name, value.replaceAll(' ', '')]).sort();
    assert.equal(entries.length, 19);
    return Object.fromEntries(entries);
  });
}

function verdict(code, log, finding) {
  const summary = [...log.matchAll(/^([\d,]+) states generated, ([\d,]+) distinct states found, ([\d,]+) states left on queue\.$/gm)];
  assert.equal(summary.length, 1);
  const [generated, distinct, queue] = summary[0].slice(1).map(s => Number(s.replaceAll(',', '')));
  assert.ok(generated >= distinct && distinct > 0);
  assert.equal(code, finding ? 12 : 0);
  const errors = log.split('\n').filter(line => /^Error:/.test(line));
  if (!finding) {
    assert.deepEqual(errors, []);
    assert.equal(queue, 0);
    assert.match(log, /Model checking completed\. No error has been found\./);
  } else {
    assert.deepEqual(errors, ['Error: Invariant ' + finding + ' is violated.', 'Error: The behavior up to this point is:']);
    const trace = states(log);
    const last = trace.at(-1);
    assert.equal(trace[0].pc, '"statusTimers"');
    assert.ok(trace.length > 2);
    if (finding === 'StopA') {
      assert.equal(last.owner, '"A"');
      assert.equal(last.result, '"not_running"');
      assert.equal(last.sent, '<<>>');
    } else {
      assert.equal(last.sent, '<<"tc-task-demo","A">>');
      if (finding === 'RejectConflict') {
        assert.equal(last.pc, '"resolve"');
        assert.ok(last.statusRun === '"B"' || last.statusTimers.includes('"iB"'));
      } else if (finding === 'ProtectTimer') {
        assert.equal(last.pc, '"remove"');
        assert.equal(last.inst, '"iB"');
        assert.ok(last.done.includes('"iB"'));
      } else {
        assert.equal(finding, 'ProtectRun');
        assert.equal(last.pc, '"resume"');
        assert.equal(last.owner, '"B"');
        assert.ok(last.requests.includes('"B"'));
      }
    }
    console.log('counterexample', finding, trace.map(s => [s.pc, s.owner, s.saved, s.done, s.requests].join('/')).join(' -> '));
  }
  return { generated, distinct, queue };
}

const tuple = ids => '<<' + ids.map(id => JSON.stringify(id)).join(',') + '>>';
const set = ids => '{' + ids.map(id => JSON.stringify(id)).join(',') + '}';
function matchReplay(graph) {
  const cases = new Set();
  for (const line of read(join(out, 'replay.log')).split('\n').filter(l => l.startsWith('{'))) {
    const row = JSON.parse(line);
    if (row.fault) continue;
    const snapshot = key => set(row.steps.find(step => step[0] === key)?.[1] ?? []);
    const expected = {
      pc: '"end"', statusRun: JSON.stringify(row.statusRun), statusTimers: snapshot('status'),
      sent: row.reply ? tuple(['tc-task-demo', 'A']) : '<<>>', before: snapshot('before'),
      runsBefore: JSON.stringify(row.reply?.[0][0] ?? '-'), reply: set(row.reply?.[1] ?? []),
      after: snapshot('after'), done: set(row.done), requests: tuple(row.stopped),
      result: JSON.stringify(row.result), saved: set(row.left),
    };
    if (row.reply) expected.view = row.steps.includes('background') ? '"background"' : '"owner"';
    assert.ok(graph.some(s => Object.entries(expected).every(([key, value]) => s[key] === value)),
      row.test + ' missing ' + JSON.stringify(expected));
    cases.add(row.test);
  }
  assert.equal(cases.size, 13);
  console.log('matched', [...cases].join(' '));
}

function run(engine, mode, invariants, finding) {
  const name = [engine, mode, finding ?? 'full'].join('-');
  const config = base.replace('"current"', JSON.stringify(mode)).replace(all, invariants);
  assert.equal(config, 'CONSTANT Mode = ' + JSON.stringify(mode) + '\nINIT Init\nNEXT Next\nINVARIANT ' + invariants + '\n');
  writeFileSync(name + '.cfg', config);
  const command = engine === 'tlc'
    ? ['java', '-XX:+UseParallelGC', '-cp', 'tla2tools.jar', 'tlc2.TLC']
    : [process.execPath, 'node_modules/tla/dist/cli.js'];
  const dump = name + '.dump';
  const args = ['-workers', '1', '-config', name + '.cfg', ...finding ? [] : ['-dump', dump], 'StopTimer.tla'];
  const { status, stdout, stderr, error } = spawnSync(command[0], [...command.slice(1), ...args], {
    encoding: 'utf8', timeout: 60000,
  });
  if (error) throw error;
  const log = stdout + stderr;
  writeFileSync(join(out, name + '.log'), log);
  writeFileSync(join(out, name + '.cfg'), config);
  console.log(name, status, log.slice(-420));
  const counts = verdict(status, log, finding);
  assert.throws(() => verdict(1, log, finding));
  assert.throws(() => verdict(status, log + '\nError: Invariant Unknown is violated.', finding));
  assert.throws(() => verdict(status, log.replace(/[\d,]+ distinct states found,/g, '0 distinct states found,'), finding));
  if (finding) return { finding, depth: states(log).length };
  const graph = states(read(dump));
  assert.equal(graph.length, counts.distinct);
  if (mode === 'current') matchReplay(graph);
  const digest = createHash('sha256').update(graph.map(s => JSON.stringify(s)).sort().join('\n')).digest('hex');
  console.log(name, counts, digest);
  return { ...counts, digest };
}

for (const job of jobs) {
  const tlc = run('tlc', ...job);
  const ts = run('ts', ...job);
  assert.deepEqual(ts, tlc);
}
console.log('matched both engines', jobs.length);
