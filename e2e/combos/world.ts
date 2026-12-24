import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { boardOf } from './board';
import { LOG, TASKS, type Box, type Days, type Json } from './box';

/** Who a state is about: its tasks and duplicates, by the name the table gives them. `own` is the one the commands act on. */
export interface Cast {
  tasks: { own: string } & Record<string, string>;
  copies?: Record<string, string>;
}

export interface Row extends Json {
  taskId: string; instanceId: string; state: string; startTime: string | null; stopTime: string | null; slotKey: string; title: string;
}
export interface Run extends Json { instanceId: string; startTime: string; stopTime: string; durationSec: number }

/**
 * What a user has, one entry a thing: `row today own`, `run today copy`, `timer own`, `comment …`, `note own`,
 * `line <project> …`, `mark …`, `file …`. Read from the vault's files, and from `tco list` for the rows and their order.
 */
export type Facts = Map<string, string>;

export interface World {
  facts: Facts;
  rows: Record<keyof Days, Row[]>;
  runs: Record<keyof Days, Run[]>;
  timers: Json[];
  /** Whether the board in Obsidian leaves out that row of the day. */
  isOffBoard: Record<keyof Days, (row: Row) => boolean>;
  /** `tco show own`, null when it finds no such task. */
  shown: (Json & { instances: Row[] }) | null;
  /** Where the answers of tco and the files say different things. */
  disagreements: string[];
}

export const DAY_NAMES = ['yesterday', 'today', 'tomorrow'] as const;

/** Every file under the box, the vault and the home folder, with when it was written and its bytes. */
export function filesOf(box: Box): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else files.set(relative(box.root, path), `${statSync(path).mtimeMs} ${createHash('sha1').update(readFileSync(path)).digest('hex')}`);
    }
  };
  walk(box.root);
  return files;
}

export function changedKeys(before: Map<string, string>, after: Map<string, string>): string[] {
  return [...new Set([...before.keys(), ...after.keys()])].filter(key => before.get(key) !== after.get(key)).sort();
}

/** Names tasks, and rows of them, the way the table does. */
class Names {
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
}

/** The task a tco row's ID names, and the note one of Obsidian's does. */
const taskOf = (instanceId: unknown): string | undefined => /^(tc-task-.+?)(?:::|_\d{4}-)/u.exec(String(instanceId))?.[1];
const pathOf = (instanceId: unknown): string | undefined => /^(TaskChute\/.+?\.md)_\d{4}-/u.exec(String(instanceId))?.[1];
const idOf = (text: string): string | undefined => /^taskId:\s*['"]?([^'"\n]+)/mu.exec(text)?.[1];

function notesOf(box: Box): string[] {
  const names = readdirSync(box.path(TASKS), { recursive: true, encoding: 'utf8' });
  return names.filter(name => name.endsWith('.md')).map(name => `${TASKS}/${name}`).sort();
}

const pick = (from: Json, keys: string[]): string => JSON.stringify(Object.fromEntries(keys.map(key => [key, from[key] ?? null])));
const RUN_KEYS = ['startTime', 'stopTime', 'durationSec', 'executionComment', 'focusLevel', 'energyLevel'];
const ROW_KEYS = ['state', ...RUN_KEYS, 'slotKey', 'title', 'scheduledTime', 'estimatedMinutes', 'project', 'isDuplicate'];
const TIMER_KEYS = ['date', 'startTime', 'taskPath', 'taskTitle', 'taskId'];

/**
 * The runs of a day as the plugin folds them (LogReconciler): the month's snapshot, then the lines of each device's
 * inbox past the snapshot's cursor, the later recordedAt winning. Written apart from tco's own reading of them.
 */
function runsOf(box: Box, day: string): Run[] {
  type Line = { op: string; deviceId: string; dateKey: string; recordedAt: string; payload: Run };
  const month = day.slice(0, 7);
  const snapshot = box.json<{ taskExecutions?: Record<string, Run[]>; meta?: { processedCursor?: Record<string, number> } }>(`${LOG}/${month}-tasks.json`, {});
  const runs = new Map((snapshot.taskExecutions?.[day] ?? []).map(run => [run.instanceId, run]));
  const devices = box.has(`${LOG}/inbox`) ? readdirSync(box.path(`${LOG}/inbox`)) : [];
  const lines = devices.flatMap(device => {
    const file = `${LOG}/inbox/${device}/${month}.jsonl`;
    if (!box.has(file)) return [];
    const all = box.read(file).split('\n').filter(Boolean).map(line => JSON.parse(line) as Line);
    return all.slice(snapshot.meta?.processedCursor?.[device] ?? 0);
  });
  for (const { op, dateKey, recordedAt, payload } of lines.sort((a, b) => a.recordedAt.localeCompare(b.recordedAt))) {
    if (dateKey !== day || op === 'summary') continue;
    if (op === 'delete') runs.delete(payload.instanceId);
    else runs.set(payload.instanceId, { ...runs.get(payload.instanceId), ...payload, recordedAt });
  }
  return [...runs.values()];
}

/** One more fact; a second one of the same name is `#2`, so that a doubled entry shows. */
function add(facts: Facts, key: string, value: string): void {
  let name = key;
  for (let n = 2; facts.has(name); n += 1) name = `${key} #${n}`;
  facts.set(name, value);
}

const KNOWN_LISTS = ['hiddenRoutines', 'deletedInstances', 'duplicatedInstances', 'comments', 'slotOverrides', 'slotOverridesMeta', 'orders', 'ordersMeta'];

function addStateFacts(facts: Facts, box: Box, names: Names, dayName: (day: string) => string): void {
  for (const file of readdirSync(box.path(LOG)).filter(name => name.endsWith('-state.json'))) {
    let month: { days?: Record<string, Json> };
    try {
      month = JSON.parse(box.read(`${LOG}/${file}`)) as typeof month;
    } catch {
      add(facts, `file ${file}`, box.read(`${LOG}/${file}`));
      continue;
    }
    for (const [date, state] of Object.entries(month.days ?? {})) {
      const day = dayName(date);
      const list = (key: string): Json[] => state[key] as Json[] | undefined ?? [];
      const lifted = (entry: Json, at: unknown): string => Number(entry.restoredAt ?? 0) > Number(at ?? 0) ? 'lifted' : 'on';
      for (const entry of list('deletedInstances')) {
        add(facts, `mark ${day} deleted ${names.row(entry.instanceId, entry.taskId, entry.path)}`, lifted(entry, entry.deletedAt ?? entry.timestamp));
      }
      for (const entry of list('hiddenRoutines')) add(facts, `mark ${day} hidden ${names.task(undefined, entry.path)}`, lifted(entry, entry.hiddenAt));
      for (const entry of list('duplicatedInstances')) {
        add(facts, `mark ${day} duplicate ${names.row(entry.instanceId, entry.originalTaskId, entry.originalPath)}`, pick(entry, ['scheduledTime', 'restoredAt']));
      }
      for (const comment of list('comments')) {
        add(facts, `comment ${day} ${comment.instanceId === undefined ? 'day' : names.row(comment.instanceId, undefined)}`,
          pick(comment, ['at', 'text', 'deletedAt']));
      }
      const rest = Object.entries(state).filter(([key]) => !KNOWN_LISTS.includes(key));
      if (rest.length > 0) facts.set(`mark ${day} of the plugin's own`, JSON.stringify(rest));
    }
  }
}

/** Facts about the files no other kind names: logs of AI runs, settings, the notes of goals and projects a line at a time. */
function addFileFacts(facts: Facts, box: Box, names: Names): void {
  for (const path of readdirSync(box.vault, { recursive: true, encoding: 'utf8' }).sort()) {
    if (statSync(box.path(path)).isDirectory() || /-state\.json$|running-task\.json$|\/inbox\//u.test(path)) continue;
    if (path.startsWith(`${TASKS}/`)) add(facts, `note ${names.task(idOf(box.read(path)), path)}`, `${path}\n${box.read(path)}`);
    else if (/^TaskChute\/(?:Projects|Goals)\//u.test(path)) {
      for (const line of box.read(path).split('\n').filter(text => text.trim() !== '')) add(facts, `line ${basename(path, '.md')} ${line.trim()}`, 'there');
    } else facts.set(`${path.startsWith('.trash/') ? 'trash' : 'file'} ${path}`, createHash('sha1').update(readFileSync(box.path(path))).digest('hex'));
  }
}

const parse = <T>(text: string): T => JSON.parse(text) as T;
const same = (a: string[], b: string[]): boolean => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

export async function worldOf(box: Box, cast: Cast): Promise<World> {
  const names = new Names(cast, box);
  const dayName = (date: string): string => DAY_NAMES.find(name => box.days[name] === date) ?? date;
  const { yesterday, today, tomorrow } = box.days;
  const [show, ...told] = await box.readAll([
    ['show', cast.tasks.own], ['list', yesterday], ['list', today], ['list', tomorrow], ['log', yesterday], ['log', today],
  ]);
  const [lists, logs] = [told.slice(0, 3), told.slice(3)];
  const facts: Facts = new Map();
  const disagreements: string[] = [];
  const rows = { yesterday: [], today: [], tomorrow: [] } as World['rows'];
  const runs = { yesterday: [], today: [], tomorrow: [] } as World['runs'];
  const timers = box.json<Json[]>(`${LOG}/running-task.json`, []);
  const isOffBoard = Object.fromEntries(DAY_NAMES.map(day => [day, boardOf(box, box.days[day])])) as World['isOffBoard'];

  addStateFacts(facts, box, names, dayName);
  addFileFacts(facts, box, names);
  for (const timer of timers) add(facts, `timer ${names.row(timer.instanceId, timer.taskId, timer.taskPath)}`, pick(timer, TIMER_KEYS));

  DAY_NAMES.forEach((day, i) => {
    if (lists[i].status !== 0) {
      disagreements.push(`list ${day} fails`);
      return;
    }
    rows[day] = parse<{ tasks: Row[] }>(lists[i].stdout).tasks;
    runs[day] = runsOf(box, box.days[day]);
    for (const row of rows[day]) {
      const comments = (row.comments as Json[]).map(comment => comment.text);
      add(facts, `row ${day} ${names.row(row.instanceId, row.taskId)}`, `${pick(row, ROW_KEYS)} ${JSON.stringify(comments)}`);
    }
    for (const run of runs[day]) add(facts, `run ${day} ${names.row(run.instanceId, run.taskId, run.taskPath)}`, pick(run, RUN_KEYS));
    facts.set(`order ${day}`, rows[day].filter(row => row.taskId !== cast.tasks.own).map(row => names.row(row.instanceId, row.taskId)).join(', '));

    for (const row of rows[day].filter(isOffBoard[day])) disagreements.push(`the board of ${day} does not have the ${names.row(row.instanceId, row.taskId)} the list has`);
    // A row that ran is one of the runs, with its times and comment; a running row is one of the timers.
    const listed = rows[day].filter(row => row.state === 'done');
    for (const row of listed) {
      if (!runs[day].some(run => run.instanceId === row.instanceId && pick(run, RUN_KEYS) === pick(row, RUN_KEYS))) {
        disagreements.push(`list ${day} has a done ${names.row(row.instanceId, row.taskId)} the log's files do not`);
      }
    }
    for (const row of rows[day].filter(candidate => candidate.state === 'running')) {
      if (!timers.some(timer => timer.instanceId === row.instanceId && timer.date === box.days[day])) {
        disagreements.push(`list ${day} has a running ${names.row(row.instanceId, row.taskId)} no timer is for`);
      }
    }
    for (const timer of timers.filter(({ date }) => date === box.days[day])) {
      if (!rows[day].some(row => row.instanceId === timer.instanceId && row.state === 'running')) {
        disagreements.push(`list ${day} has no running row for the timer of ${names.row(timer.instanceId, timer.taskId, timer.taskPath)}`);
      }
    }
    if (day === 'tomorrow') return;
    const logged = logs[i].status === 0 ? parse<{ executions: Run[] }>(logs[i].stdout).executions : [];
    if (!same(logged.map(run => run.instanceId + pick(run, RUN_KEYS)), runs[day].map(run => run.instanceId + pick(run, RUN_KEYS)))) {
      disagreements.push(`log ${day} and the log's files differ`);
    }
  });

  const shown = show.status === 0 ? parse<NonNullable<World['shown']>>(show.stdout) : null;
  const listed = rows.today.filter(row => row.taskId === cast.tasks.own).map(row => JSON.stringify(row));
  const inShow = shown?.instances.map(row => JSON.stringify(row)) ?? [];
  // Of two notes with one taskId, show has the first only (docs/commands.md).
  const isOneNote = notesOf(box).filter(path => idOf(box.read(path)) === cast.tasks.own).length < 2;
  if (shown && !(isOneNote ? same(inShow, listed) : inShow.every(row => listed.includes(row)))) {
    disagreements.push('show and list differ on the rows of own today');
  }
  return { facts, rows, runs, timers, isOffBoard, shown, disagreements };
}
