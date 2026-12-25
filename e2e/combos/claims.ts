import { onBoard } from './board';
import { DAY_NAMES, STEP, type Days, type Json } from './box';
import type { Built, Claims } from './judge';
import { slotAt } from './obsidian';
import type { Row, World } from './world';

/**
 * What a success of each command has to have done. What is asked comes from the vault before the command and from the
 * clock, never from the answer alone: an answer and a file that are wrong by the same amount agree with each other.
 */
export type Day = keyof Days;

/** The row a command is about: the task's own, or the duplicate the state calls `copy`. */
export type Who = 'own' | 'copy';

const own = ({ cast }: Built): string => cast.tasks.own;
const unless = (held: boolean, text: string): string | false => !held && text;
const isSame = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Each field of `wanted` that is another in `found`. */
const differs = (what: string, found: Json | undefined, wanted: Json): Array<string | false> => found === undefined
  ? [`${what} is not there`]
  : Object.entries(wanted).map(([key, value]) => unless(isSame(found[key], value), `${what} has ${key} ${JSON.stringify(found[key])}, not ${JSON.stringify(value)}`));

/** When the command starts, by its own clock. A slow machine has it end up to a minute later. */
const nowOf = ({ box }: Built): number => box.now + STEP;
const isNow = (ms: number, built: Built): boolean => ms >= nowOf(built) && ms < nowOf(built) + 60_000;
/** `09:05:00`, as the log has it. */
const clockOf = (ms: number): string => Number.isNaN(ms) ? 'no time' : new Date(ms + 9 * 3_600_000).toISOString().slice(11, 19);
const isClockNow = (time: unknown, built: Built): boolean => isNow(Date.parse(`${built.box.days.today}T${String(time)}+09:00`), built);

const rowsOf = (world: World, day: Day, built: Built, who: Who): Row[] => world.rows[day]
  .filter(row => (who === 'copy' ? row.instanceId === built.cast.copies?.copy : row.taskId === own(built) && row.isDuplicate !== true));
const rowOf = (world: World, day: Day, instanceId: unknown): Row | undefined => world.rows[day].find(row => row.instanceId === instanceId);
const isTimed = (world: World, instanceId: unknown): boolean => world.timers.some(timer => timer.instanceId === instanceId);
const dayOf = (date: unknown, { box }: Built): Day => DAY_NAMES.find(day => box.days[day] === date)!;

/** Which task and day the answer is about. */
const names = (answer: Json, built: Built, date: unknown): Array<string | false> => differs('the answer', answer, { taskId: own(built), date });

/** `own idle, copy done`: what some rows are of the state's tasks, the bystander left out. */
function castRows(built: Built, rows: Row[]): string {
  const { tasks, copies = {} } = built.cast;
  const nameOf = ({ instanceId, taskId }: Row): string | undefined => [...Object.entries(copies), ...Object.entries(tasks)].find(([, id]) => id === instanceId || id === taskId)?.[0];
  const found = rows.map(row => [nameOf(row), row.state]).filter(([name]) => name !== undefined && name !== 'other');
  // Two rows of one name are told apart the way the facts are.
  const seen = new Map<string, number>();
  return found.map(([name, state]) => {
    const n = (seen.get(name!) ?? 0) + 1;
    seen.set(name!, n);
    return `${name}${n > 1 ? ` #${n}` : ''} ${state}`;
  }).sort().join(', ');
}

const shows = (built: Built, day: Day, rows: Row[], what: string): string | false =>
  unless(castRows(built, rows) === (built.shows[day] ?? ''), `the list of ${day}${what} has [${castRows(built, rows)}], not [${built.shows[day] ?? ''}]`);

/** `tco list` with no day is of today. The rows of each day, asked for by its date, are the ones the state has to show. */
export const listed: Claims = (answer, _after, built) => [
  ...differs('the answer', answer, { date: built.box.days.today }),
  unless(isSame(answer.tasks, built.world.rows.today), 'the answer has other rows than the list of today'),
  ...DAY_NAMES.map(day => shows(built, day, built.world.rows[day], '')), ...built.world.disagreements,
];

/** `tco log` with no day is of today, and has the runs of the log's files. */
export const logged: Claims = (answer, _after, built) => {
  const ids = (runs: Json[]): unknown[] => runs.map(({ instanceId }) => instanceId).sort();
  return [
    ...differs('the answer', answer, { date: built.box.days.today }),
    unless(isSame(ids(answer.executions as Json[]), ids(built.world.runs.today)), 'the answer has other runs than the log of today'),
  ];
};

/** `tco today` has the rows of today by goal and project, and every timer. */
export const overview: Claims = ({ date, groups, taskCount, runningTasks }, _after, built) => {
  const rows = (groups as Array<{ projects: Array<{ tasks: Row[] }> }>).flatMap(({ projects }) => projects.flatMap(({ tasks }) => tasks));
  const ids = (list: Json[]): unknown[] => list.map(({ instanceId }) => instanceId).sort();
  return [
    unless(date === built.box.days.today, 'the answer has another date'),
    shows(built, 'today', rows, ' in today'),
    unless(taskCount === built.world.rows.today.length && isSame(ids(rows), ids(built.world.rows.today)), 'today and list differ on the rows'),
    unless(isSame(ids(runningTasks as Json[]), ids(built.world.timers)), 'today does not have the timers'),
  ];
};

/** The timer runs from now, or, when one was there, from when it did. */
export const started = (who: Who): Claims => (answer, after, built) => {
  const was = built.world.facts.get(`timer ${who}`);
  const timer = after.facts.get(`timer ${who}`);
  const from = Date.parse(String(timer?.startTime));
  return [
    ...names(answer, built, was?.date ?? built.box.days.today),
    ...differs('the answer', answer, { alreadyRunning: was !== undefined, startTime: clockOf(from) }),
    ...differs('the timer', timer, was ?? { taskId: own(built), date: built.box.days.today, instanceId: answer.instanceId, slotKey: slotAt(nowOf(built)) }),
    unless(was !== undefined || isNow(from, built), 'the timer does not run from now'),
    ...differs('the started row', rowOf(after, dayOf(answer.date, built), answer.instanceId), { state: 'running', startTime: answer.startTime }),
  ];
};

export const REVIEW = { executionComment: '終えて一言', focusLevel: 4, energyLevel: 2 };

/** The run is the timer's, up to now. */
export const stopped = (who: Who): Claims => (answer, after, built) => {
  const timer = built.world.facts.get(`timer ${who}`)!;
  const from = Date.parse(String(timer.startTime));
  const day = dayOf(timer.date, built);
  const { instanceId, slotKey, taskPath } = timer;
  const run = after.facts.get(`run ${day} ${who}`);
  // The name it is shown by, or, once the note is not where the timer has it, the name it had (LEV-517).
  const isThere = [...built.world.facts].some(([key, { path }]) => key.startsWith('note ') && path === taskPath);
  const title = isThere ? rowOf(built.world, day, instanceId)?.title : timer.taskTitle;
  return [
    ...names(answer, built, timer.date),
    ...differs('the run in the log', run, { taskId: own(built), instanceId, taskPath, taskTitle: title, slotKey, startTime: clockOf(from), ...REVIEW }),
    unless(isClockNow(run?.stopTime, built), 'the run does not end now'),
    unless(isNow(from + Number(run?.durationSec) * 1000 + 1000, built), 'the run is not as long as the timer ran'),
    ...differs('the answer', answer, { instanceId, startTime: run?.startTime, stopTime: run?.stopTime, durationSec: run?.durationSec, ...REVIEW }),
    unless(rowOf(after, day, instanceId)?.state === 'done', 'the stopped row is not done'),
    unless(!isTimed(after, instanceId), 'the timer is still there'),
  ];
};

export const COMMENT = 'やりながら一言';
export const commented = (who: Who): Claims => (answer, after, built) => {
  const { date, instanceId } = built.world.facts.get(`timer ${who}`)!;
  const comments = after.facts.get(`row ${dayOf(date, built)} ${who}`)?.comments as string[] | undefined;
  const kept = [...after.facts].filter(([key]) => key.startsWith(`comment ${dayOf(date, built)} ${who} `)).at(-1)?.[1];
  return [
    ...names(answer, built, date),
    ...differs('the comment in the file', kept, { instanceId, text: COMMENT }),
    unless(isNow(Number(kept?.at), built), 'the comment is not of now'),
    unless(comments?.at(-1) === COMMENT, 'the row does not have the comment'),
  ];
};

/** The task's last run of the day, or the duplicate's, has the review; the rest of it is as it was. */
export const reviewed = (who: Who, day: Day): Claims => (answer, after, built) => {
  const runs = built.world.runs[day].filter(run => (who === 'copy' ? run.instanceId === built.cast.copies!.copy : run.taskId === own(built)));
  const { instanceId } = runs.sort((a, b) => a.stopTime.localeCompare(b.stopTime)).at(-1)!;
  return [
    ...names(answer, built, built.box.days[day]),
    ...differs('the answer', answer, { instanceId, ...REVIEW }),
    ...differs('the reviewed row', rowOf(after, day, instanceId), REVIEW),
    ...differs('the run in the log', after.runs[day].find(run => run.instanceId === instanceId), REVIEW),
  ];
};

/** Each row that ran or runs is to do again: of that day, or of the timer's when the command names none. */
export const wasReset = (who: Who, named?: Day): Claims => (answer, after, built) => {
  const day = named ?? dayOf(built.world.facts.get(`timer ${who}`)?.date, built);
  const ran = rowsOf(built.world, day, built, who).filter(({ state }) => state !== 'idle').map(({ instanceId, state }) => ({ instanceId, was: state }));
  return [
    ...names(answer, built, built.box.days[day]),
    ...differs('the answer', answer, { was: ran[0]?.was ?? 'idle', resetInstances: ran }),
    ...ran.flatMap(({ instanceId }) => [
      unless(!isTimed(after, instanceId), 'the timer is still there'),
      unless(!after.runs[day].some(run => run.instanceId === instanceId), 'the run is still in the log'),
    ]),
    unless(ran.length === 0 || rowsOf(after, day, built, who).some(({ state }) => state === 'idle'), 'no row is idle again'),
  ];
};

/** The duplicate is where the row it is made of was, at the same time: the row to do, or else the one that runs or ran. */
export const duplicated = (day: Day): Claims => (answer, after, built) => {
  const rows = rowsOf(built.world, day, built, 'own');
  const { slotKey, scheduledTime } = ['idle', 'running', 'done'].flatMap(state => rows.filter(row => row.state === state))[0];
  return [
    ...names(answer, built, built.box.days[day]),
    ...differs('the answer', answer, { slotKey, scheduledTime: scheduledTime ?? null }),
    ...differs('the duplicate', rowOf(after, day, answer.instanceId), { taskId: own(built), state: 'idle', isDuplicate: true, slotKey, scheduledTime }),
    unless(after.facts.has(`place ${day} new copy of own ${slotKey}`), 'the duplicate has no place in the order'),
  ];
};

export const moved = (to: Day, from: Day): Claims => (answer, after, built) => [
  ...differs('the answer', answer, { taskId: own(built), movedDate: { from: built.box.days[from], to: built.box.days[to] } }),
  unless(rowsOf(after, to, built, 'own').length === 1, `${to} does not have the row once`),
  unless(rowsOf(after, from, built, 'own').every(({ state }) => state !== 'idle'), `${from} still has the row to do`),
  // board.ts has the row to do for any timer of the task, its duplicate's too.
  unless(!after.boards[from].includes(`idle ${own(built)}`) || after.rows[from].some(row => row.taskId === own(built) && row.state === 'running'), `the board of ${from} still has the row to do`),
  // Its duplicates to do go along (docs/commands.md, tco move).
  ...built.world.rows[from].filter(row => row.taskId === own(built) && row.isDuplicate === true && row.state === 'idle')
    .map(row => unless(rowOf(after, to, row.instanceId) !== undefined, `${to} does not have the duplicate`)),
];

const copiesDone = (world: World, day: Day, built: Built): string[] =>
  world.rows[day].filter(row => row.taskId === own(built) && row.isDuplicate === true && row.state === 'done').map(onBoard);
export const deleted = (day: Day): Claims => (answer, after, built) => [
  ...names(answer, built, built.box.days[day]),
  unless(rowsOf(after, day, built, 'own').length === 0, 'the row is still on the list'),
  unless(isSame(after.boards[day].filter(row => /^(?:idle|done) /u.test(row) && row.endsWith(` ${own(built)}`)), copiesDone(after, day, built)), 'the row is still on the board'),
  unless(day !== 'today' || (after.shown?.instances ?? []).every(row => row.isDuplicate === true), 'show still has the row'),
];

/** The note is in the trash as it was. */
export const trashed: Claims = (answer, after, built) => {
  const { path, ...note } = built.world.facts.get('note own')!;
  return [
    ...differs('the answer', answer, { taskId: own(built) }),
    unless(after.shown === null, 'show still finds the task'),
    ...differs(`the trash of ${String(path)}`, after.facts.get('trash own'), note),
  ];
};

/** Every mark that hid the task is lifted, and its row is back. */
export const restored: Claims = (answer, after, built) => {
  const isOn = (world: World, kind: string): boolean => [...world.facts].some(([key, { isOn: on }]) => key.startsWith(`mark today ${kind} own`) && on === true);
  const wasHidden = isOn(built.world, 'deleted') || isOn(built.world, 'hidden');
  const counts = answer.restored as { deletedInstances: number; hiddenRoutines: number };
  return [
    ...names(answer, built, built.box.days.today),
    unless((counts.deletedInstances > 0) === isOn(built.world, 'deleted'), `the answer restores ${counts.deletedInstances} deleted rows`),
    unless((counts.hiddenRoutines > 0) === isOn(built.world, 'hidden'), `the answer restores ${counts.hiddenRoutines} hidden routines`),
    unless(!isOn(after, 'deleted') && !isOn(after, 'hidden'), 'a mark still hides the row'),
    unless(!wasHidden || rowsOf(after, 'today', built, 'own').length > 0, 'the row is not back'),
  ];
};

/** Its row of today is in that slot, by the list and by the day's own note of it. */
export const inSlot = (slotKey: string): Claims => (answer, after, built) => [
  ...differs('the answer', answer, { taskId: own(built), movedSlot: { date: built.box.days.today, slot: slotKey } }),
  unless(rowsOf(after, 'today', built, 'own').every(row => row.slotKey === slotKey), 'the row is in another slot'),
];

/** `tco show` has the task with these fields. */
export const showing = (wanted: Json): Claims => (answer, after, built) => [
  ...differs('the answer', answer, { taskId: own(built) }), ...differs('show', after.shown ?? undefined, wanted),
];
