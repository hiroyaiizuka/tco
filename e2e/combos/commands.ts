import { LOG, type Json } from './box';
import type { Built, Claims, Command } from './judge';
import { DAY_NAMES, type Row, type Run, type World } from './world';

/** The name every state gives its task. */
export const NAME = '朝の作業';

type Day = (typeof DAY_NAMES)[number];

/** The row a command is about: the task's own, or the duplicate the state calls `copy`. */
type Who = 'own' | 'copy';

const own = ({ cast }: Built): string => cast.tasks.own;
const copy = ({ cast }: Built): string => cast.copies!.copy;
const instance = (who: Who, built: Built): string[] => who === 'copy' ? ['--instance', copy(built)] : [];
const on = (day: Day, { box }: Built): string[] => day === 'today' ? [] : ['--date', box.days[day]];
const dayOf = (date: unknown, { box }: Built): Day => DAY_NAMES.find(day => box.days[day] === date) ?? 'today';

const rowOf = (world: World, day: Day, instanceId: unknown): Row | undefined => world.rows[day].find(row => row.instanceId === instanceId);
const runOf = (world: World, day: Day, instanceId: unknown): Run | undefined => world.runs[day].find(run => run.instanceId === instanceId);
const timed = (world: World, instanceId: unknown): boolean => world.timers.some(timer => timer.instanceId === instanceId);
/** The task's own rows of a day (no duplicate), in one state or in any. */
const ownRows = (world: World, day: Day, built: Built, state?: string): Row[] => world.rows[day]
  .filter(row => row.taskId === own(built) && row.isDuplicate !== true && (state === undefined || row.state === state));

const unless = (held: boolean, text: string): string | false => !held && text;
/** The fields of `wanted` a row or a run has another value for. */
const differs = (what: string, found: Json | undefined, wanted: Json): Array<string | false> => found === undefined
  ? [`${what} is not there`]
  : Object.entries(wanted).map(([key, value]) => unless(JSON.stringify(found[key]) === JSON.stringify(value), `${what} has another ${key} than the answer`));

const read = (...args: string[]): Command => ({ args: () => args, reads: true });

/** `own idle, copy done`: what the list has of the state's tasks, the bystander left out. */
const castRows = (built: Built, day: Day): string => [...built.world.facts]
  .filter(([key]) => key.startsWith(`row ${day} `))
  .map(([key, value]) => [key.replace(`row ${day} `, ''), (JSON.parse(value.slice(0, value.lastIndexOf(' ['))) as Row).state])
  .filter(([who]) => who !== 'other' && !who.startsWith('tc-task-'))
  .map(words => words.join(' ')).sort().join(', ');

const asTheStateSays: Claims = (_answer, _after, built) => DAY_NAMES
  .map(day => unless(castRows(built, day) === (built.shows[day] ?? ''), `the list of ${day} has [${castRows(built, day)}], not [${built.shows[day] ?? ''}]`))
  .concat(built.world.disagreements);

const started: Claims = ({ date, instanceId, startTime }, after, built) => [
  ...differs('the started row', rowOf(after, dayOf(date, built), instanceId), { state: 'running', startTime }),
  unless(timed(after, instanceId), 'no timer is for the started row'),
];

const start = (who: Who, day: Day = 'today', selector = own): Command => ({
  args: built => ['start', selector(built), ...instance(who, built), ...on(day, built)],
  may: [`row today ${who}`, `+timer ${who}`, ...day === 'today' ? [] : [`-row ${day} ${who}`, `note ${who}`]],
  claims: started,
});

const REVIEW = { executionComment: '終えて一言', focusLevel: 4, energyLevel: 2 };
const REVIEW_ARGS = ['--comment', REVIEW.executionComment, '--focus', '4', '--energy', '2'];

const stopped: Claims = ({ date, instanceId, startTime, stopTime, durationSec }, after, built) => [
  ...differs('the stopped row', rowOf(after, dayOf(date, built), instanceId), { state: 'done', startTime, stopTime, durationSec, ...REVIEW }),
  ...differs('the run in the log', runOf(after, dayOf(date, built), instanceId), { startTime, stopTime, durationSec, ...REVIEW }),
  unless(!timed(after, instanceId), 'the timer is still there'),
];

const stop = (who: Who, day: Day = 'today', selector = own): Command => ({
  args: built => ['stop', selector(built), ...instance(who, built), ...on(day, built), ...REVIEW_ARGS],
  may: [`row ${day} ${who}`, `+run ${day} ${who}`, `-timer ${who}`, '+line Project - 発表準備'],
  claims: stopped,
});

const COMMENT = 'やりながら一言';
const comment = (who: Who, day: Day = 'today'): Command => ({
  args: built => ['comment', own(built), COMMENT, ...instance(who, built), ...on(day, built)],
  may: [`row ${day} ${who}`, `+comment ${day} ${who}`, '+line Project - 発表準備'],
  adds: true,
  claims: ({ date, instanceId }, after, built) => [
    unless((rowOf(after, dayOf(date, built), instanceId)?.comments as Json[] | undefined ?? []).some(({ text }) => text === COMMENT), 'the row does not have the comment'),
  ],
});

const review = (who: Who, day: Day = 'today'): Command => ({
  args: built => ['review', own(built), ...instance(who, built), ...on(day, built), ...REVIEW_ARGS],
  // The line of the run's own comment in the project's note is the one that is replaced.
  may: [`row ${day} ${who}`, `run ${day} ${who}`, '+line Project - 発表準備', '-line Project - 発表準備 - ✓ 前の一言'],
  claims: ({ date, instanceId }, after, built) => [
    ...differs('the reviewed row', rowOf(after, dayOf(date, built), instanceId), REVIEW),
    ...differs('the run in the log', runOf(after, dayOf(date, built), instanceId), REVIEW),
  ],
});

const reset = (who: Who, day: Day = 'today', selector = own): Command => ({
  args: built => ['reset', selector(built), ...instance(who, built), ...on(day, built)],
  may: [`row ${day} ${who}`, `-run ${day} ${who}`, `-timer ${who}`],
  claims: ({ date, instanceId, resetInstances }, after, built) => {
    const done = resetInstances as Array<{ instanceId: string }>;
    return [
      ...done.flatMap(each => [
        unless(!timed(after, each.instanceId), 'the timer is still there'),
        unless(!runOf(after, dayOf(date, built), each.instanceId), 'the run is still in the log'),
      ]),
      unless(done.length === 0 || after.rows[dayOf(date, built)].some(row => row.taskId === own(built) && row.state === 'idle'), 'no row is idle again'),
      // A day the task is not on has no row to name.
      unless(done.length > 0 || instanceId === null || rowOf(after, dayOf(date, built), instanceId)?.state === 'idle', 'the answer is idle, the row is not'),
    ];
  },
});

const duplicate = (day: Day = 'today'): Command => ({
  args: built => ['duplicate', own(built), ...on(day, built)],
  may: [`+row ${day} new copy of own`, `+mark ${day} duplicate new copy of own`],
  adds: true,
  claims: ({ date, instanceId, slotKey }, after, built) =>
    differs('the duplicate', rowOf(after, dayOf(date, built), instanceId), { state: 'idle', isDuplicate: true, slotKey }),
});

const moveTo = (to: Day, from: Day = 'today'): Command => ({
  args: built => ['move', own(built), '--date', built.box.days[to], ...from === 'today' ? [] : ['--from', built.box.days[from]]],
  may: [`-row ${from} own`, `+row ${to} own`, 'note own'],
  claims: (_answer, after, built) => [
    unless(ownRows(after, to, built).length === 1, `${to} does not have the row once`),
    unless(ownRows(after, from, built, 'idle').length === 0, `${from} still has the row to do`),
    // Its duplicates to do go along (docs/commands.md, tco move).
    ...built.world.rows[from].filter(row => row.taskId === own(built) && row.isDuplicate === true && row.state === 'idle')
      .map(row => unless(rowOf(after, to, row.instanceId) !== undefined, `${to} does not have the duplicate`)),
  ],
});

const deleted = (day: Day): Claims => (_answer, after, built) => [
  unless(ownRows(after, day, built).length === 0, 'the row is still on the list'),
  unless(ownRows(built.world, day, built).every(after.isOffBoard[day]), 'the row is still on the board'),
  unless(day !== 'today' || (after.shown?.instances ?? []).every(row => row.isDuplicate === true), 'show still has the row'),
];
const remove = (day: Day = 'today', selector = own): Command => ({
  args: built => ['delete', selector(built), ...on(day, built)],
  may: [`-row ${day} own`, `mark ${day} deleted own`],
  claims: deleted(day),
});

const edit = (args: string[], field: string, value: unknown): Command => ({
  args: built => ['edit', own(built), ...args],
  may: ['note own', 'row yesterday', 'row today', 'row tomorrow'].map(fact => fact.startsWith('row') ? `${fact} own` : fact)
    .concat(['row yesterday copy', 'row today copy', 'row tomorrow copy']),
  claims: (_answer, after) => [unless(after.shown?.[field] === value, `show has another ${field}`)],
});

const ai = (args: (built: Built) => string[], may: string[], claims: Claims): Command => ({
  args: built => ['ai', args(built)[0], own(built), ...args(built).slice(1)], may, claims,
});
const linked = (after: World): string | undefined => (after.shown?.ai as { linked: { taskTitle: string } | null } | null)?.linked?.taskTitle;

const running = (): string => 'running';

/** Every command of the table, by the name of its column. */
export const COMMANDS = {
  'list': { ...read('list'), claims: asTheStateSays },
  'today': read('today'),
  'show': { args: built => ['show', own(built)], reads: true },
  'log': read('log'),
  'context': { args: built => ['context', own(built)], reads: true },
  'doctor': read('doctor'),
  'ai logs': { args: built => ['ai', 'logs', '--task', own(built)], reads: true },

  'start': start('own'),
  'start copy': start('copy'),
  'start yesterday': start('own', 'yesterday'),
  'stop': stop('own'),
  'stop copy': stop('copy'),
  'stop yesterday': stop('own', 'yesterday'),
  'stop running': stop('own', 'today', running),
  'stop running, the duplicate': { ...stop('copy'), args: () => ['stop', 'running', ...REVIEW_ARGS] },
  'comment': comment('own'),
  'comment copy': comment('copy'),
  'comment yesterday': comment('own', 'yesterday'),
  'review': review('own'),
  'review copy': review('copy'),
  'reset': reset('own'),
  'reset copy': reset('copy'),
  'reset yesterday': reset('own', 'yesterday'),
  'reset running': reset('own', 'today', running),
  'reset running, the duplicate': { ...reset('copy'), args: () => ['reset', 'running'] },
  'duplicate': duplicate(),
  'move to tomorrow': moveTo('tomorrow'),
  'move yesterday to today': moveTo('today', 'yesterday'),
  'move --slot': {
    args: built => ['move', own(built), '--slot', '16:00-0:00'],
    may: ['row today own'],
    claims: (_answer, after, built) => [unless(ownRows(after, 'today', built).every(row => row.slotKey === '16:00-0:00'), 'the row is in another slot')],
  },
  'delete': remove(),
  'delete yesterday': remove('yesterday'),
  'delete running': remove('today', running),
  'delete --permanent': {
    args: built => ['delete', own(built), '--permanent'],
    may: ['-row yesterday own', '-row today own', '-row today copy', '-row tomorrow own', '-note own', '+trash', 'mark today deleted own', 'mark today duplicate copy'],
    claims: (_answer, after) => [
      unless(after.shown === null, 'show still finds the task'),
      unless([...after.facts.keys()].some(key => key.startsWith('trash ')), 'the note is not in .trash'),
    ],
  },
  'restore': {
    args: built => ['restore', own(built)],
    may: ['+row today own', '~mark today deleted own', '~mark today hidden own'],
    claims: ({ restored }, after, built) => [
      unless(Object.values(restored as Record<string, number>).every(count => count === 0) || ownRows(after, 'today', built).length > 0, 'the row is not back'),
    ],
  },
  'edit --title': edit(['--title', '新しい題'], 'title', '新しい題'),
  'edit --estimate': edit(['--estimate', '45'], 'estimatedMinutes', 45),
  'remind': {
    args: built => ['remind', own(built), '--time', '16:30'],
    may: ['note own'],
    claims: (_answer, after) => [unless(after.shown?.reminderTime === '16:30', 'show has another reminder')],
  },
  'routinize': {
    args: built => ['routinize', own(built), '--type', 'daily'],
    may: ['note own', '+row yesterday own', '+row today own', '+row tomorrow own', '~row today own'],
    claims: (_answer, after) => [
      unless(after.shown?.isRoutine === true && (after.shown.routine as Json).type === 'daily', 'show has no daily routine'),
      unless(after.rows.tomorrow.some(row => row.taskId === after.shown?.taskId), 'tomorrow does not have the routine'),
    ],
  },
  'add the same name': {
    args: ({ world }) => ['add', String(world.shown?.name ?? NAME)],
    may: ['+row today new task', '+note new task', '~order today'],
    adds: true,
    claims: ({ taskId }, after) => [unless(after.rows.today.filter(row => row.taskId === taskId && row.state === 'idle').length === 1, 'the new task is not on the list once')],
  },
  'add --source': {
    args: () => ['add', '取り込み', '--source', 'gcal', '--source-id', 'event-1'],
    may: [],
    claims: ({ alreadyExists, taskId }, _after, built) => [unless(alreadyExists === true && taskId === own(built), 'the answer is not the task that has the mark')],
  },
  'ai schedule': ai(() => ['schedule', '--at', '23:30'], ['note own', 'row today own', '-row tomorrow own'],
    (_answer, after) => [unless(after.shown?.scheduledTime === '23:30' && after.shown.shownOnDate === true, 'show does not have it today at that time')]),
  'ai link': ai(() => ['link', '--to', '朝会'], ['note own'], (_answer, after) => [unless(linked(after) === '朝会', 'show has another link')]),
  'ai unlink': ai(() => ['unlink'], ['note own'], (_answer, after) => [unless(linked(after) === undefined, 'show still has the link')]),
  'start --timer-only': { ...start('own'), args: built => ['start', own(built), '--timer-only'] },
} satisfies Record<string, Command>;

export type CommandName = keyof typeof COMMANDS;

/** The month a broken state file is of, for the state that has one: no day of the table is in it. */
export const FAR_STATE = `${LOG}/2026-01-state.json`;
