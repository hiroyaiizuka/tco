import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { boardOf, onBoard } from './board';
import { DAY_NAMES, LOG, type Box, type Days, type Json } from './box';
import { add, factsOf, idOf, Names, notesOf, runsOf, type Cast, type Facts, type Run } from './facts';

export interface Row extends Json {
  taskId: string; instanceId: string; state: string; startTime: string | null; stopTime: string | null; slotKey: string; title: string;
}

export interface World {
  /** Read from the vault's files, and from `tco list` for the rows and their order. */
  facts: Facts;
  rows: Record<keyof Days, Row[]>;
  runs: Record<keyof Days, Run[]>;
  timers: Json[];
  /** The rows of each day's board in Obsidian, as board.ts names them. */
  boards: Record<keyof Days, string[]>;
  /** `tco show own`, null when it finds no such task. */
  shown: (Json & { instances: Row[] }) | null;
  /** Where the answers of tco and the files say different things. */
  disagreements: string[];
}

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

const pick = (from: Json, keys: string[]): Json => Object.fromEntries(keys.map(key => [key, from[key] ?? null]));
const RUN_KEYS = ['startTime', 'stopTime', 'durationSec', 'executionComment', 'focusLevel', 'energyLevel'];
const ROW_KEYS = ['state', ...RUN_KEYS, 'slotKey', 'title', 'scheduledTime', 'estimatedMinutes', 'project', 'isDuplicate'];
/** A run as both the log and a row tell it. */
const told = (run: Json): string => JSON.stringify([run.instanceId, pick(run, RUN_KEYS)]);

const parse = <T>(text: string): T => JSON.parse(text) as T;
const same = (a: string[], b: string[]): boolean => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

export async function worldOf(box: Box, cast: Cast): Promise<World> {
  const names = new Names(cast, box);
  const nameOf = ({ instanceId, taskId, taskPath }: Json): string => names.row(instanceId, taskId, taskPath);
  const { yesterday, today, tomorrow } = box.days;
  const [show, ...answers] = await box.readAll([
    ['show', cast.tasks.own], ['list', yesterday], ['list', today], ['list', tomorrow], ['log', yesterday], ['log', today],
  ]);
  const [lists, logs] = [answers.slice(0, 3), answers.slice(3)];
  const facts = factsOf(box, names);
  const disagreements: string[] = [];
  const rows = { yesterday: [], today: [], tomorrow: [] } as World['rows'];
  const runs = { yesterday: [], today: [], tomorrow: [] } as World['runs'];
  const boards = { yesterday: [], today: [], tomorrow: [] } as World['boards'];
  const timers = box.json<Json[]>(`${LOG}/running-task.json`, []);
  const allRuns = runsOf(box);

  for (const [i, day] of DAY_NAMES.entries()) {
    if (lists[i].status !== 0) {
      disagreements.push(`list ${day} fails`);
      continue;
    }
    rows[day] = parse<{ tasks: Row[] }>(lists[i].stdout).tasks;
    runs[day] = allRuns.get(box.days[day]) ?? [];
    boards[day] = await boardOf(box, box.days[day], runs[day], timers.filter(({ date }) => date === box.days[day]));
    for (const row of rows[day]) {
      add(facts, `row ${day} ${nameOf(row)}`, { ...pick(row, ROW_KEYS), comments: (row.comments as Json[]).map(comment => comment.text) });
    }
    facts.set(`order ${day}`, { rows: rows[day].filter(row => row.taskId !== cast.tasks.own).map(nameOf).join(', ') });

    // The copy of the plugin's rules knows daily routines and tasks of a day, which is all a state makes (not the weekly one of the vault).
    const ofCast = rows[day].filter(({ taskId }) => Object.values(cast.tasks).includes(taskId));
    const onScreen = boards[day].filter(row => Object.values(cast.tasks).includes(row.slice(row.indexOf(' ') + 1)));
    const listedRows = ofCast.map(onBoard);
    if (!same(onScreen, listedRows)) disagreements.push(`the board of ${day} has [${onScreen}], the list has [${listedRows}]`);
    // A row that ran is one of the runs, with its times and comment; a running row is one of the timers.
    for (const row of rows[day].filter(({ state }) => state === 'done')) {
      if (!runs[day].some(run => told(run) === told(row))) disagreements.push(`list ${day} has a done ${nameOf(row)} the log's files do not`);
    }
    const running = rows[day].filter(({ state }) => state === 'running');
    const timed = timers.filter(({ date }) => date === box.days[day]);
    for (const row of running.filter(({ instanceId }) => !timed.some(timer => timer.instanceId === instanceId))) {
      disagreements.push(`list ${day} has a running ${nameOf(row)} no timer is for`);
    }
    for (const timer of timed.filter(({ instanceId }) => !running.some(row => row.instanceId === instanceId))) {
      disagreements.push(`list ${day} has no running row for the timer of ${nameOf(timer)}`);
    }
    if (day === 'tomorrow') continue;
    if (logs[i].status !== 0) disagreements.push(`log ${day} fails`);
    else if (!same(parse<{ executions: Run[] }>(logs[i].stdout).executions.map(told), runs[day].map(told))) disagreements.push(`log ${day} and the log's files differ`);
  }

  const answer = parse<NonNullable<World['shown']>>(show.stdout === '' ? '{}' : show.stdout);
  const shown = show.status === 0 ? answer : null;
  const notes = notesOf(box).filter(path => idOf(box.read(path)) === cast.tasks.own).length;
  if (shown === null && (answer.code !== 'not_found' || notes > 0)) disagreements.push(`show fails with ${String(answer.code)}`);
  const listed = rows.today.filter(row => row.taskId === cast.tasks.own).map(row => JSON.stringify(row));
  const inShow = shown?.instances.map(row => JSON.stringify(row)) ?? [];
  // Of two notes with one taskId, show has the first only (docs/commands.md).
  if (shown && !(notes < 2 ? same(inShow, listed) : inShow.every(row => listed.includes(row)))) {
    disagreements.push('show and list differ on the rows of own today');
  }
  return { facts, rows, runs, timers, boards, shown, disagreements };
}
