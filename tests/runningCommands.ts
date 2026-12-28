/** The frontmatter of a human task, which needs none. */
export const HUMAN: string[] = [];
const AI = ['ai_task: true', 'ai_task_host: claude'];
const LINKED = [...AI, 'obsidian_sync:', '  enabled: true', '  taskTitle: 朝会', '  matchType: exact'];

const PRESS_START = ' Press ▶ on the note you mean in Obsidian.';
const STOP_BY_RUN = ' If you know the runId, "tco ai stop --run <runId>" stops that AI run alone, but in a goal or project session it also ends every timer of its note. ' +
  'Leave out --timer when notes share a taskId. ' +
  'If you do not know the runId, stop it in Obsidian.';
const CLOSE_BY_RUN = ' If you know the runId, "tco ai close --run <runId>" closes that tab alone. If you do not, close it in Obsidian.';

/**
 * Every command that changes the task `running` names, the frontmatter its note needs for it, and, where the plugin looks
 * for the note, what the error ends with when tco refuses to go by the timer.
 */
export const CHANGES_RUNNING: Array<[name: string, frontmatter: string[], args: string[], instead?: string]> = [
  ['edit --body', HUMAN, ['edit', 'running', '--body', '書き換えた本文']],
  ['edit --body-file -', HUMAN, ['edit', 'running', '--body-file', '-']],
  ['remind --time', HUMAN, ['remind', 'running', '--time', '09:15']],
  ['remind --clear', ['reminder_time: \'08:00\''], ['remind', 'running', '--clear']],
  ['routinize', HUMAN, ['routinize', 'running', '--type', 'daily']],
  ['move --date', HUMAN, ['move', 'running', '--date', 'tomorrow']],
  ['move --slot', HUMAN, ['move', 'running', '--slot', '8:00-12:00']],
  ['delete', HUMAN, ['delete', 'running']],
  ['delete --permanent', HUMAN, ['delete', 'running', '--permanent']],
  ['duplicate', HUMAN, ['duplicate', 'running']],
  ['ai link', AI, ['ai', 'link', 'running', '--to', '朝会']],
  ['ai unlink', LINKED, ['ai', 'unlink', 'running']],
  ['ai schedule', AI, ['ai', 'schedule', 'running', '--at', '23:59']],
  ['ai start', AI, ['ai', 'start', 'running'], PRESS_START],
  ['ai stop', AI, ['ai', 'stop', 'running'], STOP_BY_RUN],
  ['ai stop --timer', AI, ['ai', 'stop', 'running', '--timer'], STOP_BY_RUN],
  ['ai close', AI, ['ai', 'close', 'running'], CLOSE_BY_RUN],
];
