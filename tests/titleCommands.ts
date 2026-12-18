/** A task with no part in the tests but to be edited. */
export const PLAIN_ID = 'tc-task-plain-1';
const RUN_ID = 'ai-run-20260101-000000-abcd';

/**
 * Every command and option that takes `title:<name>`, as commander names it, and a run of it that gives `title`.
 * tests/integration/title-unreadable-log.test.ts holds the list to the program's own help.
 */
export const titleCommands = (title: string): Array<[place: string, args: string[]]> => [
  ['show <taskId>', ['show', title]],
  ['context <taskId>', ['context', title]],
  ['add --parent', ['add', 'Child', '--parent', title]],
  ['add --action-ai', ['add', 'Starter', '--action-ai', title]],
  ['move <taskId>', ['move', title, '--date', 'tomorrow']],
  ['delete <taskId>', ['delete', title, '--permanent']],
  ['routinize <taskId>', ['routinize', title, '--type', 'daily']],
  ['remind <taskId>', ['remind', title, '--time', '09:15']],
  ['start <taskId>', ['start', title]],
  ['stop <taskId>', ['stop', title]],
  ['comment [taskId]', ['comment', title, 'memo']],
  ['review <taskId>', ['review', title, '--focus', '3']],
  ['duplicate <taskId>', ['duplicate', title]],
  ['reset <taskId>', ['reset', title]],
  ['restore <taskId>', ['restore', title]],
  ['edit <taskId>', ['edit', title, '--body', 'changed']],
  ['edit --parent', ['edit', PLAIN_ID, '--parent', title]],
  ['edit --action-ai', ['edit', PLAIN_ID, '--action-ai', title]],
  ['goal log --task', ['goal', 'log', 'Goal', 'memo', '--task', title]],
  ['ai schedule <taskId>', ['ai', 'schedule', title, '--at', '23:59']],
  ['ai logs --task', ['ai', 'logs', '--task', title]],
  ['ai link <aiTaskId>', ['ai', 'link', title, '--to', 'Plain']],
  ['ai unlink <aiTaskId>', ['ai', 'unlink', title]],
  ['ai start <taskId>', ['ai', 'start', title]],
  ['ai stop [taskId]', ['ai', 'stop', title]],
  ['ai close [taskId]', ['ai', 'close', title]],
  ['ai report [taskId]', ['ai', 'report', title, '--run', RUN_ID, '--outcome', 'succeeded', '--summary', 'done']],
  ['ai wait <taskId>', ['ai', 'wait', title, '--run', 'ai-run-1-wait', '--timeout', '0.01']],
];
