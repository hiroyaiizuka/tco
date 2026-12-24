import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { git } from './sandbox.mjs';
import { match, specs, Violation } from './match.mjs';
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
  copyFileSync(join(skill, name + '.tla'), join(cwd, name + '.tla'));
  // Record Keep at every state without stopping at the first violation.
  const module = dump ? 'Tagged' : name;
  if (dump) {
    writeFileSync(join(cwd, 'Tagged.tla'), `---- MODULE Tagged ----
EXTENDS ${name}
VARIABLE kept
First == Init /\\ kept = Keep
Step == Next /\\ kept' = Keep'
========================
`);
    cfg = cfg.replace('INIT Init\nNEXT Next\nINVARIANT Keep\n', 'INIT First\nNEXT Step\n');
  }
  writeFileSync(join(cwd, module + '.cfg'), cfg);
  const result = spawnSync(command[0], [...command.slice(1), '-workers', '1', '-config', module + '.cfg',
    ...(dump ? ['-dump', 'states.dump'] : []), module + '.tla'], { cwd, encoding: 'utf8', timeout: 30000 });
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
    const graph = states(read(join(cwd, 'states.dump')), [...fields, 'kept'].sort());
    assert(graph.every(s => typeof s.kept === 'boolean'));
    const canonical = graph.map(state => JSON.stringify(state)).sort();
    assert.equal(graph.length, Number(count[2]));
    assert.equal(new Set(graph.map(({ kept, ...state }) => JSON.stringify(state))).size, graph.length);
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
  for (const label of ['normal', 'fault', 'restore', ...(spec.orders.unfixed ? ['unfixed'] : []), 'current']) {
    try {
      const dir = join(out, name + '-' + label);
      mkdirSync(dir);
      const fields = read(join(skill, name + '.tla')).match(/^VARIABLES (.*)$/m)[1].split(', ').sort();
      const base = read(join(skill, name + '.cfg'));
      assert.equal(base, 'CONSTANT Mode = "current"\nINIT Init\nNEXT Next\nINVARIANT Keep\n');
      const cfg = base.replace('current', label === 'restore' ? 'normal' : label);
      function explore(engine) {
        const graph = run(dir, name, fields, engine, cfg, true);
        const verdict = run(dir, name, fields, engine, cfg, false);
        assert.equal(verdict.status, graph.every(s => s.kept) ? 'pass' : 'violation');
        if (verdict.status === 'pass') assert.equal(verdict.count, graph.length);
        else verdict.trace.forEach((state, index) => {
          const kept = index < verdict.trace.length - 1;
          assert(graph.some(s => s.kept === kept && fields.every(key => s[key] === state[key])));
        });
        return { graph, verdict };
      }
      const ts = explore('ts');
      if (compare) assert.deepEqual(explore('tlc'), ts);
      const { graph, verdict } = ts;
      assert.equal(graph.length, spec.counts[label === 'restore' ? 'normal' : label]);
      console.log(compare ? 'TLC=TLA-ts' : 'TLA-ts only', name, label, graph.length, verdict.status, verdict.path ?? '');
      if (label === 'normal') normal = ts;
      if (label === 'restore') assert.deepEqual(ts, normal);
      if (spec.paths[label]) assert.equal(verdict.path, spec.paths[label]);
      else if (verdict.status === 'violation') {
        console.error('VIOLATION', name, label, JSON.stringify(verdict.trace));
        exit = Math.max(exit, 1);
      }
      const verify = evidence => match(spec, label, graph, evidence, verdict);
      const save = routes => writeFileSync(join(dir, 'routes.json'), JSON.stringify(routes, null, 2) + '\n');
      try { save(verify(rows)); }
      catch (error) {
        if (!(error instanceof Violation)) throw error;
        save(error.routes);
        // The controls start from evidence that matches, so they cannot run on this label.
        console.error('VIOLATION', name, label, error.message);
        exit = Math.max(exit, 1);
        continue;
      }
      if (['unfixed', 'current'].includes(label)) checkControls(spec.id, label, rows, verify);
      console.log('MATCH', name, label);
    } catch (error) {
      console.error('INCOMPLETE', name, label, error);
      exit = 2;
    }
  }
}
process.exitCode = exit === 1 ? 3 : exit;
