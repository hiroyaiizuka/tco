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
const traces = {
  StopA: 'Initial ReadStatusTimers ReadStatusRuns Send',
  RejectConflict: 'Initial EndA StartB ReadStatusTimers ReadStatusRuns Send',
  ProtectTimer: 'Initial EndA ReadStatusTimers SaveB ReadStatusRuns Send ResolveTask ReadBefore ReadRuns ChooseView OnScreen StopInstance',
  ProtectRun: 'Initial EndA ReadStatusTimers ReadStatusRuns StartB Send ResolveTask ReadBefore ReadRuns ChooseView OnScreen StopInstance RemoveRecord RequestStop',
};
// Order-independent hashes of all states, checked against both engines at e390081.
const snapshots = {
  current: [5461, 3765, '83b6e893359a47624ccace0b3ac3e0601a610658ef62172353162c7c58cdfe76'],
  guard: [4214, 2692, 'd9b9b4145790b78a2e7e4e00590783a96640fc7606ebe8f7e089ece2208c606a'],
};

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
    const actions = [...log.matchAll(/^State \d+: <(\w+)/gm)].map(m => m[1]);
    assert.equal(actions.length, trace.length);
    assert.equal(actions.join(' '), traces[finding]);
    const last = trace.at(-1);
    assert.equal(trace[0].pc, '"statusTimers"');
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
const set = ids => '{' + [...ids].sort().map(id => JSON.stringify(id)).join(',') + '}';
function matchReplay(graph) {
  const cases = new Set();
  for (const line of read(join(out, 'replay.log')).split('\n').filter(l => l.startsWith('{'))) {
    const row = JSON.parse(line);
    if (row.fault) continue;
    const snapshot = key => set(row.steps.find(step => step[0] === key)?.[1] ?? []);
    const expected = {
      pc: '"end"', statusRun: JSON.stringify(row.statusRun), statusTimers: snapshot('status'),
      sent: row.reply ? tuple(['tc-task-demo', 'A']) : '<<>>', before: snapshot('before'),
      onScreen: snapshot('onScreen'), offScreen: set(row.steps.filter(s => s[0] === 'hydrate').map(s => s[1])),
      runsBefore: JSON.stringify(row.reply?.[0][0] ?? '-'), reply: set(row.reply?.[1] ?? []),
      after: snapshot('after'), done: set(row.done), requests: tuple(row.stopped),
      result: JSON.stringify(row.result), saved: set(row.left),
    };
    if (row.reply) expected.view = row.steps.includes('background') ? '"background"' : '"owner"';
    assert.ok(graph.some(s => Object.entries(expected).every(([key, value]) => s[key] === value)),
      row.test + ' missing ' + JSON.stringify(expected));
    cases.add(row.test);
  }
  assert.deepEqual(cases, new Set([
    'normal', 'background', 'blind', 'ended', 'newer', 'otherRun', 'replace', 'both',
    'noTimerB', 'timerOnly', 'beforeRuns', 'absent', 'visible', 'hidden', 'late',
  ]));
  console.log('matched', [...cases].join(' '));
}

function run(mode, invariants, finding) {
  const name = [mode, finding ?? 'full'].join('-');
  const config = base.replace('"current"', JSON.stringify(mode)).replace(all, invariants);
  assert.equal(config, 'CONSTANT Mode = ' + JSON.stringify(mode) + '\nINIT Init\nNEXT Next\nINVARIANT ' + invariants + '\n');
  writeFileSync(name + '.cfg', config);
  const dump = name + '.dump';
  const args = ['node_modules/tla/dist/cli.js', '-workers', '1', '-config', name + '.cfg'];
  if (!finding) args.push('-dump', dump);
  const { status, stdout, stderr, error } = spawnSync(process.execPath, [...args, 'StopTimer.tla'], {
    encoding: 'utf8', timeout: 60000,
  });
  if (error) throw error;
  const log = stdout + stderr;
  writeFileSync(join(out, name + '.log'), log);
  writeFileSync(join(out, name + '.cfg'), config);
  console.log(name, status, log.slice(-650));
  const counts = verdict(status, log, finding);
  assert.throws(() => verdict(1, log, finding));
  assert.throws(() => verdict(status, log + '\nError: Invariant Unknown is violated.', finding));
  assert.throws(() => verdict(status, log.replace(/[\d,]+ distinct states found,/g, '0 distinct states found,'), finding));
  if (finding) return;
  const graph = states(read(dump));
  assert.equal(graph.length, counts.distinct);
  if (mode === 'current') matchReplay(graph);
  const digest = createHash('sha256').update(graph.map(s => JSON.stringify(s)).sort().join('\n')).digest('hex');
  console.log(name, counts, digest);
  assert.deepEqual([counts.generated, counts.distinct, digest], snapshots[mode]);
}

assert.deepEqual(jobs.map(([mode, , finding]) => finding ?? mode), [...Object.keys(traces), 'guard', 'current']);
for (const job of jobs) run(...job);
console.log('verified', jobs.length);
