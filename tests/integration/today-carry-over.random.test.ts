import { todayCommand } from '../../src/commands/today';
import type { TodayOverview } from '../../src/services/TodayService';
import { ExecutionSandbox, LOG, at } from './execution-sandbox';

// LEV-527: yesterdayUnfinished against `tco list` over many made-up tasks in one vault, from a fixed seed. Every title
// is its own here; notes that share one are in today-carry-over.test.ts.

const TODAY = '2026-12-10';
const YESTERDAY = '2026-12-09';
const OLDER = '2026-12-08';
const NOW = at(TODAY, '10:00');
const STAMP = NOW.getTime();
const TASKS = 400;

/** Park-Miller: the same tasks on every machine. */
function random(seed: number): { chance: (p: number) => boolean; pick: <T>(from: readonly T[]) => T } {
  let state = seed;
  const next = (): number => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
  return { chance: p => next() < p, pick: from => from[Math.floor(next() * from.length)] };
}

interface Day {
  runs: unknown[];
  deletedInstances: unknown[];
  duplicatedInstances: unknown[];
}

describe('tco today yesterdayUnfinished against tco list, over made-up tasks (LEV-527)', () => {
  const box = new ExecutionSandbox();

  beforeEach(() => box.setUp());
  afterEach(() => box.tearDown());

  /** Writes the tasks, and gives back what each was made of, by note path, to read in a failure. */
  const putTasks = async (seed: number): Promise<Map<string, string>> => {
    const { chance, pick } = random(seed);
    const emptyDay = (): Day => ({ runs: [], deletedInstances: [], duplicatedInstances: [] });
    const days: Record<string, Day> = { [TODAY]: emptyDay(), [YESTERDAY]: emptyDay(), [OLDER]: emptyDay() };
    const timers: unknown[] = [];
    const madeOf = new Map<string, string>();
    const notes: Array<[path: string, text: string]> = [];

    for (let i = 0; i < TASKS; i += 1) {
      const name = `task-${String(i).padStart(4, '0')}`;
      const path = `TaskChute/Task/${name}.md`;
      const taskId = chance(0.9) ? `tc-task-${name}` : undefined;
      const ownId = (date: string): string => `${taskId ?? path}::${date}`;
      const targetDate = pick([undefined, undefined, YESTERDAY, YESTERDAY, TODAY, OLDER, 'someday']);
      const made = pick([YESTERDAY, YESTERDAY, TODAY, OLDER]);
      const routine = chance(0.1) ? pick(['on', 'off']) : 'no';
      const what = [`target_date ${targetDate}`, `made ${made}`, `routine ${routine}`];

      notes.push([path, [
        '---',
        ...(taskId ? [`taskId: ${taskId}`] : []),
        ...(targetDate ? [`target_date: ${targetDate}`] : []),
        `createdMillis: ${at(made, '12:00').getTime()}`,
        ...(routine === 'no' ? [] : ['isRoutine: true', 'routine_type: daily', `routine_enabled: ${routine === 'on'}`]),
        'tags:', '  - task', '---', '',
      ].join('\n')]);

      // The path was another task's, done that day and deleted for good, as `tco delete --permanent` writes it.
      if (chance(0.15)) {
        const date = pick([TODAY, YESTERDAY]);
        const formerId = `tc-task-former-${name}`;
        days[date].runs.push({
          instanceId: `${formerId}::${date}`, taskId: formerId, taskTitle: name, taskPath: path,
          startTime: '08:00:00', stopTime: '08:10:00', isCompleted: true,
        });
        days[date].deletedInstances.push({ path, taskId: formerId, deletionType: 'permanent', timestamp: STAMP, deletedAt: STAMP });
        what.push(`path of a task done and deleted ${date}`);
      }

      for (const date of [TODAY, YESTERDAY, OLDER]) {
        const day = days[date];
        const duplicateId = chance(0.15) ? `${taskId ?? path}_${date}_dup-${i}` : undefined;
        if (duplicateId) {
          day.duplicatedInstances.push({
            instanceId: duplicateId, originalPath: path, originalTaskId: taskId, slotKey: 'none', timestamp: STAMP, createdMillis: STAMP,
          });
          what.push(`duplicated ${date}`);
        }
        if (chance(0.2)) {
          const instanceId = duplicateId && chance(0.5) ? duplicateId : ownId(date);
          day.runs.push({ instanceId, taskId, taskTitle: name, taskPath: path, startTime: '09:00:00', stopTime: '09:10:00', isCompleted: true });
          what.push(`done ${instanceId}`);
        }
        if (chance(0.2)) {
          const instanceId = pick([ownId(date), ownId(date), duplicateId]);
          const deletionType = instanceId ? 'temporary' : pick(['temporary', 'permanent']);
          day.deletedInstances.push({ path, taskId, instanceId, deletionType, timestamp: STAMP, deletedAt: STAMP });
          what.push(`deleted ${deletionType} ${instanceId ?? 'by path'}`);
        }
      }
      if (chance(0.08)) {
        const date = pick([TODAY, YESTERDAY, OLDER]);
        timers.push({
          date, taskId, taskTitle: name, taskPath: path, instanceId: ownId(date), slotKey: 'none', startTime: at(date, '09:30').toISOString(),
        });
        what.push(`running ${date}`);
      }
      madeOf.set(path, what.join(', '));
    }

    await Promise.all(notes.map(([path, text]) => box.write(path, text)));
    const dates = Object.entries(days);
    await box.writeJson(`${LOG}/2026-12-tasks.json`, { taskExecutions: Object.fromEntries(dates.map(([date, day]) => [date, day.runs])) });
    await box.writeJson(`${LOG}/2026-12-state.json`, {
      days: Object.fromEntries(dates.map(([date, { deletedInstances, duplicatedInstances }]) => [date, { deletedInstances, duplicatedInstances }])),
      metadata: { version: '1.0' },
    });
    await box.writeJson(`${LOG}/running-task.json`, timers);
    return madeOf;
  };

  it.each([1, 2, 3])('differs only by lone duplicates and by finished rows taken off the list (seed %i)', async seed => {
    const madeOf = await putTasks(seed);
    const yesterday = await box.list(YESTERDAY);
    const onToday = new Set((await box.list(TODAY)).map(row => row.filePath));
    const { stdout } = await box.text(services => todayCommand(services, { json: true }, NOW));
    const { yesterdayUnfinished, runningTasks } = JSON.parse(stdout) as TodayOverview;
    const carried = new Set<unknown>(yesterdayUnfinished.map(task => task.filePath));
    const log = await box.readJson<{ taskExecutions: Record<string, Array<{ taskPath: string; taskId?: string }>> }>(`${LOG}/2026-12-tasks.json`);
    const doneOrRunning = new Set<unknown>([
      ...yesterday.filter(row => row.state !== 'idle').map(row => row.filePath), ...runningTasks.map(task => task.taskPath),
    ]);

    const open = yesterday.filter(row =>
      row.state === 'idle' && !row.isRoutine && !doneOrRunning.has(row.filePath) && !onToday.has(row.filePath));
    const ownRows = open.filter(row => !row.isDuplicate);
    const ownRow = new Set(ownRows.map(row => row.filePath));
    const loneDuplicates = new Set(open.map(row => row.filePath).filter(path => !ownRow.has(path)));
    // Finished, and the done row then taken off that day's list (a finished duplicate's, yesterday): the run stays in the
    // log. One of today with another taskId than the note's is of the task that had the path before.
    const ran = (date: string, row: Record<string, unknown>): Array<{ taskId?: string }> =>
      log.taskExecutions[date].filter(run => run.taskPath === row.filePath);
    const ofFormerTask = (run: { taskId?: string }, row: Record<string, unknown>): boolean =>
      Boolean(run.taskId) && Boolean(row.taskId) && run.taskId !== row.taskId;
    const finished = new Set(ownRows
      .filter(row => ran(YESTERDAY, row).length > 0 || ran(TODAY, row).some(run => !ofFormerTask(run, row)))
      .map(row => row.filePath));
    const atFormerPath = ownRows.filter(row => ran(TODAY, row).some(run => ofFormerTask(run, row)) && !finished.has(row.filePath));
    const explain = (paths: unknown[]): string[] => paths.map(path => `${String(path)}: ${madeOf.get(String(path))}`);

    expect({
      missing: explain([...ownRow].filter(path => !carried.has(path) && !finished.has(path))),
      extra: explain([...carried].filter(path => !ownRow.has(path) || finished.has(path))),
    }).toEqual({ missing: [], extra: [] });
    // The tasks above hold each shape, so the check is not over an empty list.
    expect([carried.size > 30, loneDuplicates.size > 0, finished.size > 0, atFormerPath.length > 0]).toEqual([true, true, true, true]);
  });
});
