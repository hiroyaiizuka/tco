import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { log, sandbox } from './sandbox.mjs';
import { open } from './plugin.mjs';

const month = '2026-02';
const day = month + '-27';
const path = log + month + '-state.json';
const now = new Date('2026-02-26T12:00:00+09:00');
export const fault = ['DayStateService', 'metadata.lastUpdated = now.toISOString();\n    await this.vault.writeFile',
  'metadata.lastUpdated = now.toISOString(); parsed.days = {};\n    await this.vault.writeFile'];

export async function monthCase(tco, plugin, order) {
  const box = await sandbox(tco);
  const events = [];
  const row = { month, day, order, events };
  const disk = () => box.json(path).days[day]?.comments ?? [];
  const fresh = () => open(plugin, box, day, path, events);
  const create = order === 'new' || order === 'create';
  if (create) await fs.unlink(box.path(path));
  const read = box.vault.readFileBytes.bind(box.vault);
  box.vault.readFileBytes = async key => {
    assert.equal(key, path);
    events.push('tco.read');
    if (order === 'unreadable') throw Object.assign(Error('read denied'), { code: 'EACCES' });
    return read(key);
  };
  const touch = () => box.days.touchMonth(month, now);
  if (!plugin) {
    const before = box.read(path);
    for (const method of ['writeFile', 'createFile']) {
      const write = box.vault[method].bind(box.vault);
      box.vault[method] = (...args) => { events.push(method); return write(...args); };
    }
    row.touch = await touch();
    assert.equal(events[0], 'tco.read');
    row.unchanged = before === box.read(path);
    return { ...row, ...monthChecks(row) };
  }

  globalThis.activeWindow = {
    crypto: { randomUUID: () => '00000000-0000-4000-8000-000000000001' },
    setTimeout: (fn, ms) => { events.push('debounce:' + ms); return setTimeout(fn, 0); },
    clearTimeout,
  };
  let view = fresh();
  async function save() {
    row.comment = await view.append();
    row.saved = disk();
    assert.deepEqual(row.saved, [row.comment], 'UNREACHED completed comment save');
  }
  if (order === 'first') await save();
  const link = fs.link;
  const rename = fs.rename;
  fs.link = async (tmp, target) => {
    assert.equal(target, box.path(path));
    events.push('tco.link');
    if (order === 'create') {
      await link(tmp, target);
      events.push('tco.created');
      row.after = disk();
      return;
    }
    await save();
    try { return await link(tmp, target); }
    catch (error) { events.push(error.code); throw error; }
  };
  fs.rename = async (tmp, target) => {
    assert.equal(target, await fs.realpath(box.path(path)));
    events.push('tco.rename.ready');
    row.payload = JSON.parse(await fs.readFile(tmp, 'utf8')).days[day]?.comments ?? [];
    if (order === 'between' || order === 'reopen') await save();
    row.before = disk();
    await rename(tmp, target);
    row.after = disk();
    events.push('tco.renamed');
  };
  try { row.touch = await touch(); }
  finally { fs.rename = rename; fs.link = link; }
  assert.equal(row.touch, true);
  assert.equal(box.json(path).metadata.lastUpdated, now.toISOString());
  if (order === 'create') {
    assert.deepEqual(events, ['tco.read', 'tco.link', 'tco.created']);
  } else {
    const race = create ? ['tco.link', 'EEXIST', 'tco.read'] : [];
    assert.deepEqual(events.filter(e => e.startsWith('tco.') || e === 'EEXIST'),
      ['tco.read', ...race, 'tco.rename.ready', 'tco.renamed']);
  }
  const late = order === 'last' || order === 'create';
  if (order === 'reopen') view = fresh();
  // getDayState would populate a cold cache in the two notification-first cases.
  row.beforeNotifyLive = late ? null : await view.read();
  row.beforeNotify = disk();
  events.push('sample.beforeNotify');
  await view.notify(order === 'create' ? 'create' : 'modify');
  row.afterNotify = disk();
  events.push('sample.afterNotify');
  row.afterNotifyLive = late ? null : await view.read();
  if (late) await save();
  assert(row.comment);
  assert(events.includes(order === 'new' ? 'plugin.create' : 'plugin.modify'));
  row.live = await view.read();
  row.final = disk();
  row.reopened = await fresh().read();
  return { ...row, ...monthChecks(row) };
}

export function monthChecks(row) {
  if (row.order === 'unreadable') {
    const detailsOk = row.touch === false && row.unchanged && isDeepStrictEqual(row.events, ['tco.read']);
    return { modelOk: true, detailsOk, ok: detailsOk };
  }
  const late = row.order === 'last' || row.order === 'create';
  const present = comments => isDeepStrictEqual(comments, [row.comment]);
  const modelOk = [row.final, row.live, row.reopened].every(present) &&
    (late || [row.after, row.beforeNotify, row.afterNotify, row.beforeNotifyLive, row.afterNotifyLive].every(present));
  const timingOk = late
    ? [row.after, row.beforeNotify, row.afterNotify].every(list => isDeepStrictEqual(list, [])) &&
      row.beforeNotifyLive === null && row.afterNotifyLive === null
    : present(row.before);
  const detailsOk = timingOk && row.touch === true && row.month === month && row.day === day &&
    row.comment.text === '別日の記録' && present(row.saved);
  return { modelOk, detailsOk, ok: modelOk && detailsOk };
}
