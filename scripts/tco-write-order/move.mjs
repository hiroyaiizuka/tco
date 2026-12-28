import assert from 'node:assert/strict';
import { isDeepStrictEqual as equal } from 'node:util';
import { log, sandbox } from './sandbox.mjs';

const from = '2026-02-28';
const to = '2026-03-01';
const task = 'tc-task-move-001';
const note = 'TaskChute/Task/Move.md';
const file = day => log + day.slice(0, 7) + '-state.json';
const copies = [1, 2].map(i => ({
  instanceId: task + '_' + from + '_dup-mm2q8280-0000000' + i,
  originalTaskId: task, originalPath: note, scheduledTime: '09:00',
}));
const hidden = [{ instanceId: copies[1].instanceId, taskId: task, path: note,
  deletionType: 'temporary', deletedAt: 123 }];
const empty = { duplicatedInstances: [], deletedInstances: [] };
const source = { duplicatedInstances: copies, deletedInstances: hidden };
const extra = [{ id: 'peer', text: '移動とは別の追記', at: 4, updatedAt: 4 }];
const edited = { ...source, duplicatedInstances: [{ ...copies[0], scheduledTime: '10:00' }, copies[1]] };
export const moveFault = ['TaskMutationService',
  'now => undoDaySave(now, save)', '() => save.before'];

export async function moveCase(tco, order) {
  const box = await sandbox(tco);
  const events = [];
  const refusal = order === 'refuse';
  const conflict = order !== 'normal';
  const original = `---\ntaskId: "${task}"\ntarget_date: "${from}"\ntags: [task]\n---\n# Move\n`;
  box.write(note, original);
  await box.days.updateDay(from, state => Object.assign(state, source));
  await box.days.updateDay(to, state => Object.assign(state, empty));
  const state = day => box.json(file(day)).days[day];
  const select = ({ duplicatedInstances, deletedInstances }) => ({ duplicatedInstances, deletedInstances });
  async function snapshot() {
    const { dayStateService: days, frontmatterService } = await tco.createServices(box.root);
    const left = await days.loadDay(from);
    const right = await days.loadDay(to);
    assert.deepEqual(left, state(from));
    assert.deepEqual(right, state(to));
    return { from: select(left), to: select(right), comments: right.comments,
      target: (await frontmatterService.parseFrontmatter(note)).data.target_date, note: box.read(note) };
  }
  const row = { order, events, initial: await snapshot() };
  assert.deepEqual(row.initial.from, source);
  assert.deepEqual(row.initial.to, empty);
  function observe({ vault }) {
    const write = vault.writeFile.bind(vault);
    vault.writeFile = async (key, data) => {
      await write(key, data);
      const day = key === file(to) ? to : from;
      assert.equal(key, file(day));
      events.push({ saved: day, ...select(state(day)), comments: state(day).comments });
    };
    const conditional = vault.writeFileIfUnchanged.bind(vault);
    vault.writeFileIfUnchanged = async (key, data, expected) => {
      assert.equal(key, note);
      row.committed = await snapshot();
      assert.deepEqual(row.committed.from, empty);
      assert.deepEqual(row.committed.to, source);
      assert.equal(row.committed.target, from);
      const peer = await tco.createServices(box.root);
      await peer.dayStateService.updateDay(to, day => {
        day.comments = extra;
        if (refusal) day.duplicatedInstances[0].scheduledTime = '10:00';
      });
      row.peer = await snapshot();
      assert.deepEqual(row.peer.comments, extra);
      assert.deepEqual(row.peer.to, refusal ? edited : source);
      events.push('peer.saved');
      if (conflict) box.write(note, original + '手編集\n');
      events.push('note.write');
      return conditional(key, data, expected);
    };
  }
  const move = setup => box.command('move', task, { from, date: to }, new Date(from + 'T12:00:00+09:00'), setup);
  row.first = await move(observe);
  assert(row.peer && row.committed);
  const saved = events.filter(e => e.saved);
  assert.deepEqual(saved.slice(0, 3).map(e => e.saved), [to, to, from]);
  assert.deepEqual(select(saved[1]), source);
  assert.deepEqual(select(saved[2]), empty);
  const partial = await snapshot();
  row.partial = partial;
  if (conflict) {
    assert.equal(row.first.code, 'conflict');
    assert.equal(row.first.exit, 1);
    assert.equal(row.first.success, false);
    assert.deepEqual(saved.slice(3).map(e => e.saved), refusal ? [from] : [from, to]);
    row.retry = await move();
  }
  row.final = await snapshot();
  return { ...row, ...moveChecks(row) };
}

export function moveChecks(row) {
  const { order, partial, final } = row;
  const conflict = order !== 'normal';
  const refusal = order === 'refuse';
  const result = row.retry ?? row.first;
  const rollback = !conflict || (equal(partial.from, source) && equal(partial.to, refusal ? edited : empty) &&
    partial.target === from && equal(partial.comments, extra) &&
    row.first.error.includes('Nothing was moved') === !refusal);
  const modelOk = rollback && result.success === true && final.target === to && equal(final.from, empty) &&
    equal(final.to, refusal ? edited : source) && equal(final.comments, extra);
  const detailsOk = result.exit === 0 && result.taskId === task && equal(result.movedDate, { from, to }) &&
    (!conflict || (row.first.exit === 1 && row.first.success === false && row.first.code === 'conflict' &&
      partial.note === row.initial.note + '手編集\n' && final.note.endsWith('手編集\n'))) &&
    (!refusal || row.first.error.includes('another writer changed'));
  return { modelOk, detailsOk, ok: modelOk && detailsOk };
}
