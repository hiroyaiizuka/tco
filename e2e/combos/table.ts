import { COMMANDS, type CommandName } from './commands';
import type { Expected, Pattern, StillFails } from './judge';
import type { StateName } from './states';

type Cells = Partial<Record<CommandName, Expected | StillFails>>;

/** The command succeeds, and changes what the command changes; `may` is what it changes over that here. */
const ok = (...may: Pattern[]): Expected => ({ code: 'ok', may });
/** The command refuses with this `code` and writes nothing. */
const no = (code: string): Expected => ({ code, may: [] });
/** Today it comes to something else than `expected`, by a bug that has an issue: `breaks` is the whole list of what the check says. Exported to be here for the next bug while no combination has one. */
export const stillFails = (issue: string, expected: Expected, ...breaks: string[]): StillFails => ({ issue, expected, breaks });

const READS: Cells = { list: ok(), today: ok(), show: ok(), log: ok() };
/** No timer to stop or to comment on. */
const NOT_RUNNING: Cells = { stop: no('conflict'), comment: no('conflict') };
/** The day has no row of the task. */
const NOT_THERE: Cells = { ...NOT_RUNNING, start: no('conflict'), review: no('not_found'), duplicate: no('conflict') };
/** Deleting would leave the timer (#109). */
const KEEPS_THE_TIMER: Cells = { 'delete': no('conflict'), 'delete running': no('conflict'), 'delete --permanent': no('conflict') };
/** `running` names the duplicate's timer, and these commands change the task's own row (LEV-708). */
const NAMES_THE_COPY: Cells = { 'show running': ok(), 'delete running': no('conflict'), 'move running --slot': no('conflict'), 'move running to tomorrow': no('conflict') };
/** A timer of the day before is found by its day, and its row is there already: `running` names no row of today to move there (LEV-708). */
const NOT_TODAY: Cells = { 'stop': no('conflict'), 'comment': no('conflict'), 'reset': no('conflict'), 'move running to yesterday': no('conflict') };

/** What moves a duplicate that has not run along with its task (#110). */
const WITH_THE_COPY: Pattern[] = ['-row today copy', '+row tomorrow copy', '-mark today duplicate copy', '+mark tomorrow duplicate copy'];
/** The slot the row was moved to goes along with it. */
const WITH_ITS_SLOT: Pattern[] = ['-slot today own', '+slot tomorrow own'];
/** Once the task's own run is gone, the duplicate's is the only one left, and tco asks which one is meant (docs/commands.md, tco stop and tco reset). */
const LEAVES_THE_COPY: Expected = { ...ok(), again: 'ambiguous' };
/** A review with no duplicate named is of the last run, here the duplicate's. */
const RUN_OF_THE_COPY = COMMANDS['review copy'].may!;
/** `running` finds the timer of the evening before. */
const RUN_OF_YESTERDAY = COMMANDS['stop yesterday'].may!;

/** A run stays under the name it had, and the note is to do again (LEV-517). */
const RUN_BY_ITS_OLD_NAME: Pattern[] = ['~row today own title', '+row today own #2'];

export const TABLE: Record<StateName, Cells> = {
  'to do': {
    ...READS, ...NOT_RUNNING, 'context': ok(), 'doctor': ok(),
    'start': ok(), 'review': no('not_found'), 'reset': ok(), 'reset running': no('not_found'), 'duplicate': ok(),
    'move to tomorrow': ok(), 'move to tomorrow --slot': ok(), 'move --slot': ok(), 'delete': ok(), 'delete --permanent': ok(), 'restore': ok(),
    'edit --title': ok(), 'edit --estimate': ok(), 'remind': ok(), 'routinize': ok(), 'add the same name': ok(),
  },
  'started in Obsidian': {
    ...READS, ...KEEPS_THE_TIMER, 'context': ok(), 'doctor': ok(),
    'start': ok(), 'stop': ok(), 'stop running': ok(), 'comment': ok(), 'review': no('not_found'), 'reset': ok(), 'reset running': ok(), 'duplicate': ok(),
    // A running row is in the slot of its timer (LEV-751).
    'move to tomorrow': no('conflict'), 'move --slot': ok('~timer own slotKey'),
    'show running': ok(), 'move running to tomorrow': no('conflict'), 'move running to yesterday': no('conflict'), 'move running --slot': ok('~timer own slotKey'),
    'edit --title': ok(), 'edit --estimate': ok(), 'remind': ok(), 'routinize': ok(), 'add the same name': ok(),
  },
  'done in Obsidian': {
    ...READS, ...NOT_RUNNING,
    'start': no('conflict'), 'review': ok(), 'reset': ok(), 'duplicate': ok(), 'move to tomorrow': ok(),
    'delete': ok(), 'delete --permanent': ok(), 'edit --title': ok(), 'routinize': ok(), 'add the same name': ok(),
  },
  'started by tco': {
    ...READS, ...KEEPS_THE_TIMER,
    'start': ok(), 'stop': ok(), 'stop yesterday': no('conflict'), 'stop running': ok(), 'comment': ok(), 'reset': ok(), 'duplicate': ok(),
    'move to tomorrow': no('conflict'), 'move to tomorrow --slot': no('conflict'), 'edit --title': ok(), 'routinize': ok(),
  },
  'running beside another task': {
    ...READS,
    'stop': ok(), 'stop running': no('ambiguous'), 'comment': ok(), 'reset': ok(), 'reset running': no('ambiguous'),
    'delete': no('conflict'), 'delete running': no('ambiguous'),
  },
  'done by tco': {
    ...READS, ...NOT_RUNNING, 'context': ok(), 'doctor': ok(),
    'start': no('conflict'), 'review': ok(), 'reset': ok(), 'duplicate': ok(),
    'move to tomorrow': ok(), 'move to tomorrow --slot': ok(), 'move --slot': no('conflict'), 'delete': ok(), 'delete --permanent': ok(), 'restore': ok(),
    'edit --title': ok(), 'edit --estimate': ok(), 'remind': ok(), 'routinize': ok(), 'add the same name': ok(),
  },
  'in another slot': {
    ...READS,
    'start': ok(), 'duplicate': ok(), 'move to tomorrow': ok(...WITH_ITS_SLOT), 'move to tomorrow --slot': ok(...WITH_ITS_SLOT),
    'move --slot': ok('~slot today own slotKey', '~slot today own meta'), 'delete': ok(), 'restore': ok(),
  },
  'deleted from another slot': { ...READS, 'move to tomorrow': ok(...WITH_ITS_SLOT), 'restore': ok() },
  'moved to tomorrow': {
    ...READS, ...NOT_THERE,
    'reset': ok(), 'move to tomorrow': ok(), 'move yesterday to today': ok('-row tomorrow own'), 'delete': ok(), 'edit --title': ok(),
  },

  'with a duplicate': {
    ...READS, ...NOT_RUNNING,
    'start': ok(), 'start copy': ok(), 'stop copy': no('conflict'), 'review copy': no('not_found'), 'reset': ok(), 'reset copy': ok(), 'duplicate': ok(),
    'move to tomorrow': ok(...WITH_THE_COPY), 'move --slot': ok(), 'delete': ok(), 'delete --permanent': ok(), 'restore': ok(),
    'edit --title': ok(), 'remind': ok(), 'routinize': ok(),
  },
  'only the duplicate started': {
    ...READS, ...NAMES_THE_COPY,
    'start': ok(), 'start copy': ok(), 'stop': no('ambiguous'), 'stop copy': ok(), 'comment': no('ambiguous'), 'comment copy': ok(),
    'stop running, the duplicate': ok(),
    'reset': no('ambiguous'), 'reset copy': ok(), 'reset running, the duplicate': ok(), 'duplicate': ok(),
    'move to tomorrow': ok(), 'move --slot': ok(), 'delete': ok(), 'delete --permanent': no('conflict'), 'edit --title': ok(),
  },
  'only the duplicate running since yesterday': {
    ...READS, ...NAMES_THE_COPY, ...NOT_TODAY,
    'move yesterday to today': ok(), 'delete yesterday': ok(), 'delete --permanent': no('conflict'),
  },
  // Rule 2 has the timer of the other one: each field of it stays, its start too.
  'both started': {
    ...READS, ...KEEPS_THE_TIMER,
    'start': ok(), 'start copy': ok(), 'stop': LEAVES_THE_COPY, 'stop copy': ok(), 'stop running': no('ambiguous'), 'comment': ok(), 'comment copy': ok(),
    'reset': LEAVES_THE_COPY, 'reset copy': ok(), 'reset running': no('ambiguous'), 'duplicate': ok(),
    'move to tomorrow': no('conflict'), 'move --slot': ok('~timer own slotKey'),
    'show running': ok(), 'move running to tomorrow': no('conflict'), 'move running --slot': ok('~timer own slotKey'),
  },
  'only the duplicate done': {
    ...READS, ...NOT_RUNNING,
    'start': ok(), 'start copy': no('conflict'), 'review': ok(...RUN_OF_THE_COPY), 'review copy': ok(), 'reset': no('ambiguous'), 'reset copy': ok(),
    'duplicate': ok(), 'move to tomorrow': ok(), 'delete': ok(), 'delete --permanent': ok(), 'edit --title': ok(),
  },
  'done, its duplicate to do': {
    ...READS, ...NOT_RUNNING,
    'start': no('conflict'), 'start copy': ok(), 'review': ok(), 'reset': ok(), 'reset copy': ok(), 'duplicate': ok(),
    'move to tomorrow': ok(...WITH_THE_COPY), 'delete': ok(), 'delete --permanent': ok(), 'edit --title': ok(),
  },
  'both done': {
    ...READS, ...NOT_RUNNING,
    'start': no('conflict'), 'start copy': no('conflict'), 'review': ok(...RUN_OF_THE_COPY), 'review copy': ok(),
    'reset': LEAVES_THE_COPY, 'reset copy': ok(), 'duplicate': ok(),
    'move to tomorrow': ok(), 'delete': ok(), 'edit --title': ok(),
  },
  'moved to tomorrow, its duplicate done': {
    ...READS, ...NOT_RUNNING,
    'start': no('conflict'), 'start copy': no('conflict'), 'review copy': ok(), 'reset': no('ambiguous'), 'reset copy': ok(),
    'move to tomorrow': ok(), 'delete': ok(),
    'move yesterday to today': ok('-row tomorrow own'),
  },
  'duplicated in Obsidian, the duplicate started there': {
    ...READS, ...NAMES_THE_COPY,
    'start': ok(), 'start copy': ok(), 'stop': no('ambiguous'), 'stop copy': ok(), 'comment copy': ok(), 'reset': no('ambiguous'), 'reset copy': ok(),
    'move to tomorrow': ok(), 'delete': ok(), 'delete --permanent': no('conflict'),
  },
  'both started in Obsidian': {
    ...READS, 'stop': LEAVES_THE_COPY, 'stop copy': ok(), 'comment': ok(), 'comment copy': ok(), 'reset': LEAVES_THE_COPY, 'reset copy': ok(),
    'move to tomorrow': no('conflict'), 'delete': no('conflict'),
  },

  'left from yesterday': {
    ...READS, ...NOT_THERE,
    'start yesterday': ok(), 'reset yesterday': ok(), 'move yesterday to today': ok(), 'delete yesterday': ok(), 'edit --title': ok(),
  },
  'done yesterday': {
    ...READS, ...NOT_THERE,
    'start yesterday': no('conflict'), 'reset yesterday': ok(), 'move yesterday to today': ok(), 'delete yesterday': ok(), 'edit --title': ok(),
  },
  'running since yesterday': {
    ...READS, ...NOT_TODAY, ...KEEPS_THE_TIMER, 'delete': ok(), 'delete yesterday': no('conflict'),
    'start': ok(), 'start yesterday': ok(), 'stop yesterday': ok(), 'stop running': ok(...RUN_OF_YESTERDAY),
    'comment yesterday': ok(), 'reset yesterday': ok(), 'reset running': ok('~row yesterday own state', '~row yesterday own startTime', '~row yesterday own slotKey'), 'move yesterday to today': no('conflict'), 'edit --title': ok(),
  },
  'running since last month': {
    ...READS, ...NOT_TODAY, 'delete yesterday': no('conflict'),
    'stop yesterday': ok(), 'stop running': ok(...RUN_OF_YESTERDAY), 'comment yesterday': ok(), 'reset yesterday': ok(),
    'move yesterday to today': no('conflict'),
  },
  'started in Obsidian yesterday': {
    ...READS, ...NOT_TODAY, 'delete yesterday': no('conflict'),
    'stop yesterday': ok(), 'stop running': ok(...RUN_OF_YESTERDAY), 'comment yesterday': ok(), 'reset yesterday': ok(),
    'move yesterday to today': no('conflict'),
  },
  'done in Obsidian from yesterday\'s board, a far month broken': {
    ...READS, ...NOT_RUNNING,
    'start': no('conflict'), 'review': ok(), 'reset': ok(), 'move to tomorrow': ok(),
    // One mark for each id of its rows: tco's, Obsidian's of today, and that of the run, which is of yesterday (LEV-711).
    'delete': ok('+mark today deleted own #3'),
  },

  'renamed while running': {
    ...READS, ...KEEPS_THE_TIMER,
    'start': ok(), 'stop': ok(...RUN_BY_ITS_OLD_NAME), 'stop running': ok(...RUN_BY_ITS_OLD_NAME), 'comment': ok(), 'reset': ok(), 'duplicate': ok(), 'edit --title': ok(),
    'move to tomorrow': no('conflict'),
  },
  'renamed after it was done': {
    ...READS, ...NOT_RUNNING,
    'start': no('conflict'), 'review': ok(), 'reset': ok('~row today own title', '-row today own #2'), 'duplicate': ok(),
    'move to tomorrow': ok('-row today own #2'), 'delete': ok('-row today own #2'), 'edit --title': ok('~row today own #2 title'),
  },
  'renamed with a duplicate': {
    ...READS,
    'start': ok(), 'start copy': ok(), 'reset copy': ok(), 'duplicate': ok(), 'move to tomorrow': ok(...WITH_THE_COPY), 'delete': ok(), 'edit --title': ok(),
  },

  'the same name as a done task': {
    ...READS, ...NOT_RUNNING,
    'start': ok(), 'review': no('not_found'), 'reset': ok(), 'duplicate': ok(), 'move to tomorrow': ok(), 'delete': ok(), 'delete --permanent': ok(),
    'edit --title': ok(), 'remind': ok(), 'routinize': ok(),
  },
  'the taskId of another note, running': {
    ...READS, 'stop': ok(), 'comment': ok(), 'delete': no('conflict'), 'delete running': no('conflict'),
    // Both are to do again, in the order of their names.
    'reset': ok('~row today own title', '~row today own #2 title'),
  },
  'at the place of a task that is still timed': {
    ...READS, ...NOT_RUNNING, 'stop running': no('conflict'), 'reset': no('conflict'), 'reset running': no('conflict'), 'delete': no('conflict'),
  },

  'a routine': {
    ...READS, ...NOT_RUNNING,
    'start': ok(), 'start yesterday': ok(), 'reset': ok(), 'duplicate': ok(), 'move --slot': ok(),
    'move to tomorrow': ok('+mark today hidden own', '-row yesterday own'),
    'delete': ok('+mark today hidden own'), 'delete yesterday': ok('+mark yesterday hidden own'), 'delete --permanent': ok('+mark today hidden'),
    'restore': ok(), 'edit --title': ok(), 'edit --estimate': ok(), 'remind': ok(), 'routinize': ok(), 'add the same name': ok(),
  },
  'a routine started in Obsidian, done yesterday': {
    ...READS, ...KEEPS_THE_TIMER,
    'start': ok(), 'stop': ok(), 'comment': ok(), 'reset': ok(), 'reset yesterday': { ...ok(), again: 'conflict' }, 'duplicate': ok(),
    'move to tomorrow': no('conflict'),
    'delete yesterday': ok('+mark yesterday hidden own'), 'edit --title': ok(), 'routinize': ok(),
  },
  'a routine running since yesterday': {
    ...READS, ...NOT_TODAY,
    'start': ok(), 'stop yesterday': ok(), 'stop running': ok(...RUN_OF_YESTERDAY), 'comment yesterday': ok(), 'reset yesterday': ok(),
    'delete': ok('+mark today hidden own'), 'delete yesterday': no('conflict'), 'delete running': no('conflict'), 'edit --title': ok(),
    'move yesterday to today': no('conflict'),
  },
  'a routine hidden in Obsidian': {
    ...READS, ...NOT_THERE,
    'reset': no('conflict'), 'delete': ok(), 'restore': ok(), 'edit --title': ok(), 'add the same name': ok(),
    'start yesterday': ok('~mark today hidden own isOn', '~mark today deleted own isOn'),
    'move yesterday to today': ok('+mark yesterday hidden own', '~mark today hidden own isOn', '~mark today deleted own isOn'),
  },
  // No 'list' and no 'stop': their rules ask for the running row, which the mark takes off the list.
  'a routine hidden in Obsidian while it runs': {
    'today': ok(), 'show': ok(), 'log': ok(), 'show running': ok(), 'comment': no('conflict'),
    'move running to tomorrow': no('conflict'), 'delete': no('conflict'), 'delete running': no('conflict'),
  },
  'a routine deleted by tco': {
    ...READS, ...NOT_THERE,
    'reset': no('conflict'), 'delete': ok(), 'restore': ok(), 'edit --title': ok(),
    'start yesterday': ok('~mark today hidden own isOn', '~mark today deleted own isOn', '~mark today deleted own #2 isOn'),
    'move yesterday to today': ok('+mark yesterday hidden own', '~mark today hidden own isOn', '~mark today deleted own isOn', '~mark today deleted own #2 isOn'),
  },
  'a routine whose duplicate was deleted in Obsidian': {
    ...READS, ...NOT_RUNNING,
    'start': ok(), 'start copy': no('not_found'), 'start yesterday': ok(), 'reset': ok(), 'reset copy': no('conflict'), 'duplicate': ok(), 'move --slot': ok(),
    'move to tomorrow': ok('+mark today hidden own', '-row yesterday own'),
    'delete': ok('+mark today hidden own'), 'delete yesterday': ok('+mark yesterday hidden own'), 'delete --permanent': ok('+mark today hidden'),
    'restore': ok(), 'edit --title': ok(),
  },

  'an AI task': {
    ...READS, ...NOT_RUNNING, 'ai logs': ok(),
    'start': no('ai_task'), 'start --timer-only': ok(), 'reset': ok(), 'duplicate': ok(), 'move to tomorrow': ok(), 'delete': ok(),
    'ai schedule': ok(), 'ai link': ok(), 'ai unlink': ok(), 'edit --title': ok(),
  },
  'an AI task whose timer runs': {
    ...READS, ...KEEPS_THE_TIMER,
    'start': no('ai_task'), 'comment': no('ai_task'), 'stop': ok(), 'reset': ok(), 'move to tomorrow': no('conflict'), 'ai schedule': no('conflict'), 'ai link': ok(),
  },
  'an AI task done': {
    ...READS, ...NOT_RUNNING,
    'start': no('conflict'), 'start --timer-only': no('conflict'), 'review': ok(), 'reset': ok(), 'duplicate': ok(), 'move to tomorrow': ok(),
    'delete': ok(), 'ai schedule': no('conflict'), 'ai link': ok(),
  },
  'an AI task linked to a task': {
    ...READS, 'start': no('ai_task'), 'ai schedule': no('conflict'), 'ai link': ok(), 'ai unlink': ok(), 'move to tomorrow': ok(), 'delete': ok(),
  },
  'an AI task renamed with a duplicate': {
    ...READS, 'start': no('ai_task'), 'start copy': no('ai_task'), 'ai schedule': ok('~row today copy scheduledTime', '~row today copy slotKey'), 'move to tomorrow': ok(...WITH_THE_COPY), 'delete': ok(),
  },

  // The plugin would not start it (#109). No 'list' here: the list has a row the board does not (docs/commands.md, tco delete).
  'an AI task at the place of a deleted task': {
    'today': ok(), 'show': ok(), 'log': ok(), 'ai schedule': no('conflict'), 'move to tomorrow': ok(),
  },

  'running in a project with a goal': {
    ...READS, 'context': ok(),
    'stop': ok(), 'comment': ok(), 'reset': ok(), 'duplicate': ok(), 'move to tomorrow': no('conflict'), 'edit --title': ok(),
  },
  'done in a project with a goal': {
    ...READS, 'context': ok(),
    'review': ok(), 'reset': ok(), 'duplicate': ok(), 'move to tomorrow': ok(), 'delete': ok(), 'delete --permanent': ok(), 'edit --title': ok(),
  },
  // The comment is saved, the project's note cannot be written: the answer says so (#108).
  'running in a project whose note cannot be written': {
    ...READS,
    comment: { code: 'io_error', may: ['~row today own comments', '+comment today own'], says: /comment is saved/u },
    reset: ok(),
  },

  'the parent of a running task': {
    ...READS, ...NOT_RUNNING,
    'start': ok(), 'reset': ok(), 'move to tomorrow': ok(), 'delete': ok(), 'delete --permanent': ok(), 'edit --title': ok(),
  },
  'the child of a done task': {
    ...READS, 'context': ok(),
    'start': ok(), 'move to tomorrow': ok(), 'delete': ok(), 'delete --permanent': ok(), 'edit --title': ok(),
  },
  'imported': {
    ...READS, 'add --source': ok(), 'start': ok(), 'move to tomorrow': ok(), 'delete': ok(), 'edit --title': ok(),
  },
  'imported and done': {
    ...READS, 'add --source': ok(), 'review': ok(), 'reset': ok(), 'delete': ok(),
  },

  'deleted': {
    ...READS, ...NOT_THERE,
    'reset': no('conflict'), 'move to tomorrow': ok(), 'move yesterday to today': ok('~mark today deleted own isOn', '~mark today deleted own #2 isOn'), 'delete': ok(), 'delete --permanent': ok('+mark today deleted own #3'),
    'restore': ok(), 'edit --title': ok(), 'add the same name': ok(),
  },
  'deleted after it was done': {
    ...READS, ...NOT_RUNNING,
    'start': no('conflict'), 'review': no('not_found'), 'reset': no('conflict'), 'duplicate': no('conflict'),
    'move to tomorrow': ok(), 'delete': ok(), 'delete --permanent': ok('+mark today deleted own #3'), 'restore': ok(), 'edit --title': ok(), 'add the same name': ok(),
  },
  'deleted, its duplicate running': {
    ...READS,
    'start': no('ambiguous'), 'stop copy': ok(), 'comment copy': ok(), 'reset copy': ok(), 'delete': ok(), 'delete --permanent': no('conflict'), 'restore': ok(),
  },
  'deleted for good': {
    'list': ok(), 'today': ok(), 'log': ok(), 'show': no('not_found'),
    'start': no('not_found'), 'reset': no('conflict'), 'delete': no('not_found'), 'restore': no('conflict'), 'edit --title': no('not_found'),
    // It gets another name than the place the board leaves out (#111).
    'add the same name': ok(),
  },
  'added again under the name of a deleted task': {
    ...READS,
    'start': ok(), 'reset': ok(), 'duplicate': ok(), 'move to tomorrow': ok(), 'delete': ok(), 'restore': ok(), 'edit --title': ok(), 'add the same name': ok(),
  },
};
