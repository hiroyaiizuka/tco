import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

const require = createRequire(import.meta.url);
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS', moduleResolution: 'node' } });
const { Sandbox, CLI, TCO_TZ } = require('../../e2e/tco.ts');
const { diskTree, markedNotes } = require('../../e2e/externalMarker.ts');
const [, , mode, output] = process.argv;
assert.ok(mode === 'preview' || (mode === 'save' && process.env.GITHUB_ACTIONS === 'true'));
assert.equal(homedir(), process.env.USERPROFILE);
assert.equal(CLI, resolve('dist/tco.js'));

const evidence = join(output, 'cli.jsonl');
const box = new Sandbox();
const date = new Intl.DateTimeFormat('en-CA', { timeZone: TCO_TZ }).format(new Date());
const read = path => readFileSync(join(box.root, path), 'utf8');
const json = path => JSON.parse(read(path));
const record = value => appendFileSync(evidence, JSON.stringify(value).replaceAll(box.root, '<sandbox>') + '\n');

function checkChanges(changed, expected) {
  const files = changed.filter(path => !path.endsWith('/') || !expected.some(file => file.startsWith(path)));
  assert.deepEqual(files.sort(), [...expected].sort(), 'Unexpected changes in vault or HOME');
}

function drive(args, expected = [], { exit = 0, human = false } = {}) {
  const command = human ? args : [...args, '--json'];
  const before = diskTree(box);
  const result = box.run(...command);
  const after = diskTree(box);
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter(key => before.get(key) !== after.get(key));
  record({ command, ...result, changes: changed.map(path => ({ path, before: before.get(path), after: after.get(path) })) });
  assert.equal(result.status, exit, result.stdout + result.stderr);
  const paths = typeof expected === 'function' ? expected() : expected;
  checkChanges(changed, paths);
  for (const path of paths) record({ path, content: read(path) });
  if (human) return result.stdout;
  const body = JSON.parse(result.stdout);
  if (args[0] !== 'list') assert.equal(body.success, exit === 0);
  return body;
}

function preview() {
  const args = ['add', 'Preview', '--date', date, '--dry-run'];
  const dry = drive(args);
  const file = 'TaskChute/Task/Preview.md';
  assert.equal(dry.dryRun, true);
  assert.equal(dry.filePath, file);
  assert.equal(dry.date, date);
  assert.ok(dry.plannedWrites[0].bytes > 0);
  assert.deepEqual(dry.plannedWrites, [{ op: 'create', path: box.path(file), bytes: dry.plannedWrites[0].bytes }]);
  assert.equal(existsSync(box.path(file)), false);
  assert.equal(drive(['list', date]).tasks.some(task => task.taskId === dry.taskId || task.filePath === file), false);
  const text = drive(args, [], { human: true });
  assert.match(text, /^\[dry-run\] Created task: Preview/);
  assert.match(text, /Planned writes \(1\):/);
  assert.equal(drive([...args, '--source', 'gcal'], [], { exit: 1 }).code, 'invalid_argument');
  assert.throws(() => checkChanges(['home/.tcorc'], []), /Unexpected changes/);
  checkChanges([], []);
  record({ preview: 'unexpected HOME write rejected, clean tree accepted' });
}

function addAndRetry() {
  const name = 'Meeting';
  const filePath = 'TaskChute/Task/Meeting.md';
  const args = ['add', name, '--source', 'gcal', '--source-id', '010', '--date', date];
  const first = drive(args, ['vault/' + filePath]);
  assert.match(first.taskId, /^tc-task-.+/);
  function verify(body, alreadyExists) {
    const saved = parse(read('vault/' + filePath).split('\n---\n')[0]);
    assert.deepEqual(markedNotes(box, '010'), ['Meeting.md']);
    assert.equal(saved.target_date, date);
    assert.equal(saved.taskId, first.taskId);
    assert.equal(body.taskId, saved.taskId);
    assert.equal(body.filePath, filePath);
    assert.equal(body.date, saved.target_date);
    assert.equal(body.name, name);
    assert.equal(body.externalSource, saved.external_source);
    assert.equal(body.externalId, saved.external_id);
    assert.equal(body.alreadyExists, alreadyExists);
    assert.equal(body.warnings, undefined);
  }
  verify(first, false);
  const again = drive(args);
  verify(again, true);
  const text = drive(args, [], { human: true });
  assert.ok(text.startsWith('Already exists: Meeting\n') && text.includes(first.taskId) && text.includes(filePath));
  const original = read('vault/' + filePath);
  try {
    writeFileSync(box.path(filePath), original.replace(first.taskId, 'tc-task-wrong'));
    assert.throws(() => verify(again, true), /tc-task-wrong/);
    record({ rejected: 'saved taskId changed to tc-task-wrong', output: again.taskId });
  } finally {
    writeFileSync(box.path(filePath), original);
  }
  verify(again, true);
  record({ restored: first.taskId, notes: markedNotes(box, '010') });
  const otherDate = date === '2026-12-15' ? '2026-12-14' : '2026-12-15';
  const other = drive(['add', 'Another', '--source', 'gcal', '--source-id', '010', '--date', otherDate],
    ['vault/TaskChute/Task/Another.md']);
  assert.equal(other.alreadyExists, false);
  assert.notEqual(other.taskId, first.taskId);
  const second = parse(read('vault/TaskChute/Task/Another.md').split('\n---\n')[0]);
  assert.equal(second.target_date, otherDate);
  assert.equal(second.taskId, other.taskId);
  assert.deepEqual(markedNotes(box, '010'), ['Another.md', 'Meeting.md']);
  return first;
}

function timer({ taskId, filePath, name }) {
  const log = 'vault/TaskChute/Log/';
  const month = date.slice(0, 7);
  const state = log + month + '-state.json';
  const running = log + 'running-task.json';
  const instanceId = taskId + '::' + date;
  function action(verb, args, changes) {
    const result = drive([verb, taskId, ...args, '--date', date], changes);
    assert.equal(result.action, verb);
    assert.equal(result.taskId, taskId);
    assert.equal(result.instanceId, instanceId);
    assert.equal(result.date, date);
    return result;
  }
  function row(status) {
    const list = drive(['list', date]);
    assert.equal(list.count, list.tasks.length);
    const rows = list.tasks.filter(t => t.taskId === taskId || t.filePath === filePath);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].instanceId, instanceId);
    assert.equal(rows[0].state, status);
    return rows[0];
  }
  const start = action('start', [], [running, state]);
  assert.equal(start.alreadyRunning, false);
  const timers = json(running);
  assert.equal(timers.length, 1);
  const [saved] = timers;
  assert.equal(saved.taskId, taskId);
  assert.equal(saved.taskPath, filePath);
  assert.equal(saved.taskTitle, name);
  assert.equal(saved.instanceId, instanceId);
  assert.equal(saved.date, date);
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: TCO_TZ, timeStyle: 'medium' });
  assert.equal(start.startTime, time.format(new Date(saved.startTime)));
  assert.deepEqual(action('start', [], []), { ...start, alreadyRunning: true });
  const message = action('comment', ['Memo'], [state]).comment;
  assert.equal(message.text, 'Memo');
  assert.match(message.id, /^tc-comment-/);
  assert.ok(Number.isFinite(message.at));
  const comments = [{ ...message, instanceId, updatedAt: message.at }];
  assert.deepEqual(json(state).days[date].comments, comments);
  const active = row('running');
  assert.equal(active.startTime, start.startTime);
  assert.deepEqual(active.comments, [message]);

  let inbox;
  const stop = action('stop', [], () => {
    const { deviceId } = json('home/.tcorc');
    assert.match(deviceId, /^tc-dev-tco-[\da-f-]+$/);
    inbox = log + 'inbox/' + deviceId + '/' + month + '.jsonl';
    return [running, state, 'home/.tcorc', inbox];
  });
  assert.deepEqual(json(running), []);
  assert.deepEqual(json(state).days[date].comments, comments);
  const lines = read(inbox).trimEnd().split('\n');
  assert.equal(lines.length, 1);
  const event = JSON.parse(lines[0]);
  assert.equal(event.op, 'upsert');
  assert.equal(event.dateKey, date);
  assert.equal(event.deviceId, json('home/.tcorc').deviceId);
  assert.equal(stop.stopTime, time.format(new Date(event.recordedAt)));
  assert.equal(stop.durationSec, Math.floor((Date.parse(event.recordedAt) - Date.parse(saved.startTime)) / 1000));
  const done = row('done');
  assert.equal(stop.startTime, start.startTime);
  assert.equal(stop.actualMinutes, Math.floor(stop.durationSec / 60));
  assert.deepEqual(done.comments, [message]);
  for (const key of ['taskId', 'instanceId', 'startTime', 'stopTime', 'durationSec']) {
    assert.notEqual(stop[key], undefined);
    assert.equal(event.payload[key], stop[key]);
    assert.equal(done[key], stop[key]);
  }
  assert.equal(event.payload.taskPath, filePath);
  assert.match(drive(['stop', taskId, '--date', date], [], { exit: 1 }).error, /not running/);
}

try {
  execFileSync(process.execPath, ['-e', 'require("node:assert/strict").equal(require("node:os").homedir(), process.argv[1])', box.home],
    { env: { HOME: box.home, USERPROFILE: box.home, TCO_VAULT_PATH: box.vault } });
  const doctor = drive(['doctor']);
  assert.equal(doctor.vault.path, box.vault);
  assert.equal(doctor.vault.source, '--vault');
  assert.equal(doctor.vault.configPath, join(box.home, '.tcorc'));
  assert.deepEqual(doctor.checks.filter(check => !check.ok), []);
  preview();
  if (mode === 'save') timer(addAndRetry());
  record({ passed: mode });
} finally {
  box.dispose();
  assert.equal(existsSync(box.root), false);
  assert.ok(statSync(evidence).size > 0);
  record({ disposed: true });
  console.log(evidence);
}
