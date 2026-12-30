import { LOG } from './box';
import {
  COMMENT, REVIEW, addedTask, aiLogged, commented, context, diagnosed, deleted, duplicated, listed, logged, moved, overview, restored, reviewed, inSlot, showing, started, stopped, trashed, wasReset, type Day, type Who,
} from './claims';
import type { Built, Claims, Command, Pattern } from './judge';

/** The name every state gives its task. */
export const NAME = '朝の作業';

const own = ({ cast }: Built): string => cast.tasks.own;
const running = (): string => 'running';
const instance = (who: Who, { cast }: Built): string[] => who === 'copy' ? ['--instance', cast.copies!.copy] : [];
const on = (day: Day, { box }: Built): string[] => day === 'today' ? [] : ['--date', box.days[day]];
/** Several fields of one fact. */
const fields = (fact: string, ...names: string[]): Pattern[] => names.map((name): Pattern => `~${fact} ${name}`);

const read = (...args: string[]): Command => ({ args: () => args, reads: true });

const REVIEW_ARGS = ['--comment', REVIEW.executionComment, '--focus', '4', '--energy', '2'];
const REVIEW_FIELDS = Object.keys(REVIEW);
/** The lines of the state's project, where a comment is copied to. */
const PROJECT = 'line Project - 発表準備';

/** A row of another day comes to today as it starts. */
const comesFrom = (day: Day, who: Who): Pattern[] => day === 'today' ? [] : [`-row ${day} ${who}`, `+row today ${who}`, `~note ${who} target_date`];

const start = (who: Who, day: Day = 'today', selector = own): Command => ({
  args: built => ['start', selector(built), ...instance(who, built), ...on(day, built)],
  may: [`+timer ${who}`, ...fields(`row today ${who}`, 'state', 'startTime', 'slotKey'), ...comesFrom(day, who)],
  claims: started(who),
});

const stop = (who: Who, day: Day = 'today', selector = own): Command => ({
  args: built => ['stop', selector(built), ...instance(who, built), ...on(day, built), ...REVIEW_ARGS],
  may: [...fields(`row ${day} ${who}`, 'state', 'stopTime', 'durationSec', ...REVIEW_FIELDS), `+run ${day} ${who}`, `+log ${day} upsert ${who}`, `-timer ${who}`,
    `+${PROJECT} - ✓ ${REVIEW.executionComment}`],
  again: selector === own ? 'conflict' : 'not_found',
  claims: stopped(who),
});

const comment = (who: Who, day: Day = 'today'): Command => ({
  args: built => ['comment', own(built), COMMENT, ...instance(who, built), ...on(day, built)],
  may: [`~row ${day} ${who} comments`, `+comment ${day} ${who}`, `+${PROJECT} - <now> ${COMMENT}`],
  adds: /./u,
  makes: ['id'],
  claims: commented(who),
});

const review = (who: Who, day: Day = 'today'): Command => ({
  args: built => ['review', own(built), ...instance(who, built), ...on(day, built), ...REVIEW_ARGS],
  // The line of the run's own comment in the project's note is the one that is replaced.
  may: [...fields(`row ${day} ${who}`, ...REVIEW_FIELDS), ...fields(`run ${day} ${who}`, ...REVIEW_FIELDS, 'isCompleted'), `+log ${day} upsert ${who}`,
    `+${PROJECT} - ✓ ${REVIEW.executionComment}`, `-${PROJECT} - ✓ 前の一言`],
  // The log is only ever added to: the same review again is one more line of the same run.
  adds: /^\+log /u,
  claims: reviewed(who, day),
});

const reset = (who: Who, day: Day = 'today', selector = own): Command => ({
  args: built => ['reset', selector(built), ...instance(who, built), ...on(day, built)],
  may: [...fields(`row ${day} ${who}`, 'state', 'startTime', 'stopTime', 'durationSec', 'slotKey', ...REVIEW_FIELDS), `-run ${day} ${who}`, `+log ${day} delete ${who}`, `-timer ${who}`],
  again: selector === own ? 'ok' : 'not_found',
  claims: wasReset(who, selector === own ? day : undefined),
});

const duplicate = (day: Day = 'today'): Command => ({
  args: built => ['duplicate', own(built), ...on(day, built)],
  may: [`+row ${day} new copy of own`, `+mark ${day} duplicate new copy of own`, `+place ${day} new copy of own`, `+place ${day} own`],
  adds: /./u,
  makes: ['instanceId'],
  claims: duplicated(day),
});

const moveTo = (to: Day, from: Day = 'today', selector = own): Command => ({
  args: built => ['move', selector(built), '--date', built.box.days[to], ...from === 'today' ? [] : ['--from', built.box.days[from]]],
  may: [`-row ${from} own`, `+row ${to} own`, '~note own target_date'],
  claims: moved(to, from),
});
/** The slot the commands move a row to. */
const EVENING = '16:00-0:00';
const toSlot = (selector = own): Command => ({
  args: built => ['move', selector(built), '--slot', EVENING],
  may: ['~row today own slotKey', '+slot today own'],
  claims: inSlot(EVENING),
});

const remove = (day: Day = 'today', selector = own): Command => ({
  args: built => ['delete', selector(built), ...on(day, built)],
  // One mark for tco's row, and one for the board's (#109).
  may: [`-row ${day} own`, `+mark ${day} deleted own`, `+mark ${day} deleted own #2`],
  claims: deleted(day),
});

/** The rows of a task and its duplicates, on the three days. */
const everyRow = (field: string): Pattern[] => ['yesterday', 'today', 'tomorrow'].flatMap((day): Pattern[] => [`~row ${day} own ${field}`, `~row ${day} copy ${field}`]);
const edit = (option: string, field: string, value: string | number): Command => ({
  args: built => ['edit', own(built), option, String(value)],
  may: [`~note own ${field}`, ...everyRow(field)],
  claims: (answer, after, built) => [
    ...showing({ [field]: value }, { action: 'edit', filePath: built.world.shown?.filePath, changed: [field] })(answer, after, built),
    (answer.after as Record<string, unknown>)?.[field] !== value && `edit answers another ${field}`,
  ],
});

const ai = (args: string[], may: Pattern[], claims: Claims): Command => ({
  args: built => ['ai', args[0], own(built), ...args.slice(1)], may, claims,
});
const linkedTo = (title?: string): Claims => (answer, after, built) => {
  const linked = title ? { enabled: true, taskTitle: title, matchType: 'exact' } : null;
  const changed = !!title || built.world.facts.get('note own')?.obsidian_sync !== undefined;
  return [
    ...showing({}, { action: title ? 'ai-link' : 'ai-unlink', linked, changed, matchedHumanTasks: [] })(answer, after, built),
    JSON.stringify((after.shown?.ai as { linked: unknown })?.linked) !== JSON.stringify(linked) && 'show has another link',
  ];
};

/** Every command of the table, by the name of its column. */
export const COMMANDS = {
  'list': { ...read('list'), claims: listed },
  'today': { ...read('today'), claims: overview },
  'show': { args: built => ['show', own(built)], reads: true },
  'show running': read('show', 'running'),
  'log': { ...read('log'), claims: logged },
  'context': { args: built => ['context', own(built)], reads: true, claims: context },
  'doctor': { ...read('doctor'), claims: diagnosed },
  'ai logs': { args: built => ['ai', 'logs', '--task', own(built)], reads: true, claims: aiLogged },

  'start': start('own'),
  'start copy': start('copy'),
  'start yesterday': start('own', 'yesterday'),
  'stop': stop('own'),
  'stop copy': stop('copy'),
  'stop yesterday': stop('own', 'yesterday'),
  'stop running': stop('own', 'today', running),
  'stop running, the duplicate': { ...stop('copy', 'today', running), args: () => ['stop', 'running', ...REVIEW_ARGS] },
  'comment': comment('own'),
  'comment copy': comment('copy'),
  'comment yesterday': comment('own', 'yesterday'),
  'review': review('own'),
  'review copy': review('copy'),
  'reset': reset('own'),
  'reset copy': reset('copy'),
  'reset yesterday': reset('own', 'yesterday'),
  'reset running': reset('own', 'today', running),
  'reset running, the duplicate': { ...reset('copy', 'today', running), args: () => ['reset', 'running'] },
  'duplicate': duplicate(),
  'move to tomorrow': moveTo('tomorrow'),
  'move to tomorrow --slot': {
    args: built => [...moveTo('tomorrow').args(built), '--slot', EVENING],
    may: [...moveTo('tomorrow').may!, '+slot tomorrow own'],
    claims: moved('tomorrow', 'today', EVENING),
  },
  'move yesterday to today': moveTo('today', 'yesterday'),
  'move --slot': toSlot(),
  'move running --slot': toSlot(running),
  'move running to tomorrow': moveTo('tomorrow', 'today', running),
  'move running to yesterday': moveTo('yesterday', 'today', running),
  'delete': remove(),
  'delete yesterday': remove('yesterday'),
  'delete running': remove('today', running),
  'delete --permanent': {
    args: built => ['delete', own(built), '--permanent'],
    may: ['-row yesterday own', '-row today own', '-row today copy', '-row tomorrow own', '-note own', '+trash own', '+mark today deleted own'],
    again: 'not_found',
    claims: trashed,
  },
  'restore': {
    args: built => ['restore', own(built)],
    may: ['+row today own', '~mark today deleted own isOn', '~mark today deleted own #2 isOn', '~mark today hidden own isOn'],
    claims: restored,
  },
  'edit --title': edit('--title', 'title', '新しい題'),
  'edit --estimate': edit('--estimate', 'estimatedMinutes', 45),
  'remind': {
    args: built => ['remind', own(built), '--time', '16:30'],
    may: ['~note own reminder_time'],
    claims: (answer, after, built) => showing({ reminderTime: '16:30' }, {
      action: 'set_reminder', reminderTime: '16:30', filePath: built.world.shown?.filePath,
    })(answer, after, built),
  },
  'routinize': {
    args: built => ['routinize', own(built), '--type', 'daily'],
    may: [...fields('note own', 'isRoutine', 'routine_type', 'routine_interval', 'routine_enabled', 'routine_start', 'target_date'), '+row yesterday own', '+row today own', '+row tomorrow own'],
    claims: (answer, after, built) => [
      ...showing({ isRoutine: true }, { action: 'routinize', routineType: 'daily', interval: 1, filePath: built.world.shown?.filePath })(answer, after, built),
      (after.shown?.routine as { type?: string } | null)?.type !== 'daily' && 'show has no daily routine',
      !after.rows.tomorrow.some(row => row.taskId === own(built)) && 'tomorrow does not have the routine',
    ],
  },
  'add the same name': {
    args: ({ world }) => ['add', String(world.shown?.name ?? NAME)],
    may: ['+row today new task', '+note new task', '~order today rows'],
    adds: /./u,
    makes: ['taskId'],
    claims: (answer, after, built) => addedTask(String(built.world.shown?.name ?? NAME))(answer, after, built),
  },
  'add --source': { args: () => ['add', '取り込み', '--source', 'gcal', '--source-id', 'event-1'], claims: (answer, after, built) => [
    ...showing({})(answer, after, built), answer.alreadyExists !== true && 'the answer does not say it is there already',
  ] },
  'ai schedule': ai(['schedule', '--at', '23:30'], ['~note own scheduled_time', '~row today own scheduledTime', '~row today own slotKey'], (answer, after, built) =>
    showing({ scheduledTime: '23:30', shownOnDate: true }, {
      action: 'ai-schedule', scheduledTime: '23:30', date: built.box.days.today, changed: true,
    })(answer, after, built)),
  'ai link': ai(['link', '--to', '朝会'], ['~note own obsidian_sync'], linkedTo('朝会')),
  'ai unlink': ai(['unlink'], ['~note own obsidian_sync'], linkedTo()),
  'start --timer-only': { ...start('own'), args: built => ['start', own(built), '--timer-only'] },
} satisfies Record<string, Command>;

export type CommandName = keyof typeof COMMANDS;

/** The month a broken state file is of, for the state that has one: no day of the table is in it. */
export const FAR_STATE = `${LOG}/2026-01-state.json`;
