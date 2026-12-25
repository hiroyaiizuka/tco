import { LOG, MID_MONTH, type Box, type Days } from './box';
import { NAME } from './commands';
import type { Built } from './judge';
import { addToDay, drag, note, pathOf } from './obsidian';

export type Made = Pick<Built, 'cast' | 'shows'>;
export interface State { days?: Days; make: (box: Box) => Promise<Made> }

export const ID = 'tc-task-combo-own';
export const PATH = pathOf(NAME);
export const DAILY = ['isRoutine: true', 'routine_type: daily', 'routine_interval: 1', 'routine_start: \'2026-01-01\'', 'routine_enabled: true'];
export const AI = ['ai_task: true', 'ai_task_host: claude'];

type Shows = Made['shows'];
export type Added = { taskId: string; filePath: string };

export const made = (own: string, shows: Shows, copies?: Record<string, string>, others: Record<string, string> = {}): Made =>
  ({ cast: { tasks: { own, ...others }, copies }, shows });

/** The task as tco adds it for today. */
export const added = (box: Box, ...args: string[]): Promise<Added> => box.tco<Added>('add', NAME, ...args);
/** The task as a note of Obsidian's, on a day. */
export const written = (box: Box, day: string | null, ...frontmatter: string[]): void => box.write(PATH, note(ID, day, ...frontmatter));

/** The run that has everything a run can have: a comment on the way, one at the end, and both levels. */
const LEAVE = ['--comment', '前の一言', '--focus', '3', '--energy', '3'];
export const REVIEWED = { executionComment: '前の一言', focusLevel: 3, energyLevel: 3 };
export async function ran(box: Box, taskId: string, ...instance: string[]): Promise<void> {
  await box.tco('start', taskId, ...instance);
  await box.tco('comment', taskId, '前の途中の一言', ...instance);
  await box.tco('stop', taskId, ...instance, ...LEAVE);
}

/** The task and its duplicate, both to do; the duplicate at a time of its own. */
export async function withCopy(box: Box): Promise<{ own: string; path: string; copies: { copy: string }; onCopy: string[] }> {
  const { taskId, filePath } = await added(box);
  const { instanceId } = await box.tco<{ instanceId: string }>('duplicate', taskId, '--time', '15:30');
  return { own: taskId, path: filePath, copies: { copy: instanceId }, onCopy: ['--instance', instanceId] };
}

/** The task, moved to a slot of the afternoon: not the one it is started in, nor the one the commands move it to. */
export async function inAnotherSlot(box: Box): Promise<string> {
  const { taskId } = await added(box);
  await box.tco('move', taskId, '--slot', '12:00-16:00');
  return taskId;
}

/** A timer pressed in Obsidian late the evening before `today`. */
export const lastEvening = (box: Box): number => Date.parse(`${box.days.yesterday}T23:30:17.900+09:00`);

/** What is done with the task on the evening before: the clock goes back for it, and on to where it was. */
export async function yesterday<T>(box: Box, steps: () => Promise<T>): Promise<T> {
  const now = box.now;
  box.now = lastEvening(box);
  const result = await steps();
  box.now = now;
  return result;
}

export const overnight = async (box: Box): Promise<Made> => {
  const own = await yesterday(box, async () => {
    const { taskId } = await added(box);
    await box.tco('start', taskId);
    return taskId;
  });
  return made(own, { yesterday: 'own running' });
};

export async function inProject(box: Box): Promise<string> {
  const settings = '.obsidian/plugins/taskchute-plus/data.json';
  box.write(settings, JSON.stringify({ ...box.json(settings, {}), goalFeatureEnabled: true, goalsFolder: 'TaskChute/Goals' }));
  await box.tco('goal', 'add', '講座で見せる');
  const { project } = await box.tco<{ project: { linkValue: string } }>('project', 'add', '発表準備');
  return (await added(box, '--project', project.linkValue, '--goal', '講座で見せる')).taskId;
}

/** What every state has beside its own task: a done task with a comment and levels, its place on the board, comments on the day, and a key of the plugin's tco does not know. */
export async function bystander(box: Box): Promise<string> {
  const { taskId } = await box.tco<Added>('add', 'ほかのタスク');
  await ran(box, taskId);
  await box.tco('comment', '--day', '今日の一言');
  const file = `${LOG}/${box.days.today.slice(0, 7)}-state.json`;
  const month = box.json<{ days: Record<string, Record<string, unknown>> }>(file, { days: {} });
  month.days[box.days.today].recipeProgress = { 'TaskChute/Recipes/朝.md': [0, 1] };
  box.write(file, JSON.stringify(month, null, 2));
  addToDay(box, box.days.yesterday, 'comments', { id: 'tc-comment-yesterday', at: lastEvening(box), text: '昨日の一言', updatedAt: lastEvening(box) });
  for (const day of [box.days.yesterday, box.days.today]) drag(box, taskId, day, '8:00-12:00', 100);
  return taskId;
}

export const daysOf = (state: State): Days => state.days ?? MID_MONTH;
