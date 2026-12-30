import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', moduleResolution: 'node' } });
const { Sandbox, CLI, TCO_TZ, runTcoAsWritten } = require('../../e2e/tco.ts');
const { Workshop } = require('../../e2e/combos/box.ts');
const { diskTree } = require('../../e2e/externalMarker.ts');
const { createProgram } = require(CLI);
assert.equal(homedir(), process.env.USERPROFILE);

const [, , output, only] = process.argv;
const FOLDER = '.agents/skills/verify/features';
const HEADINGS = ['# ', '## Sub-features\n', '## How to get to it (user POV)\n', '## Driving it', '## Gotchas\n'];
const BLOCK = /^```tco\n([\s\S]*?)^```$/gm;
const program = createProgram();
const record = value => appendFileSync(join(output, 'map.jsonl'), JSON.stringify(value) + '\n');
const noon = Date.parse('2026-12-31T12:00:00+09:00');
const day = offset => new Intl.DateTimeFormat('en-CA', { timeZone: TCO_TZ }).format(noon + offset * 86_400_000);
const words = line => (line.match(/(?:[^\s"]|"[^"]*")+/g) ?? []).map(word => word.replaceAll('"', ''));

function leaves(command = program, path = []) {
  return command.commands.flatMap(sub => {
    const name = [...path, sub.name()];
    return sub.commands.length ? leaves(sub, name) : [name.join(' ')];
  });
}

/** The command a line names, once tco is known to have it and every option on the line. */
function commandOf(line) {
  const args = words(line);
  const path = [];
  let command = program;
  while (command.commands.length && args.length) {
    const next = command.commands.find(sub => sub.name() === args[0]);
    assert.ok(next, `No such command: ${line}`);
    command = next;
    path.push(args.shift());
  }
  const known = [...command.options, ...program.options].flatMap(option => [option.long, option.short]);
  const end = args.indexOf('--');
  for (const arg of end === -1 ? args : args.slice(0, end)) {
    const [option] = arg.split('=');
    if (/^--?[a-z]/i.test(option)) assert.ok(known.includes(option), `No such option ${option}: ${line}`);
  }
  return path.join(' ');
}

/** The steps of a file's tco blocks: a `tco` or `given` line, and the indented lines under it. */
function stepsOf(name, text) {
  const steps = [];
  for (const [, block] of text.matchAll(BLOCK)) {
    for (const line of block.split('\n').filter(Boolean)) {
      if (/^(tco|given) /.test(line)) steps.push({ line, checks: [] });
      else {
        assert.match(line, /^ {2}/, `${name}: ${line}`);
        steps.at(-1).checks.push(line.slice(2));
      }
    }
  }
  return steps;
}

/** The commands a file's blocks run. Throws when a heading, a command or an option in the file is wrong. */
function checkFile(name, text) {
  let from = 0;
  for (const heading of HEADINGS) {
    from = text.indexOf(heading, from);
    assert.notEqual(from, -1, `${name}: no "${heading.trim()}" in its place`);
  }
  const prose = text.replace(BLOCK, '');
  assert.doesNotMatch(prose, /^\s*```/m, `${name}: a block that does not open with \`\`\`tco alone`);
  for (const [, span] of prose.matchAll(/`([^`\n]+)`/g)) {
    if (/^(?!npm )[a-z]+ /.test(span)) commandOf(span.replace(/^tco /, ''));
  }
  const commands = stepsOf(name, text).filter(({ line }) => line.startsWith('tco '));
  assert.ok(commands.length, `${name}: no command is run`);
  return commands.map(({ line, checks }) => {
    assert.ok(checks.length, `${name}: nothing is checked after ${line}`);
    assert.ok(!checks.some(check => /^exit [^0]/.test(check)) || checks.some(check => /^json (code|reason) /.test(check)),
      `${name}: any failure would do for ${line}`);
    assert.doesNotMatch(line, / -- /, `${name}: no way to put --json before the -- of ${line}`);
    return commandOf(line.slice(4));
  });
}

function checkMap(readme, files) {
  const linked = [...readme.matchAll(/\]\(([a-z-]+\.md)\)/g)].map(match => match[1]);
  assert.deepEqual(linked.sort(), [...files.keys()].sort(), 'README.md and the files differ');
  for (const [, cell] of readme.matchAll(/^\| \[[^|]*\|([^|]*)\|/gm)) {
    for (const [, span] of cell.matchAll(/`([^`]+)`/g)) commandOf(span);
  }
  const driven = new Set([...files].flatMap(([name, text]) => checkFile(name, text)));
  assert.deepEqual(leaves().filter(command => !driven.has(command)), [], 'Commands no file drives');
}

/** Whether `path` is `pattern`, where each * stands for one stretch without a slash. */
function matches(path, pattern) {
  const escaped = pattern.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^${escaped.join('[^/]*')}$`).test(path);
}

function isJson(text) {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function run(name, text) {
  const box = new Sandbox();
  const needsClock = /\{(today|yesterday|tomorrow|month)\}/.test(text) || /^tco start /m.test(text);
  const workshop = needsClock ? new Workshop() : undefined;
  let now = noon;
  const values = { today: day(0), yesterday: day(-1), tomorrow: day(1), month: day(0).slice(0, 7), vault: box.vault };
  const fill = line => line.replace(/\{(\w+)\}/g, (whole, key) => values[key] ?? assert.fail(`${name}: nothing saved as ${whole}: ${line}`));
  const place = path => path.startsWith('~/') ? 'home/' + path.slice(2) : 'vault/' + path;

  /** The value at `target` in what tco printed, as a page writes it: "1" in quotes for a string that reads as a number. */
  function printed(stdout, target, told) {
    const actual = target.split('.').reduce((value, key) => value?.[key], JSON.parse(stdout));
    assert.notEqual(actual, undefined, told);
    return typeof actual === 'string' && !isJson(actual) ? actual : JSON.stringify(actual);
  }

  /** The changed path that `target` names, once what it holds now is as the check says: with no text in the check, nothing. */
  function checkFileOnDisk(kind, target, rest, changed, after, told) {
    const path = changed.find(key => matches(key, place(fill(target))));
    assert.ok(path, `Not written: ${target}\n${told}`);
    assert.equal(after.has(path), kind === 'file', told);
    if (kind === 'file' && !path.endsWith('/')) {
      const saved = readFileSync(join(box.root, path), 'utf8');
      assert.ok(rest ? saved.includes(fill(rest)) : saved.trim() === '', `${told}\n${saved}`);
    }
    return path;
  }

  function step({ line, checks }) {
    if (line.startsWith('given ')) {
      const file = join(box.root, place(fill(line.slice(6))));
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, checks.map(fill).join('\n') + '\n');
      return;
    }
    const args = words(fill(line.slice(4)));
    if (!checks.some(check => check.startsWith('text '))) args.push('--json');
    const before = diskTree(box);
    const aiControl = args[0] === 'ai' && ['start', 'stop', 'close'].includes(args[1]);
    const env = workshop && !aiControl ? { NODE_OPTIONS: `--require ${JSON.stringify(workshop.clock)}`, COMBO_NOW: String(now) } : {};
    const result = args[0] === 'init' ? runTcoAsWritten(box, args) : box.runWithEnv(env, ...args);
    now += 1000;
    const after = diskTree(box);
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter(key => before.get(key) !== after.get(key));
    record({ name, args, ...result, changed });

    const exit = checks.find(check => check.startsWith('exit '))?.slice(5) ?? '0';
    assert.equal(String(result.status), exit, `${name}: ${line}\n${result.stdout}${result.stderr}`);
    const expected = [];
    for (const check of checks) {
      const told = `${name}: ${line}\n  ${check}\n${result.stdout}${result.stderr}`;
      const [, kind, target, rest] = check.match(/^(\S+) (\S+) ?(.*)$/) ?? assert.fail(told);
      if (kind === 'text') assert.ok(result.stdout.includes(fill(check.slice(5))), told);
      else if (kind === 'json') assert.equal(printed(result.stdout, target, told), fill(rest), told);
      else if (kind === 'save') {
        const key = rest.match(/^\{(\w+)\}$/)?.[1];
        assert.ok(key && !(key in values), `Saved twice, or not one name: ${told}`);
        values[key] = printed(result.stdout, target, told);
      }
      else if (kind === 'file' || kind === 'gone') expected.push(checkFileOnDisk(kind, target, rest, changed, after, told));
      else assert.equal(kind, 'exit', told);
    }
    const unexpected = changed.filter(path => !expected.includes(path)
      && !(path.endsWith('/') && expected.some(file => file.startsWith(path))));
    assert.deepEqual(unexpected, [], `Unexpected writes: ${name}: ${line}`);
  }

  try {
    stepsOf(name, text).forEach(step);
  } finally {
    workshop?.dispose();
    box.dispose();
  }
}

/** Broken maps the checks above must refuse, beside one they must accept. */
function controls() {
  const page = steps => HEADINGS.slice(0, 4).join('') + '\n```tco\n' + steps + '\n```\n## Gotchas\n';
  const refuse = (steps, message, check = run) => assert.throws(() => check('control', page(steps)), message);
  refuse('tco nope\n  json code x', /No such command/, checkFile);
  refuse('tco list --nope\n  json code x', /No such option/, checkFile);
  refuse('tco list', /nothing is checked/, checkFile);
  refuse('', /no command is run/, checkFile);
  refuse('tco show x\n  exit 1', /any failure would do/, checkFile);
  assert.throws(() => checkFile('control', page('tco list\n  json count 0').replace('```tco', '```tco ')), /does not open with/);
  assert.throws(() => checkFile('control', page('tco list\n  json count 0') + '`edit <taskId> --nope`'), /No such option/);
  assert.throws(() => checkFile('control', page('tco list\n  json count 0') + '`reminds <taskId> --clear`'), /No such command/);
  refuse('tco comment x -- -a\n  exit 1\n  json code x', /no way to put --json/, checkFile);
  assert.throws(() => checkMap('[x](missing.md)', new Map()), /README.md and the files differ/);
  assert.throws(() => checkMap('| [x](x.md) | `nope` |', new Map([['x.md', '']])), /No such command: nope/);
  assert.throws(() => checkMap('[x](x.md)', new Map([['x.md', page('tco list\n  json count 0')]])), /Commands no file drives/);
  const add = 'tco add Control\n  file TaskChute/Task/Control.md ';
  run('control', page(add + 'taskId:'));
  refuse(add + 'no such text', /no such text/);
  refuse('tco add Control\n  json success true', /Unexpected writes/);
  refuse('tco list\n  json date {dat}', /nothing saved as \{dat\}/);
  refuse('tco list\n  json count "0"', /json count "0"/);
  refuse('tco list\n  save count {n}\n  save count {n}', /Saved twice/);
  refuse('tco add Control\n  file TaskChute/Task/Control.md', /taskId:/);
  refuse('tco add Control\n  json success false\n  file TaskChute/Task/Control.md', /json success false/);
  refuse('tco add Control --dry-run\n  file TaskChute/Task/Control.md', /Not written/);
  refuse('tco show missing\n  json success false', /show missing/);
  record({ controls: 'passed' });
}

const read = file => readFileSync(join(FOLDER, file), 'utf8');
const files = new Map(readdirSync(FOLDER).filter(file => file.endsWith('.md') && file !== 'README.md').map(file => [file, read(file)]));
controls();
assert.ok(!only || files.has(only), `No such page: ${only}`);
if (only) checkFile(only, files.get(only));
else checkMap(read('README.md'), files);
const failed = [];
for (const [name, text] of files) {
  if (only && name !== only) continue;
  try {
    run(name, text);
    record({ passed: name });
    console.log('passed', name);
  } catch (err) {
    failed.push(name);
    record({ failed: name, error: String(err) });
    console.error(err);
  }
}
assert.deepEqual(failed, [], 'Pages that are not as written');
