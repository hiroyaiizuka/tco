import { chmodSync } from 'node:fs';
import { AI, DAILY, ID, PATH, REVIEWED, made, added, written, ran, withCopy, lastEvening, inProject, type State, type Added } from './making';
import { aiRunLog, deleteDuplicate, duplicate, finishedRun, hideRoutine, ownRow, pathOf, pressStart } from './obsidian';

/** A routine, an AI task, a task of a project or with a parent, an imported one, a deleted one. */
export const OTHER_STATES = {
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
  'a routine running since yesterday': {
    make: async box => {
      written(box, null, ...DAILY);
      pressStart(box, ID, PATH, box.days.yesterday, ownRow(PATH, box.days.yesterday), lastEvening(box));
      return made(ID, { yesterday: 'own running', today: 'own idle', tomorrow: 'own idle' });
    },
  },
  'a routine hidden in Obsidian': {
    make: async box => {
      written(box, null, ...DAILY);
      hideRoutine(box, ID, PATH, box.days.today);
      return made(ID, { yesterday: 'own idle', tomorrow: 'own idle' });
    },
  },
  // The timer is left without a row (LEV-708).
  'a routine hidden in Obsidian while it runs': {
    make: async box => {
      written(box, null, ...DAILY);
      pressStart(box, ID, PATH, box.days.today);
      hideRoutine(box, ID, PATH, box.days.today);
      return made(ID, { yesterday: 'own idle', tomorrow: 'own idle' });
    },
  },
  'a routine deleted by tco': {
    make: async box => {
      written(box, null, ...DAILY);
      await box.tco('delete', ID);
      return made(ID, { yesterday: 'own idle', tomorrow: 'own idle' });
    },
  },
  // The marks of the deletion name the duplicate alone (LEV-754).
  'a routine whose duplicate was deleted in Obsidian': {
    make: async box => {
      written(box, null, ...DAILY);
      const copy = duplicate(box, ID, PATH, box.days.today);
      deleteDuplicate(box, ID, PATH, box.days.today, copy);
      return made(ID, { yesterday: 'own idle', today: 'own idle', tomorrow: 'own idle' }, { copy });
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
  // As the deletion of a one-off task in Obsidian leaves it too: the note in the trash, and a mark on its place (TaskMutationService.deleteInstance).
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
      await box.tco('delete', first.taskId, '--permanent');
      const { taskId } = await added(box);
      return made(taskId, { today: 'own idle' }, undefined, { first: first.taskId });
    },
  },
} satisfies Record<string, State>;
