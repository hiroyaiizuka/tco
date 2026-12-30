import { MONTH_START } from './box';
import { FAR_STATE, NAME } from './commands';
import { ID, PATH, REVIEWED, made, added, written, ran, withCopy, inAnotherSlot, lastEvening, yesterday, overnight, type State, type Added } from './making';
import { duplicate, finishedRun, note, ownRow, pathOf, pressStart } from './obsidian';

/** A task done once: where it was started, its duplicate, its day, its name. */
export const ONE_OFF_STATES = {
  'to do': { make: async box => made((await added(box)).taskId, { today: 'own idle' }) },
  'started in Obsidian': {
    make: async box => {
      written(box, box.days.today);
      // A stop rounds up by a second if it uses round instead of floor.
      pressStart(box, ID, PATH, box.days.today, undefined, box.now - 650);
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
  'running beside another task': {
    make: async box => {
      const { taskId } = await added(box);
      const beside = await box.tco<Added>('add', '並行の作業');
      await box.tco('start', taskId);
      await box.tco('start', beside.taskId);
      return made(taskId, { today: 'beside running, own running' }, undefined, { beside: beside.taskId });
    },
  },
  'done by tco': {
    make: async box => {
      const { taskId } = await added(box);
      await ran(box, taskId);
      return made(taskId, { today: 'own done' });
    },
  },
  'in another slot': { make: async box => made(await inAnotherSlot(box), { today: 'own idle' }) },
  'deleted from another slot': {
    make: async box => {
      const own = await inAnotherSlot(box);
      await box.tco('delete', own);
      return made(own, {});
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
  'only the duplicate running since yesterday': {
    make: async box => {
      const { own, copies } = await yesterday(box, async () => {
        const made = await withCopy(box);
        await box.tco('start', made.own, ...made.onCopy);
        return made;
      });
      return made(own, { yesterday: 'copy running, own idle' }, copies);
    },
  },
  // Each timer has a start of its own, the duplicate's a STEP later, and a comment of its own (LEV-766).
  'both started': {
    make: async box => {
      const { own, copies, onCopy } = await withCopy(box);
      await box.tco('start', own);
      await box.tco('start', own, ...onCopy);
      await box.tco('comment', own, '元の行の途中の一言');
      await box.tco('comment', own, '複製の途中の一言', ...onCopy);
      return made(own, { today: 'copy running, own running' }, copies);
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
  // Here the ID of the task's own row does not name the task: only the day's list of duplicates tells the two timers apart.
  // The duplicate is started first, the other way round from `both started`: a tco that goes by the order of the timers in the file is wrong in one of the two (LEV-766).
  'both started in Obsidian': {
    make: async box => {
      written(box, box.days.today);
      const copy = duplicate(box, ID, PATH, box.days.today);
      pressStart(box, ID, PATH, box.days.today, copy, box.now - 13 * 60_000);
      pressStart(box, ID, PATH, box.days.today);
      return made(ID, { today: 'copy running, own running' }, { copy });
    },
  },

  // Another task is left too, and three more were of yesterday but are not left: one ran today, one has a duplicate to do today, one was taken off yesterday's list (LEV-766).
  'left from yesterday': {
    make: async box => {
      const { taskId } = await yesterday(box, () => added(box));
      const { yesterday: before, today } = box.days;
      const others = { second: 'tc-task-combo-second', doneToday: 'tc-task-combo-done-today', openToday: 'tc-task-combo-open-today', takenOff: 'tc-task-combo-taken-off' };
      for (const id of Object.values(others)) box.write(pathOf(id), note(id, before, 'scheduled_time: \'14:30\'', 'estimatedMinutes: 25'));
      finishedRun(box, { taskId: others.doneToday, path: pathOf(others.doneToday), day: today, instanceId: ownRow(pathOf(others.doneToday), today) });
      duplicate(box, others.openToday, pathOf(others.openToday), today);
      await box.tco('delete', others.takenOff, '--date', before);
      return made(taskId, { yesterday: 'doneToday idle, openToday idle, own idle, second idle', today: 'doneToday done, openToday idle' }, undefined, others);
    },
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
} satisfies Record<string, State>;
