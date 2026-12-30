import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { DAY_NAMES, LOG, TASKS, type Box, type Json } from './box';

/** Who a state is about: its tasks and duplicates, by the name the table gives them. `own` is the one the commands act on. */
export interface Cast {
  tasks: { own: string } & Record<string, string>;
  copies?: Record<string, string>;
}

export interface Run extends Json { instanceId: string; startTime: string; stopTime: string; durationSec: number }

/**
 * What a user has, one entry a thing, with a field for each part of it: `note own` has its `body` and each key of its
 * frontmatter. The things: `row <day> <who>`, `run …`, `timer <who>`, `comment …`, `log …` (a line of the inbox),
 * `note <who>`, `trash <who>`, `line <project> …`, `mark …`, `place …` and `slot …` (where the board has a row), `file …`.
 */
export type Facts = Map<string, Json>;

/** Names tasks, and rows of them, the way the table does. */
export class Names {
  private readonly byId = new Map<string, string>();
  private readonly byPath = new Map<string, string>();
  private readonly copies: Map<string, string>;

  constructor(cast: Cast, box: Box) {
    for (const [name, id] of Object.entries(cast.tasks)) this.byId.set(id, name);
    this.copies = new Map(Object.entries(cast.copies ?? {}).map(([name, id]) => [id, name]));
    for (const path of notesOf(box)) this.byPath.set(path, this.task(idOf(box.read(path)), path));
  }

  task(taskId: unknown, path?: unknown): string {
    if (typeof taskId === 'string') return this.byId.get(taskId) ?? (/^tc-task-[\da-f]{8}-/u.test(taskId) ? 'new task' : taskId);
    return typeof path === 'string' ? this.byPath.get(path) ?? basename(path, '.md') : 'day';
  }

  row(instanceId: unknown, taskId: unknown, path?: unknown): string {
    const copy = this.copies.get(String(instanceId));
    if (copy !== undefined) return copy;
    const task = this.task(taskId ?? taskOf(instanceId), path ?? pathOf(instanceId));
    return /_dup-|_\d{10,}_/u.test(String(instanceId)) ? `new copy of ${task}` : task;
  }

  /** What the day's orders and slots are kept by: a task's ID, its note's path or a row's ID. */
  key(id: string): string {
    const known = this.byId.get(id) ?? this.byPath.get(id) ?? this.row(id, undefined);
    return known === 'day' ? id : known;
  }
}

/** The task a tco row's ID names, and the note one of Obsidian's does. */
const taskOf = (instanceId: unknown): string | undefined => /^(tc-task-.+?)(?:::|_\d{4}-)/u.exec(String(instanceId))?.[1];
const pathOf = (instanceId: unknown): string | undefined => /^(TaskChute\/.+?\.md)_\d{4}-/u.exec(String(instanceId))?.[1];
export const idOf = (text: string): string | undefined => /^taskId:\s*['"]?([^'"\n]+)/mu.exec(text)?.[1];

export function notesOf(box: Box): string[] {
  const names = readdirSync(box.path(TASKS), { recursive: true, encoding: 'utf8' });
  return names.filter(name => name.endsWith('.md')).map(name => `${TASKS}/${name}`).sort();
}

interface Line { op: string; deviceId: string; dateKey: string; recordedAt: string; payload: Run }
type Snapshot = { taskExecutions?: Record<string, Run[]>; meta?: { processedCursor?: Record<string, number> } };

/** The lines of each device's inbox, by the month they are of. */
function inboxOf(box: Box): Array<{ month: string; device: string; lines: Line[] }> {
  if (!box.has(`${LOG}/inbox`)) return [];
  return readdirSync(box.path(`${LOG}/inbox`)).flatMap(device => readdirSync(box.path(`${LOG}/inbox/${device}`)).map(file => ({
    device, month: file.slice(0, 7), lines: box.read(`${LOG}/inbox/${device}/${file}`).split('\n').filter(Boolean).map(line => JSON.parse(line) as Line),
  })));
}

/**
 * The runs of every day as the plugin folds them (LogReconciler): the month's snapshot, then the lines of each device's
 * inbox past the snapshot's cursor, the later recordedAt winning. Written apart from tco's own reading of them.
 */
export function runsOf(box: Box): Map<string, Run[]> {
  const days = new Map<string, Map<string, Run>>();
  const runsOn = (day: string): Map<string, Run> => days.get(day) ?? days.set(day, new Map()).get(day)!;
  const cursors = new Map<string, Record<string, number>>();
  for (const file of readdirSync(box.path(LOG)).filter(name => name.endsWith('-tasks.json'))) {
    const { taskExecutions, meta } = box.json<Snapshot>(`${LOG}/${file}`, {});
    cursors.set(file.slice(0, 7), meta?.processedCursor ?? {});
    for (const [day, runs] of Object.entries(taskExecutions ?? {})) for (const run of runs) runsOn(day).set(run.instanceId, run);
  }
  const lines = inboxOf(box).flatMap(({ month, device, lines: all }) => all.slice(cursors.get(month)?.[device] ?? 0));
  for (const { op, dateKey, recordedAt, payload } of lines.sort((a, b) => a.recordedAt.localeCompare(b.recordedAt))) {
    const runs = runsOn(dateKey);
    if (op === 'delete') runs.delete(payload.instanceId);
    else if (op !== 'summary') runs.set(payload.instanceId, { ...runs.get(payload.instanceId), ...payload, recordedAt });
  }
  return new Map([...days].map(([day, runs]) => [day, [...runs.values()]]));
}

/** One more fact; a second one of the same name is `#2`, so that a doubled entry shows. */
export function add(facts: Facts, key: string, fields: Json): void {
  let name = key;
  for (let n = 2; facts.has(name); n += 1) name = `${key} #${n}`;
  facts.set(name, fields);
}

/** One more fact of a kind a user has many of, one after another: they are numbered from 1. */
function append(facts: Facts, key: string, fields: Json): void {
  let n = 1;
  while (facts.has(`${key} ${n}`)) n += 1;
  facts.set(`${key} ${n}`, fields);
}

/** The fields of a mark that hides a row, including which time wins. */
function mark(entry: Json): Json {
  const { deletedAt, timestamp, hiddenAt, restoredAt } = entry;
  return { ...entry, isOn: Number(restoredAt ?? 0) <= Number(deletedAt ?? timestamp ?? hiddenAt ?? 0) };
}

const DAY_KEYS = ['hiddenRoutines', 'deletedInstances', 'duplicatedInstances', 'comments', 'slotOverrides', 'slotOverridesMeta', 'orders', 'ordersMeta'];

function addDayFacts(facts: Facts, state: Json, names: Names, day: string): void {
  const list = (key: string): Json[] => state[key] as Json[] | undefined ?? [];
  const map = (key: string): Record<string, Json> => state[key] as Record<string, Json> | undefined ?? {};
  for (const entry of list('deletedInstances')) add(facts, `mark ${day} deleted ${names.row(entry.instanceId, entry.taskId, entry.path)}`, mark(entry));
  for (const entry of list('hiddenRoutines')) add(facts, `mark ${day} hidden ${names.row(entry.instanceId, undefined, entry.path)}`, mark(entry));
  for (const entry of list('duplicatedInstances')) add(facts, `mark ${day} duplicate ${names.row(entry.instanceId, entry.originalTaskId, entry.originalPath)}`, entry);
  for (const entry of list('comments')) append(facts, `comment ${day} ${entry.instanceId === undefined ? 'day' : names.row(entry.instanceId, undefined)}`, entry);
  for (const key of new Set([...Object.keys(map('orders')), ...Object.keys(map('ordersMeta'))])) {
    const [id, slot] = [key.slice(0, key.lastIndexOf('::')), key.slice(key.lastIndexOf('::') + 2)];
    add(facts, `place ${day} ${names.key(id)} ${slot}`, { order: map('orders')[key], meta: map('ordersMeta')[key]?.order });
  }
  for (const id of new Set([...Object.keys(map('slotOverrides')), ...Object.keys(map('slotOverridesMeta'))])) {
    add(facts, `slot ${day} ${names.key(id)}`, { slotKey: map('slotOverrides')[id], meta: map('slotOverridesMeta')[id]?.slotKey, updatedAt: map('slotOverridesMeta')[id]?.updatedAt });
  }
  const rest = Object.entries(state).filter(([key]) => !DAY_KEYS.includes(key));
  if (rest.length > 0) facts.set(`mark ${day} of the plugin's own`, Object.fromEntries(rest));
}

/** A note's place, its body and the text of each key of its frontmatter. */
function noteFields(path: string, text: string): Json {
  const [, head = '', body = text] = /^---\n([\s\S]*?\n)---\n([\s\S]*)$/u.exec(text) ?? [];
  const keys = head.split(/^(?=[^\s-])/mu).map(block => [block.slice(0, block.indexOf(':')), block]);
  return { path, body, ...Object.fromEntries(keys) };
}

/** Facts about the files no other kind names: the notes, logs of AI runs, settings, the notes of goals and projects a line at a time. */
function addFileFacts(facts: Facts, box: Box, names: Names): void {
  for (const path of readdirSync(box.vault, { recursive: true, encoding: 'utf8' }).sort()) {
    if (statSync(box.path(path)).isDirectory() || /-state\.json$|running-task\.json$|\/inbox\//u.test(path)) continue;
    const place = path.startsWith(`${TASKS}/`) ? 'note' : path.startsWith('.trash/') ? 'trash' : null;
    if (place !== null) add(facts, `${place} ${names.task(idOf(box.read(path)), path)}`, noteFields(path, box.read(path)));
    else if (/^TaskChute\/(?:Projects|Goals)\//u.test(path)) {
      for (const line of box.read(path).split('\n').filter(text => text.trim() !== '')) add(facts, `line ${basename(path, '.md')} ${line.trim()}`, {});
    } else facts.set(`file ${path}`, { bytes: createHash('sha1').update(readFileSync(box.path(path))).digest('hex') });
  }
}

/** What the vault's files say. */
export function factsOf(box: Box, names: Names): Facts {
  const facts: Facts = new Map();
  const dayName = (date: string): string => DAY_NAMES.find(name => box.days[name] === date) ?? date;
  for (const file of readdirSync(box.path(LOG)).filter(name => name.endsWith('-state.json'))) {
    let month: { days?: Record<string, Json>; metadata?: Json };
    try {
      month = JSON.parse(box.read(`${LOG}/${file}`)) as typeof month;
    } catch {
      facts.set(`file ${file}`, { text: box.read(`${LOG}/${file}`) });
      continue;
    }
    const { days = {}, metadata, ...rest } = month;
    facts.set(`file ${file}`, { ...rest, metadata: { ...metadata, lastUpdated: null } });
    for (const [date, state] of Object.entries(days)) addDayFacts(facts, state, names, dayName(date));
  }
  addFileFacts(facts, box, names);
  for (const timer of box.json<Json[]>(`${LOG}/running-task.json`, [])) add(facts, `timer ${names.row(timer.instanceId, timer.taskId, timer.taskPath)}`, timer);
  for (const [date, runs] of runsOf(box)) {
    // When and by which device a line was written is the log's own business; the line itself is a fact below.
    for (const run of runs) add(facts, `run ${dayName(date)} ${names.row(run.instanceId, run.taskId, run.taskPath)}`, { ...run, recordedAt: null, entryId: null, deviceId: null });
  }
  for (const { op, dateKey, payload, ...line } of inboxOf(box).flatMap(({ lines }) => lines)) {
    append(facts, `log ${dayName(dateKey)} ${op} ${names.row(payload.instanceId, payload.taskId, payload.taskPath)}`, { ...line, payload });
  }
  return facts;
}
