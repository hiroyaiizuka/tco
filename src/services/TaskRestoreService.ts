import type { DeletedInstance } from '../types/index.js';
import type { TaskMutationService } from './TaskMutationService.js';
import { DayStateService, type RunLog } from './DayStateService.js';
import { generateInstanceId } from '../utils/id.js';
import { TcoError } from '../utils/tcoError.js';

export interface RestoreResult {
  taskId: string;
  date: string;
  restored: { deletedInstances: number; hiddenRoutines: number };
}

/**
 * Bring back a task deleted from one day, the way the plugin's
 * TaskChuteView.restoreDeletedTask does: stamp `restoredAt` on its deletion
 * tombstones in `deletedInstances`, and with them on the path-level
 * `hiddenRoutines` of its note (a routine's deletion writes both). The entries
 * stay, so the restore syncs to other devices. Hidden entries of one instance
 * are left, and so is a hide with no deletion beside it (a moved routine).
 *
 * A permanent deletion moved the note to the trash; tco leaves moving it back
 * to a person, and restores the tombstone once the note is back.
 *
 * The plugin watches `-state.json` and merges the change itself, so no poke.
 */
export class TaskRestoreService {
  constructor(
    private readonly taskMutationService: TaskMutationService,
    private readonly dayStateService: DayStateService,
  ) {}

  async restore(taskId: string, dateKey: string, now: Date, log: RunLog): Promise<RestoreResult> {
    const task = await this.taskMutationService.findTaskByTaskId(taskId);
    const day = await this.dayStateService.loadDay(dateKey);
    // Every deletion that keeps the task off the board (as `tco list` decides), and one without a taskId on its note (plugin: isSameDeletedEntry).
    const ownInstanceId = generateInstanceId(taskId, dateKey);
    const isOfSameDeletion = DayStateService.markOfSameDeletion(day, taskId, dateKey);
    // A mark on the note's place too, whoever's it is: it keeps the note's row off the board all the same.
    const isLifted = task && await this.dayStateService.marksToLift(task.filePath, dateKey, log, taskId);
    const isOwn = (entry: DeletedInstance) => isLifted?.(entry) ?? (DayStateService.deletionMatches(entry, task?.filePath ?? '', ownInstanceId, taskId, dateKey) ||
      (!entry.taskId && !!task && entry.path === task.filePath) ||
      isOfSameDeletion(entry));
    const inForce = (entry: DeletedInstance) => DayStateService.isInForce(entry);
    const deleted = day.deletedInstances.filter(entry => isOwn(entry) && inForce(entry));

    const trashed = deleted.find(entry => entry.deletionType === 'permanent');
    if (trashed && !task) {
      const name = trashed.path?.split('/').pop() ?? `${taskId}.md`;
      throw new TcoError('conflict', `Task ${taskId} was deleted permanently on ${dateKey}; its note "${name}" went to the trash (.trash/ in the vault, perhaps with a number added, or the system trash). Move it back to ${trashed.path ?? 'the task folder'} by hand, then run "tco restore ${taskId} --date ${dateKey}" again.`);
    }
    // Without its note nothing would come back on the board, whatever the tombstones say.
    if (!task) throw new TcoError('not_found', `Task not found: ${taskId}`);

    const restored = { deletedInstances: 0, hiddenRoutines: 0 };
    // A path-level hide with no deletion is a routine moved off the day (tco move); that is not undone here.
    if (deleted.length === 0) return { taskId, date: dateKey, restored };
    // As the plugin does, only the paths the deletions name (a hide is never matched through the note alone).
    // Not the path of another task's mark, unless it is this note's: that task's hide would go with it.
    const paths = new Set(deleted.filter(({ path, taskId: marked }) => path?.normalize('NFC') === task.filePath.normalize('NFC') || !marked || marked === taskId).map(entry => entry.path).filter((path): path is string => !!path));

    const nowMs = now.getTime();
    // The marks of one tco delete count as one deletion.
    const undone = new Set<number | DeletedInstance>();
    await this.dayStateService.updateDay(dateKey, state => {
      for (const entry of state.deletedInstances) {
        if (!entry || !isOwn(entry) || !inForce(entry)) continue;
        const deletedAt = DayStateService.deletedAtOf(entry);
        entry.restoredAt = DayStateService.restoredAtFor(deletedAt, entry.restoredAt, nowMs);
        undone.add(isOfSameDeletion(entry) ? deletedAt : entry);
      }
      restored.deletedInstances = undone.size;
      for (const entry of state.hiddenRoutines) {
        if (!entry || typeof entry !== 'object' || entry.instanceId || !paths.has(entry.path)) continue;
        if (!DayStateService.isHidden(entry)) continue;
        entry.restoredAt = DayStateService.restoredAtFor(entry.hiddenAt, entry.restoredAt, nowMs);
        restored.hiddenRoutines += 1;
      }
    });
    return { taskId, date: dateKey, restored };
  }
}
