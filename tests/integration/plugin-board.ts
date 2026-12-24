import { readdir } from 'node:fs/promises';
import { LOG, type ExecutionSandbox } from './execution-sandbox';

interface Mark { instanceId?: string; deletionType?: string; deletedAt?: number; timestamp?: number; restoredAt?: number; path?: string; taskId?: string }
interface Hidden { path: string; instanceId: string | null; hiddenAt?: number; restoredAt?: number }
interface Copy { instanceId?: string; originalPath?: string; originalTaskId?: string }
interface Run { instanceId?: string; taskId?: string; taskPath?: string; taskTitle?: string }
interface Note { path: string; name: string; taskId?: string; isDue: boolean }

/**
 * The rows of the plugin's board that day, by its own rules (release/3.2.0, TaskLoaderService: loadTasksForContext,
 * createTaskFromExecutions, addDuplicatedInstances, isVisibleInstance): `done <taskId>` per run shown, `idle <taskId>`
 * per note to do, `copy <taskId>` per duplicate. Only daily routines and tasks with a target_date are due. `base` is
 * the folder TaskChute is in, with its trailing `/`.
 */
export async function pluginBoard(box: ExecutionSandbox, day: string, base = ''): Promise<string[]> {
  const months = await box.readJson<{ days: Record<string, { deletedInstances: Mark[]; hiddenRoutines: Array<Hidden | string>; duplicatedInstances?: Copy[] }> }>(`${base}${LOG}/${day.slice(0, 7)}-state.json`);
  const { deletedInstances = [], hiddenRoutines = [], duplicatedInstances = [] } = months.days[day] ?? {};
  const isDeleted = (mark: Mark): boolean => {
    const deletedAt = mark.deletedAt ?? mark.timestamp ?? 0;
    return deletedAt > 0 ? deletedAt >= (mark.restoredAt ?? 0) : !mark.restoredAt;
  };
  const isHidden = ({ hiddenAt = 0, restoredAt = 0 }: Hidden): boolean => (hiddenAt === 0 ? restoredAt === 0 : hiddenAt >= restoredAt);
  const isVisible = (instanceId: string | undefined, path: string, taskId: string | undefined, isCopy = false): boolean =>
    !deletedInstances.some(mark => isDeleted(mark) && ((!!mark.instanceId && mark.instanceId === instanceId) ||
      (mark.deletionType === 'permanent' && (mark.path === path || (!!taskId && mark.taskId === taskId))))) &&
      !hiddenRoutines.some(hidden => (typeof hidden === 'string' ? !isCopy && hidden === path : isHidden(hidden) && (hidden.instanceId === null ? !isCopy && hidden.path === path : hidden.instanceId === instanceId)));

  const log = `${base}${LOG}/${day.slice(0, 7)}-tasks.json`;
  const runs = box.exists(log)
    ? await box.readJson<{ taskExecutions: Record<string, Run[]> }>(log).then(({ taskExecutions }) => taskExecutions[day] ?? [], () => [])
    : [];
  const notes: Note[] = [];
  const folder = `${base}TaskChute/Task`;
  for (const file of await readdir(box.path(folder))) {
    if (!file.endsWith('.md')) continue;
    const text = await box.readText(`${folder}/${file}`);
    notes.push({
      // The plugin holds a path in NFC, whatever the disk does.
      path: `${folder}/${file}`.normalize('NFC'),
      name: file.slice(0, -'.md'.length).normalize('NFC'),
      taskId: text.match(/^taskId: "?([^"\n]+)"?$/mu)?.[1],
      isDue: text.includes('routine_type: "daily"') || text.includes(`target_date: "${day}"`) || text.includes(`target_date: '${day}'`),
    });
  }

  // Without a path, the plugin reads the one in the id.
  const placeOf = (run: Run): string => run.taskPath || (/^(.*)_\d{4}-\d{2}-\d{2}_/u.exec(run.instanceId ?? '')?.[1] ?? '');
  const titleOf = (run: Run): string => run.taskTitle ?? (/([^/]+)\.md$/u.exec(placeOf(run))?.[1] ?? 'Untitled task');
  const noteOf = (run: Run): Note | undefined => notes.find(note => note.path === placeOf(run)) ??
    (run.taskId && placeOf(run) ? undefined : notes.find(note => note.name === titleOf(run)));
  const isCopyRun = (run: Run): boolean => !!run.instanceId && !run.instanceId.endsWith(`_${day}_base`) && duplicatedInstances.some(copy => copy.instanceId === run.instanceId);

  const done = runs.filter(run => {
    const note = noteOf(run);
    const isOfNote = note && (!run.taskId || run.taskId === note.taskId);
    return isVisible(run.instanceId, isOfNote ? note.path : placeOf(run) || `${titleOf(run)}.md`, isOfNote ? note.taskId : run.taskId);
  });
  // A group of runs with one shown takes the note's row off, unless each of them, shown or not, is a copy's.
  const groupOf = (run: Run): string => JSON.stringify([placeOf(run), run.taskId, titleOf(run)]);
  const groupsWithOwn = new Set(runs.filter(run => !isCopyRun(run)).map(groupOf));
  const ranAt = new Set(done.filter(run => groupsWithOwn.has(groupOf(run))).map(run => noteOf(run)?.path));
  const idle = notes.filter(note => note.isDue && !ranAt.has(note.path) && isVisible(`${note.path}_${day}_base`, note.path, note.taskId));
  const copies = duplicatedInstances.filter(({ instanceId, originalPath = '', originalTaskId }) => !!instanceId && !!originalPath &&
    !done.some(run => run.instanceId === instanceId) &&
    isVisible(instanceId, originalPath, originalTaskId ?? notes.find(note => note.path === originalPath)?.taskId, true));
  return [
    ...done.map(run => `done ${run.taskId}`),
    ...idle.map(note => `idle ${note.taskId}`),
    ...copies.map(copy => `copy ${copy.originalTaskId}`),
  ];
}
