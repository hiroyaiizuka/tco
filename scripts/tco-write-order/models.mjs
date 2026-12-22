import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { git } from './sandbox.mjs';
import { match, specs } from './match.mjs';
import { checkControls } from './controls.mjs';

const out = resolve(process.argv[2]);
const compare = process.argv[3] === 'compare';
assert(compare || process.argv[3] === 'preview');
assert(!compare || process.env.GITHUB_ACTIONS === 'true');
const read = file => readFileSync(file, 'utf8');
const rows = read(join(out, 'replay.jsonl')).trim().split('\n').map(line => JSON.parse(line));
const head = git('.', 'rev-parse', 'HEAD');
assert(rows.every(row => row.head === head));
const skill = '.agents/skills/tco-write-order';

function states(text, fields) {
  return text.split(/^State \d+:.*$/m).slice(1).map(block => {
    const entries = [...block.matchAll(/^\/\\ (\w+) = (TRUE|FALSE|"[\w]+")$/gm)].map(([, k, v]) =>
      [k, v === 'TRUE' ? true : v === 'FALSE' ? false : JSON.parse(v)]);
    assert.deepEqual(entries.map(([key]) => key).sort(), fields, block);
    return Object.fromEntries(entries.sort());
  });
}

function run(dir, name, fields, engine, cfg, dump) {
  const command = engine === 'ts' ? [process.execPath, join(homedir(), 'node_modules/tla/dist/cli.js')]
    : ['java', '-XX:ActiveProcessorCount=1', '-Xmx128m', '-cp', join(homedir(), 'tla2tools.jar'), 'tlc2.TLC'];
  const label = engine + (dump ? '-graph' : '-keep');
  const cwd = join(dir, label);
  mkdirSync(cwd);
  const file = name + '.tla';
  copyFileSync(join(skill, file), join(cwd, file));
  writeFileSync(join(cwd, name + '.cfg'), cfg);
  const result = spawnSync(command[0], [...command.slice(1), '-workers', '1', '-config', name + '.cfg',
    ...(dump ? ['-dump', 'states.dump'] : []), file], { cwd, encoding: 'utf8', timeout: 30000 });
  if (result.error) throw result.error;
  const log = result.stdout + result.stderr;
  writeFileSync(join(cwd, 'result.log'), log);
  const errors = log.split('\n').filter(line => line.startsWith('Error:'));
  if (result.status === 0) {
    assert.deepEqual(errors, []);
    assert.match(log, /Model checking completed\. No error has been found\./);
    const count = log.match(/^(\d+) states generated, (\d+) distinct states found, 0 states left on queue\.$/m);
    assert(count, label + ' incomplete');
    if (!dump) return { status: 'pass', count: Number(count[2]) };
    const graph = states(read(join(cwd, 'states.dump')), fields);
    const canonical = graph.map(state => JSON.stringify(state)).sort();
    assert.equal(graph.length, Number(count[2]));
    assert.equal(new Set(canonical).size, graph.length);
    return canonical.map(line => JSON.parse(line));
  }
  assert.equal(result.status, 12, log);
  assert(!dump);
  assert.deepEqual(errors, ['Error: Invariant Keep is violated.', 'Error: The behavior up to this point is:']);
  const path = [...log.matchAll(/^State \d+: <(\w+)/gm)].map(m => m[1]);
  const trace = states(log, fields);
  assert.equal(path[0], 'Initial');
  assert.equal(trace.length, path.length);
  assert(trace.length > 1);
  return { status: 'violation', path: path.slice(1).join(' '), trace };
}

let exit = 0;
for (const [name, spec] of Object.entries(specs)) {
  let normal;
  for (const label of ['normal', 'fault', 'restore', 'current']) {
    try {
      const dir = join(out, name + '-' + label);
      mkdirSync(dir);
      const fields = read(join(skill, name + '.tla')).match(/^VARIABLES (.*)$/m)[1].split(', ').sort();
      const base = read(join(skill, name + '.cfg'));
      assert.equal(base, 'CONSTANT Mode = "current"\nINIT Init\nNEXT Next\nINVARIANT Keep\n');
      const cfg = base.replace('current', label === 'restore' ? 'normal' : label);
      function explore(engine) {
        const graph = run(dir, name, fields, engine, cfg.replace('INVARIANT Keep\n', ''), true);
        const verdict = run(dir, name, fields, engine, cfg, false);
        if (verdict.status === 'pass') assert.equal(verdict.count, graph.length);
        else for (const state of verdict.trace) assert(graph.some(s => JSON.stringify(s) === JSON.stringify(state)));
        return { graph, verdict };
      }
      const ts = explore('ts');
      if (compare) assert.deepEqual(explore('tlc'), ts);
      const { graph, verdict } = ts;
      assert.equal(graph.length, label === 'current' ? spec.count : spec.control);
      console.log(compare ? 'TLC=TLA-ts' : 'TLA-ts only', name, label, graph.length, verdict.status, verdict.path ?? '');
      if (label === 'normal') normal = ts;
      if (label === 'restore') assert.deepEqual(ts, normal);
      if (label === 'fault') assert.equal(verdict.path, spec.fault);
      else if (verdict.status === 'violation') {
        console.error('VIOLATION', name, label, JSON.stringify(verdict.trace));
        exit = Math.max(exit, 1);
      }
      const verify = evidence => match(spec, label, graph, evidence, verdict);
      verify(rows);
      if (label === 'current') checkControls(spec.id, rows, verify);
    } catch (error) {
      console.error('INCOMPLETE', name, label, error);
      exit = 2;
    }
  }
}
process.exitCode = exit;
