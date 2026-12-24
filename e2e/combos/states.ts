import { chmodSync } from 'node:fs';
import { LOG, MID_MONTH, MONTH_START, type Box, type Days } from './box';
import { FAR_STATE } from './commands';
import type { Built } from './judge';
import { addToDay, aiRunLog, duplicate, finishedRun, hideRoutine, note, ownRow, pathOf, pressStart } from './obsidian';

export type Made = Pick<Built, 'cast' | 'shows'>;
export interface State { days?: Days; make: (box: Box) => Promise<Made> }

const NAME = '朝の作業';
const ID = 'tc-task-combo-own';
const PATH = pathOf(NAME);
const DAILY = ['isRoutine: true', 'routine_type: daily', 'routine_interval: 1', 'routine_start: \'2026-01-01\'', 'routine_enabled: true'];
const AI = ['ai_task: true', 'ai_task_host: claude'];

type Shows = Made['shows'];
type Added = { taskId: string; filePath: string };

const made = (own: string, shows: Shows, copies?: Record<string, string>, others: Record<string, string> = {}): Made =>
  ({ cast: { tasks: { own, ...others }, copies }, shows });

/** The task as tco adds it for today. */
const added = (box: Box, ...args: string[]): Promise<Added> => box.tco<Added>('add', NAME, ...args);
/** The task as a note of Obsidian's, on a day. */
const written = (box: Box, day: string | null, ...frontmatter: string[]): void => box.write(PATH, note(ID, day, ...frontmatter));

/** The run that has everything a run can have: a comment on the way, one at the end, and both levels. */
const LEAVE = ['--comment', '前の一言', '--focus', '3', '--energy', '3'];
const REVIEWED = { executionComment: '前の一言', focusLevel: 3, energyLevel: 3 };
async function ran(box: Box, taskId: string, ...instance: string[]): Promise<void> {
  await box.tco('start', taskId, ...instance);
  await box.tco('comment', taskId, '前の途中の一言', ...instance);
  await box.tco('stop', taskId, ...instance, ...LEAVE);
}

/** The task and its duplicate, both to do; the duplicate at a time of its own. */
async function withCopy(box: Box): Promise<{ own: string; path: string; copies: { copy: string }; onCopy: string[] }> {
  const { taskId, filePath } = await added(box);
  const { instanceId } = await box.tco<{ instanceId: string }>('duplicate', taskId, '--time', '15:30');
  return { own: taskId, path: filePath, copies: { copy: instanceId }, onCopy: ['--instance', instanceId] };
}

/** A timer pressed in Obsidian late the evening before `today`. */
const lastEvening = (box: Box): number => Date.parse(`${box.days.yesterday}T23:30:00+09:00`);

/** What is done with the task on the evening before: the clock goes back for it, and on to where it was. */
async function yesterday<T>(box: Box, steps: () => Promise<T>): Promise<T> {
  const now = box.now;
  box.now = lastEvening(box);
  const result = await steps();
  box.now = now;
  return result;
}

const overnight = async (box: Box): Promise<Made> => {
  const own = await yesterday(box, async () => {
    const { taskId } = await added(box);
    await box.tco('start', taskId);
    return taskId;
  });
  return made(own, { yesterday: 'own running' });
};

async function inProject(box: Box): Promise<string> {
  const settings = '.obsidian/plugins/taskchute-plus/data.json';
  box.write(settings, JSON.stringify({ ...box.json(settings, {}), goalFeatureEnabled: true, goalsFolder: 'TaskChute/Goals' }));
  await box.tco('goal', 'add', '講座で見せる');
  const { project } = await box.tco<{ project: { linkValue: string } }>('project', 'add', '発表準備');
  return (await added(box, '--project', project.linkValue, '--goal', '講座で見せる')).taskId;
}

/** The rows of the table, by name. Each is made once, on a vault that also has the bystander `other` (see `bystander`). */
export const STATES = {
  'to do': { make: async box => made((await added(box)).taskId, { today: 'own idle' }) },
  'started in Obsidian': {
    make: async box => {
      written(box, box.days.today);
      pressStart(box, ID, PATH, box.days.today);
      return made(ID, { today: 'own running' });
    },
  },
  'done in Obsidian': {
    make: async box => {
      written(box, box.days.today);
      finishedRun(box, { taskId: ID, path: PATH, day: box.days.today, instanceId: ownRow(PATH, box.days.today) }, 25, REVIEWED);
      return made(ID, { today: 'own done' });
    },
  },
  'started by tco': {
    make: async box => {
      const { taskId } = await added(box);
      await box.tco('start', taskId);
      await box.tco('comment', taskId, '前の途中の一言');
      return made(taskId, { today: 'own running' });
    },
  },
  'done by tco': {
    make: async box => {
      const { taskId } = await added(box);
      await ran(box, taskId);
      return made(taskId, { today: 'own done' });
    },
  },
  'moved to tomorrow': {
    make: async box => {
      const { taskId } = await added(box);
      await box.tco('move', taskId, '--date', box.days.tomorrow);
      return made(taskId, { tomorrow: 'own idle' });
    },
  },

  'with a duplicate': {
    make: async box => {
      const { own, copies } = await withCopy(box);
      return made(own, { today: 'copy idle, own idle' }, copies);
    },
  },
  'only the duplicate started': {
    make: async box => {
      const { own, copies, onCopy } = await withCopy(box);
      await box.tco('start', own, ...onCopy);
      return made(own, { today: 'copy running, own idle' }, copies);
    },
  },
  'only the duplicate done': {
    make: async box => {
      const { own, copies, onCopy } = await withCopy(box);
      await ran(box, own, ...onCopy);
      return made(own, { today: 'copy done, own idle' }, copies);
    },
  },
  'done, its duplicate to do': {
    make: async box => {
      const { own, copies } = await withCopy(box);
      await ran(box, own);
      return made(own, { today: 'copy idle, own done' }, copies);
    },
  },
  'both done': {
    make: async box => {
      const { own, copies, onCopy } = await withCopy(box);
      await ran(box, own);
      await ran(box, own, ...onCopy);
      return made(own, { today: 'copy done, own done' }, copies);
    },
  },
  'moved to tomorrow, its duplicate done': {
    make: async box => {
      const { own, copies, onCopy } = await withCopy(box);
      await ran(box, own, ...onCopy);
      await box.tco('move', own, '--date', box.days.tomorrow);
      return made(own, { today: 'copy done', tomorrow: 'own idle' }, copies);
    },
  },
  'duplicated in Obsidian, the duplicate started there': {
    make: async box => {
      written(box, box.days.today);
      const copy = duplicate(box, ID, PATH, box.days.today);
      pressStart(box, ID, PATH, box.days.today, copy);
      return made(ID, { today: 'copy running, own idle' }, { copy });
    },
  },

  'left from yesterday': {
    make: async box => made((await yesterday(box, () => added(box))).taskId, { yesterday: 'own idle' }),
  },
  'done yesterday': {
    make: async box => {
      const own = await yesterday(box, async () => {
        const { taskId } = await added(box);
        // From 23:00, so that the run ends before midnight.
        box.now -= 30 * 60_000;
        await ran(box, taskId);
        return taskId;
      });
      return made(own, { yesterday: 'own done' });
    },
  },
  'running since yesterday': { make: overnight },
  'running since last month': { days: MONTH_START, make: overnight },
  'started in Obsidian yesterday': {
    make: async box => {
      written(box, box.days.yesterday);
      pressStart(box, ID, PATH, box.days.yesterday, ownRow(PATH, box.days.yesterday), lastEvening(box));
      return made(ID, { yesterday: 'own running' });
    },
  },
  // ▶ on yesterday's board moves the task to today, and the run keeps the ID of yesterday's row (TaskExecutionService.startInstance).
  'done in Obsidian from yesterday\'s board, a far month broken': {
    make: async box => {
      written(box, box.days.today);
      finishedRun(box, { taskId: ID, path: PATH, day: box.days.today, instanceId: ownRow(PATH, box.days.yesterday) });
      box.write(FAR_STATE, '{ "days": ');
      return made(ID, { today: 'own done' });
    },
  },

  'renamed while running': {
    make: async box => {
      const { taskId, filePath } = await added(box);
      await box.tco('start', taskId);
      box.rename(filePath, pathOf('名前を変えた作業'));
      return made(taskId, { today: 'own running' });
    },
  },
  'renamed after it was done': {
    make: async box => {
      const { taskId, filePath } = await added(box);
      await ran(box, taskId);
      box.rename(filePath, pathOf('名前を変えた作業'));
      // The run stays under the old name, and the note is to do again (docs/commands.md, tco start).
      return made(taskId, { today: 'own #2 idle, own done' });
    },
  },
  'renamed with a duplicate': {
    make: async box => {
      const { own, path, copies } = await withCopy(box);
      box.rename(path, pathOf('名前を変えた作業'));
      return made(own, { today: 'copy idle, own idle' }, copies);
    },
  },

  'the same name as a done task': {
    make: async box => {
      const twin = `TaskChute/Task/別の場所/${NAME}.md`;
      written(box, box.days.today);
      box.write(twin, note('tc-task-combo-twin', box.days.today));
      finishedRun(box, { taskId: 'tc-task-combo-twin', path: twin, day: box.days.today, instanceId: ownRow(twin, box.days.today) }, 25, REVIEWED);
      return made(ID, { today: 'own idle, twin done' }, undefined, { twin: 'tc-task-combo-twin' });
    },
  },
  // A note duplicated in Obsidian's file list keeps its taskId.
  'the taskId of another note, running': {
    make: async box => {
      written(box, box.days.today);
      box.write(pathOf(`${NAME} 1`), note(ID, box.days.today));
      pressStart(box, ID, pathOf(`${NAME} 1`), box.days.today);
      return made(ID, { today: 'own #2 idle, own running' });
    },
  },
  'at the place of a task that is still timed': {
    make: async box => {
      written(box, box.days.today);
      pressStart(box, 'tc-task-combo-gone', PATH, box.days.today);
      return made(ID, { today: 'own running' }, undefined, { gone: 'tc-task-combo-gone' });
    },
  },

  'a routine': {
    make: async box => {
      written(box, null, ...DAILY);
      return made(ID, { yesterday: 'own idle', today: 'own idle', tomorrow: 'own idle' });
    },
  },
  'a routine started in Obsidian, done yesterday': {
    make: async box => {
      written(box, null, ...DAILY);
      finishedRun(box, { taskId: ID, path: PATH, day: box.days.yesterday, instanceId: ownRow(PATH, box.days.yesterday) }, 25, REVIEWED);
      pressStart(box, ID, PATH, box.days.today);
      return made(ID, { yesterday: 'own done', today: 'own running', tomorrow: 'own idle' });
    },
  },
  'a routine hidden in Obsidian': {
    make: async box => {
      written(box, null, ...DAILY);
      hideRoutine(box, ID, PATH, box.days.today);
      return made(ID, { yesterday: 'own idle', tomorrow: 'own idle' });
    },
  },

  'an AI task': {
    make: async box => {
      const { taskId, filePath } = await added(box, '--ai', '--prompt', '要約して');
      aiRunLog(box, taskId, filePath, box.days.yesterday);
      return made(taskId, { today: 'own idle' });
    },
  },
  'an AI task whose timer runs': {
    make: async box => {
      const { taskId } = await added(box, '--ai', '--prompt', '要約して');
      await box.tco('start', taskId, '--timer-only');
      return made(taskId, { today: 'own running' });
    },
  },
  'an AI task done': {
    make: async box => {
      const { taskId } = await added(box, '--ai', '--prompt', '要約して');
      await box.tco('start', taskId, '--timer-only');
      await box.tco('stop', taskId);
      return made(taskId, { today: 'own done' });
    },
  },
  'an AI task linked to a task': {
    make: async box => {
      written(box, box.days.today, ...AI, 'obsidian_sync:', '  enabled: true', '  taskTitle: 会議', '  matchType: exact');
      return made(ID, { today: 'own idle' });
    },
  },
  'an AI task renamed with a duplicate': {
    make: async box => {
      const { taskId, filePath } = await added(box, '--ai', '--prompt', '要約して');
      const { instanceId } = await box.tco<{ instanceId: string }>('duplicate', taskId);
      box.rename(filePath, pathOf('名前を変えた作業'));
      return made(taskId, { today: 'copy idle, own idle' }, { copy: instanceId });
    },
  },

  // The user moved the deleted task's note away and wrote another at its place. tco lists that one; the board goes by the place.
  'an AI task at the place of a deleted task': {
    make: async box => {
      const gone = await added(box);
      await box.tco('delete', gone.taskId);
      written(box, box.days.today, ...AI);
      return made(ID, { today: 'own idle' }, undefined, { gone: gone.taskId });
    },
  },

  'running in a project with a goal': {
    make: async box => {
      const own = await inProject(box);
      await box.tco('start', own);
      await box.tco('comment', own, '前の途中の一言');
      return made(own, { today: 'own running' });
    },
  },
  'done in a project with a goal': {
    make: async box => {
      const own = await inProject(box);
      await ran(box, own);
      return made(own, { today: 'own done' });
    },
  },
  'running in a project whose note cannot be written': {
    make: async box => {
      const own = await inProject(box);
      await box.tco('start', own);
      chmodSync(box.path('TaskChute/Projects/Project - 発表準備.md'), 0o444);
      return made(own, { today: 'own running' });
    },
  },

  'the parent of a running task': {
    make: async box => {
      const { taskId } = await added(box);
      const child = await box.tco<Added>('add', '子の作業', '--parent', taskId);
      await box.tco('start', child.taskId);
      return made(taskId, { today: 'child running, own idle' }, undefined, { child: child.taskId });
    },
  },
  'the child of a done task': {
    make: async box => {
      const parent = await box.tco<Added>('add', '親の作業');
      await ran(box, parent.taskId);
      const { taskId } = await added(box, '--parent', parent.taskId);
      return made(taskId, { today: 'own idle, parent done' }, undefined, { parent: parent.taskId });
    },
  },
  'imported': {
    make: async box => made((await added(box, '--source', 'gcal', '--source-id', 'event-1')).taskId, { today: 'own idle' }),
  },
  'imported and done': {
    make: async box => {
      const { taskId } = await added(box, '--source', 'gcal', '--source-id', 'event-1');
      await ran(box, taskId);
      return made(taskId, { today: 'own done' });
    },
  },

  'deleted': {
    make: async box => {
      const { taskId } = await added(box);
      await box.tco('delete', taskId);
      return made(taskId, {});
    },
  },
  'deleted after it was done': {
    make: async box => {
      const { taskId } = await added(box);
      await ran(box, taskId);
      await box.tco('delete', taskId);
      return made(taskId, {});
    },
  },
  'deleted, its duplicate running': {
    make: async box => {
      const { own, copies, onCopy } = await withCopy(box);
      await box.tco('start', own, ...onCopy);
      await box.tco('delete', own);
      return made(own, { today: 'copy running' }, copies);
    },
  },
  'deleted for good': {
    make: async box => {
      const { taskId } = await added(box);
      await box.tco('delete', taskId, '--permanent');
      return made(taskId, {});
    },
  },
  'added again under the name of a deleted task': {
    make: async box => {
      const first = await added(box);
      await ran(box, first.taskId);
      await box.tco('delete', first.taskId);
      const { taskId } = await added(box);
      return made(taskId, { today: 'own idle' }, undefined, { first: first.taskId });
    },
  },
} satisfies Record<string, State>;

export type StateName = keyof typeof STATES;

/** What every state has beside its own task: a done task with a comment and levels, comments on the day, and a key of the plugin's tco does not know. */
export async function bystander(box: Box): Promise<string> {
  const { taskId } = await box.tco<Added>('add', 'ほかのタスク');
  await ran(box, taskId);
  await box.tco('comment', '--day', '今日の一言');
  const file = `${LOG}/${box.days.today.slice(0, 7)}-state.json`;
  const month = box.json<{ days: Record<string, Record<string, unknown>> }>(file, { days: {} });
  month.days[box.days.today].recipeProgress = { 'TaskChute/Recipes/朝.md': [0, 1] };
  box.write(file, JSON.stringify(month, null, 2));
  addToDay(box, box.days.yesterday, 'comments', { id: 'tc-comment-yesterday', at: lastEvening(box), text: '昨日の一言', updatedAt: lastEvening(box) });
  return taskId;
}

export const daysOf = (state: State): Days => state.days ?? MID_MONTH;
