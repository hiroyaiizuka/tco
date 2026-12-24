import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { log, sandbox } from './sandbox.mjs';
import { open } from './plugin.mjs';

const month = '2026-02';
const day = month + '-27';
const path = log + month + '-state.json';
const now = new Date('2026-02-26T12:00:00+09:00');
const routes = ['first', 'between', 'reopen', 'last', 'new', 'create', 'unreadable'];
export const monthOrders = { current: [...routes, 'recheck'], unfixed: routes, lost: ['between', 'reopen'] };
const append = `return await this.vault.appendMonthNotification(path, async () => {
        const current = await this.readMonthFile(path).catch(() => null);
        return isObject(current?.metadata);
      });`;
const old = `metadata.lastUpdated = now.toISOString();
    await this.vault.writeFile(path, JSON.stringify(parsed, null, 2));`;
const rewrite = `parsed.metadata.lastUpdated = now.toISOString();
      await this.vault.writeFile(path, JSON.stringify(parsed, null, 2));
      return true;`;
// The write that #83 replaced, and the same write with every other day dropped.
export const monthUnfixed = ['DayStateService', [append, old], rewrite];
export const monthFault = ['DayStateService', [append, old], 'parsed.days = {};\n      ' + rewrite];

export async function monthCase(tco, plugin, order, rewrites = false) {
  const box = await sandbox(tco);
  const events = [];
  const row = { month, day, order, rewrites, events, payload: [] };
  const commentsIn = text => JSON.parse(text).days[day]?.comments ?? [];
  const disk = () => commentsIn(box.read(path));
  const fresh = () => open(plugin, box, day, path, events);
  const create = order === 'new' || order === 'create';
  if (create) await fs.unlink(box.path(path));
  const read = box.vault.readFileBytes.bind(box.vault);
  box.vault.readFileBytes = async key => {
    assert.equal(key, path);
    if (order === 'recheck' && events.includes('tco.read')) await save();
    events.push('tco.read');
    if (order === 'unreadable') throw Object.assign(Error('read denied'), { code: 'EACCES' });
    const bytes = await read(key);
    row.payload = commentsIn(bytes);
    return bytes;
  };
  const touch = () => box.days.touchMonth(month, now);
  if (!plugin) {
    const before = box.read(path);
    for (const method of ['writeFile', 'createFile', 'appendMonthNotification']) {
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
  // Code that never reads again gets the recheck save here, still after the read it writes back.
  async function saveBeforeWrite() {
    if (['between', 'reopen', 'recheck'].includes(order) && !row.comment) await save();
  }
  if (order === 'first') await save();
  const { link, rename, open: openFile } = fs;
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
    row.payload = commentsIn(await fs.readFile(tmp, 'utf8'));
    await saveBeforeWrite();
    row.before = disk();
    await rename(tmp, target);
    assert.equal(box.json(path).metadata.lastUpdated, now.toISOString());
    row.after = disk();
    events.push('tco.renamed');
  };
  // Stop at the append itself, after every check tco makes on the open file.
  fs.open = async (target, flags, mode) => {
    const handle = await openFile(target, flags, mode);
    if (typeof flags !== 'number' || !(flags & constants.O_APPEND)) return handle;
    assert.equal(target, await fs.realpath(box.path(path)));
    const appendFile = handle.appendFile.bind(handle);
    handle.appendFile = async data => {
      events.push('tco.append.ready');
      await saveBeforeWrite();
      row.before = disk();
      const text = box.read(path);
      await appendFile(data);
      assert.equal(box.read(path), text + '\n');
      row.after = disk();
      events.push('tco.appended');
    };
    return handle;
  };
  try { row.touch = await touch(); }
  finally { Object.assign(fs, { link, rename, open: openFile }); }
  assert.equal(row.touch, true);
  if (order === 'create') {
    assert.equal(box.json(path).metadata.lastUpdated, now.toISOString());
    assert.deepEqual(events, ['tco.read', 'tco.link', 'tco.created']);
    row.write = 'create';
  } else {
    const race = create ? ['tco.link', 'EEXIST', 'tco.read'] : [];
    const steps = events.filter(e => e.startsWith('tco.') || e === 'EEXIST');
    const known = { append: ['tco.read', 'tco.append.ready', 'tco.appended'], rewrite: ['tco.rename.ready', 'tco.renamed'] };
    row.write = Object.keys(known).find(way => isDeepStrictEqual(steps, ['tco.read', ...race, ...known[way]]));
    // Any other order is not modeled. The write from before #83 is: in the current code it is a violation.
    assert(row.write, 'UNREACHED known write order ' + steps.join(' '));
    if (rewrites) assert.equal(row.write, 'rewrite');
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
  const write = row.order === 'create' ? 'create' : row.rewrites ? 'rewrite' : 'append';
  const detailsOk = timingOk && row.write === write && row.touch === true && row.month === month && row.day === day &&
    row.comment.text === '別日の記録' && present(row.saved);
  return { modelOk, detailsOk, ok: modelOk && detailsOk };
}
