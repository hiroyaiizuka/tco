import type { DeletedInstance } from '../types/index.js';
import type { TaskMutationService } from './TaskMutationService.js';
import { DayStateService } from './DayStateService.js';

export interface RestoreResult {
  taskId: string;
  date: string;
  restored: { deletedInstances: number; hiddenRoutines: number };
}

/**
 * The restoredAt the plugin stamps on a tombstone it brings back: past now,
 * past the previous restore, and past the deletion, so the deletion stops
 * counting (DayStateService.isDeleted: deletedAt >= restoredAt) and the newer
 * timestamp wins when devices merge.
 */
export function restoredAtFor(takenOffAt: number | undefined, prevRestoredAt: number | undefined, nowMs: number): number {
  const base = takenOffAt ?? 0;
  return Math.max(prevRestoredAt ?? 0, nowMs, base > 0 ? base + 1 : nowMs);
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

  async restore(taskId: string, dateKey: string, now: Date): Promise<RestoreResult> {
    const task = await this.taskMutationService.findTaskByTaskId(taskId);
    const day = await this.dayStateService.loadDay(dateKey);
    const isOwn = (entry: DeletedInstance) => entry.taskId ? entry.taskId === taskId : !!task && entry.path === task.filePath;
    // A permanent deletion from an older plugin, with no time at all, still hides the note (plugin: isLegacyDeletionEntry).
    const inForce = (entry: DeletedInstance) => DayStateService.isDeleted(entry) ||
      (entry.deletionType === 'permanent' && DayStateService.isLegacyDeletion(entry));
    const deleted = day.deletedInstances.filter(entry => isOwn(entry) && inForce(entry));

    const trashed = deleted.find(entry => entry.deletionType === 'permanent');
    if (trashed && !task) {
      const name = trashed.path?.split('/').pop() ?? `${taskId}.md`;
      throw new Error(`Task ${taskId} was deleted permanently on ${dateKey}; its note "${name}" went to the trash (.trash/ in the vault, perhaps with a number added, or the system trash). Move it back to ${trashed.path ?? 'the task folder'} by hand, then run "tco restore ${taskId} --date ${dateKey}" again.`);
    }
    // Without its note nothing would come back on the board, whatever the tombstones say.
    if (!task) throw new Error(`Task not found: ${taskId}`);

    const restored = { deletedInstances: 0, hiddenRoutines: 0 };
    // A path-level hide with no deletion is a routine moved off the day (tco move); that is not undone here.
    if (deleted.length === 0) return { taskId, date: dateKey, restored };
    // As the plugin does, only the paths the deletions name (a hide is never matched through the note alone).
    const paths = new Set(deleted.map(entry => entry.path).filter((path): path is string => !!path));

    const nowMs = now.getTime();
    await this.dayStateService.updateDay(dateKey, state => {
      for (const entry of state.deletedInstances) {
        if (!entry || !isOwn(entry) || !inForce(entry)) continue;
        entry.restoredAt = restoredAtFor(DayStateService.deletedAtOf(entry), entry.restoredAt, nowMs);
        restored.deletedInstances += 1;
      }
      for (const entry of state.hiddenRoutines) {
        if (!entry || typeof entry !== 'object' || entry.instanceId || !paths.has(entry.path)) continue;
        if (!DayStateService.isHidden(entry)) continue;
        entry.restoredAt = restoredAtFor(entry.hiddenAt, entry.restoredAt, nowMs);
        restored.hiddenRoutines += 1;
      }
    });
    return { taskId, date: dateKey, restored };
  }
}
