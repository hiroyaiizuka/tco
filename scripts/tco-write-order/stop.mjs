import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { isDeepStrictEqual as equal } from 'node:util';
import { sandbox, log } from './sandbox.mjs';

const day = '2026-02-26';
const task = 'tc-task-proj-001';
const other = 'tc-task-daily-001';
const project = 'TaskChute/Projects/Project - Record.md';
const timers = log + 'running-task.json';
const receipts = log + '.tco-stop-';
const comment = '実行コメント';
const edit = '手で追記した行';
const at = time => new Date(day + 'T' + time + ':00+09:00');
const routes = ['normal', 'before', 'blocked', 'after', 'edit'];
export const stopOrders = { current: [...routes, 'unconfirmed'], unfixed: routes, lost: ['after', 'edit'] };
// Without the timer the copy leaves no receipt, as before #84.
export const stopUnfixed = ['TaskExecutionService',
  ['syncExecutionComment({\n        timer,\n        taskPath:', 'syncExecutionComment({\n        taskPath:'],
  'syncExecutionComment({\n        taskPath:'];
export const stopFault = ['TaskExecutionService', '&& note.taskPath && note.frontmatter) {', '&& note.taskPath && note.frontmatter && false) {'];

// Only interpret the messages emitted by the pinned execution paths.
function failureReport({ order, first, initial, partial }) {
  if (order === 'normal') return null;
  const io = { before: 'cannot copy', unconfirmed: 'cannot confirm' }[order];
  const blocked = order === 'blocked';
  const conflict = timers + ' kept changing, so tco took no timer out of it: the timer may still be running.' +
    ' The run is in the execution log already, with any comment.';
  const missing = ' The project note does not have the comment, for it kept changing while tco was copying it there.';
  const left = io + '. It failed while copying the comment to the project note.' +
    ' The run is saved in the execution log with any comment and levels, but tco did not stop its timer.' +
    ` Once that is put right, run "tco stop ${task} --date ${day} --instance <instanceId>"` +
    ' with the same --comment, --focus and --energy, or the run may lose them. The run then ends at the time of that command.' +
    ` instanceId: ${initial[0].instanceId}`;
  const expected = io ? left : conflict + (blocked ? missing : '');
  if (first.error !== expected || first.code !== (io ? 'io_error' : 'conflict') ||
      first.exit !== 1 || first.success !== false) return { ok: false, reason: 'unexpected failure report' };
  return {
    log: 'saved',
    timer: 'not removed',
    project: blocked ? 'not copied' : 'unreported',
    ok: partial.logs.length === 1 && partial.logs[0].instanceId === initial[0].instanceId &&
      equal(partial.timers, initial) && (!blocked || partial.copies === 0),
  };
}

export async function stopCase(tco, order) {
  const box = await sandbox(tco);
  box.write(project, '---\nstatus: in-progress\n---\n# Record\n');
  box.write('TaskChute/Task/Work.md', `---
taskId: "${task}"
target_date: "${day}"
scheduled_time: "09:00"
project: "[[Project - Record]]"
tags: [task]
---
# Work
`);
  const events = [];
  const start = await box.command('start', task, { date: day }, at('09:00'));
  assert(start.success && !start.alreadyRunning && start.instanceId);
  const initial = box.json(timers);
  assert.equal(initial.length, 1);
  assert.equal(initial[0].instanceId, start.instanceId);
  const options = { date: day, instance: start.instanceId, comment };
  const retry = order !== 'normal';
  const blocked = order === 'blocked';
  const before = order === 'before' || blocked;
  const conflicts = [];
  function interrupt({ vault }) {
    const write = vault.writeFileIfUnchanged.bind(vault);
    const append = vault.appendFile.bind(vault);
    vault.appendFile = async (key, data) => {
      await append(key, data);
      events.push('upsert:' + JSON.parse(data).payload.instanceId);
    };
    vault.writeFileIfUnchanged = async (key, data, snapshot) => {
      if (key === project && before) {
        events.push('before-copy');
        if (!blocked) throw Object.assign(Error('cannot copy'), { code: 'EACCES' });
        box.write(project, box.read(project) + ' ');
      }
      if (key.startsWith(receipts) && order === 'unconfirmed') {
        events.push('before-confirm');
        throw Object.assign(Error('cannot confirm'), { code: 'EACCES' });
      }
      if (key === timers && retry) {
        assert.deepEqual(box.json(timers), initial);
        box.write(timers, box.read(timers) + ' ');
        events.push('timer.comparing');
        try { await write(key, data, snapshot); }
        catch (error) { conflicts.push(error.code); throw error; }
        throw Error('UNREACHED timer conflict');
      }
      const saved = await write(key, data, snapshot);
      events.push('saved:' + key);
      return saved;
    };
  }
  async function state() {
    const services = await tco.createServices(box.root);
    const logs = (await services.executionLogService.loadExecutionsForDate(day, { strict: true }))
      .filter(entry => entry.taskId === task);
    const inbox = services.executionLogService.getDeltaPath(await services.configService.loadDeviceId(), day.slice(0, 7));
    const lines = box.read(inbox).trim().split('\n').map(line => JSON.parse(line));
    const note = box.read(project);
    const names = readdirSync(box.path(log)).filter(name => (log + name).startsWith(receipts));
    assert(names.length < 2);
    // After its first line, a receipt has spaces only while the copy is not confirmed.
    const receipt = names.length === 0 ? 'none' :
      box.read(log + names[0]).split('\n').slice(1).some(line => line.includes(' ')) ? 'pending' : 'done';
    return { timers: box.json(timers), logs, lines, note, copies: note.split('✓ ' + comment).length - 1, receipt };
  }
  const first = await box.command('stop', task, options, at('09:30'), interrupt);
  const partial = await state();
  const row = { order, events, conflicts, start, initial, first, partial };
  assert.equal(events[0], 'upsert:' + start.instanceId);
  // Without a receipt there is nothing to confirm, and the stop runs on to the timer conflict.
  const unconfirmed = order === 'unconfirmed' && events.includes('before-confirm');
  if (retry) {
    assert.equal(first.exit, 1);
    assert.equal(first.success, false);
    assert.equal(first.code, order === 'before' || unconfirmed ? 'io_error' : 'conflict');
    if (blocked) {
      assert.equal(events.filter(e => e === 'before-copy').length, 10);
      assert.deepEqual(conflicts, Array(10).fill('conflict'));
      assert(events.lastIndexOf('before-copy') < events.indexOf('timer.comparing'));
    } else if (before) assert(events.includes('before-copy'));
    else if (unconfirmed) {
      assert(events.indexOf('saved:' + project) > 0);
      assert.equal(events.at(-1), 'before-confirm');
    } else {
      assert(events.indexOf('saved:' + project) > 0);
      assert(events.indexOf('saved:' + project) < events.indexOf('timer.comparing'));
      assert.deepEqual(conflicts, Array(10).fill('conflict'));
    }
    if (order === 'edit') box.write(project, box.read(project) + '\n' + edit + '\n');
    row.second = await box.command('start', other, { date: day }, at('09:31'));
    assert(row.second.success && !row.second.alreadyRunning && row.second.instanceId && row.second.instanceId !== start.instanceId);
    row.newTimer = box.json(timers).find(timer => timer.instanceId === row.second.instanceId);
    assert(row.newTimer?.taskId === other);
    row.retry = await box.command('stop', task, options, at('09:32'));
  }
  const final = await state();
  row.final = final;
  const checks = stopChecks(row);
  assert(order !== 'unconfirmed' || unconfirmed || !checks.modelOk, 'UNREACHED receipt confirmation');
  return { ...row, ...checks };
}

export function stopChecks(row) {
  const { order, initial, partial, first, final, start } = row;
  const retry = order !== 'normal';
  const before = order === 'before' || order === 'blocked';
  const report = failureReport(row);
  const result = row.retry ?? first;
  const matches = entry => entry.instanceId === start.instanceId && entry.taskId === task &&
    entry.executionComment === comment && entry.startTime === start.startTime;
  const logged = (state, count) => state.logs.length === 1 && matches(state.logs[0]) &&
    state.lines.length === count && state.lines.every(line => line.entryId && line.dateKey === day &&
      line.op === 'upsert' && matches(line.payload)) && new Set(state.lines.map(line => line.entryId)).size === count;
  const modelOk = final.logs.length === 1 && final.logs[0].instanceId === start.instanceId &&
    final.copies === 1 && !final.timers.some(t => t.instanceId === start.instanceId) &&
    final.timers.some(t => equal(t, row.newTimer)) === retry && final.note.includes(edit) === (order === 'edit') &&
    final.receipt === 'none';
  const detailsOk = (!retry || (report.ok && equal(initial, partial.timers))) &&
    logged(partial, 1) && partial.copies === (before ? 0 : 1) &&
    result.exit === 0 && result.success === true && result.instanceId === start.instanceId && result.executionComment === comment &&
    equal(final.lines[0], partial.lines[0]) && logged(final, retry ? 2 : 1) && final.logs[0].stopTime === result.stopTime &&
    [partial, final].every(s => s.copies === s.note.split('✓ ' + comment).length - 1) &&
    equal(final.timers, retry ? [row.newTimer] : []) && (order !== 'edit' || final.note.split(edit).length === 2);
  return { report, modelOk, detailsOk, ok: modelOk && detailsOk };
}
